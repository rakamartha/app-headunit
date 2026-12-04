package com.panglink.companion

import android.Manifest
import android.app.Activity
import android.app.ActivityManager
import android.content.ClipData
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.util.Base64
import android.view.HapticFeedbackConstants
import android.webkit.JavascriptInterface
import android.webkit.WebResourceResponse
import androidx.core.content.FileProvider
import androidx.exifinterface.media.ExifInterface
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.segmentation.subject.SubjectSegmentation
import com.google.mlkit.vision.segmentation.subject.SubjectSegmenterOptions
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileOutputStream
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** Private media adapter. Photos never leave the device; only a finished export is shared. */
class TripStudioBridge(private val activity: Activity, private val evaluate: (String) -> Unit) {
    companion object {
        const val PICK = 4101
        const val CAMERA = 4102
        const val STORAGE_PERMISSION = 4103
        private const val IMAGE_ORIGIN = "https://studio.panglink.local/image/"
        private const val MAX_BYTES = 40L * 1024 * 1024
        private const val PRUNE_GRACE_MS = 15_000L
        private val ASSET_NAME_REGEX = Regex("[a-f0-9-]{36}\\.(jpg|png)")
    }

    private val images = File(activity.filesDir, "trip-studio").apply { mkdirs() }
    private val cache = File(activity.cacheDir, "trip-studio").apply { mkdirs() }
    private val executor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())
    private val segmentationBusy = AtomicBoolean(false)
    @Volatile private var destroyed = false
    private var photoCallback: String? = null
    private var photoDraft: String? = null
    private var cameraFile: File? = null
    private var awaitingActivityResult = false
    private var resumeRecoveryTask: Runnable? = null
    private var pendingGallery: Triple<File, String, String>? = null
    private var export: Transfer? = null
    private val segmenter by lazy {
        SubjectSegmentation.getClient(SubjectSegmenterOptions.Builder().enableForegroundBitmap().build())
    }
    private var segmenterUsed = false
    private data class Transfer(val id: String, val file: File, val mime: String, val expected: Long, val stream: FileOutputStream, var written: Long = 0)

    init {
        // Keep only finished share files younger than two days. Never remove draft photos here.
        cache.listFiles()?.filter { it.name.startsWith("export-") && System.currentTimeMillis() - it.lastModified() > 2 * 86400000L }?.forEach { it.delete() }
    }

    private fun reply(id: String, data: JSONObject) {
        if (destroyed) return
        activity.runOnUiThread {
            if (!activity.isFinishing && !activity.isDestroyed) {
                evaluate("if(window.onTripStudioNative) window.onTripStudioNative(${JSONObject.quote(id)},$data);")
            }
        }
    }
    private fun fail(id: String, message: String) = reply(id, JSONObject().put("error", message))

    @JavascriptInterface
    fun maxExportSide(): Int {
        val manager = activity.getSystemService(Activity.ACTIVITY_SERVICE) as ActivityManager
        val available = ActivityManager.MemoryInfo().also { manager.getMemoryInfo(it) }
        if (available.lowMemory || available.availMem < 256L * 1024 * 1024) return 1920
        return if (!manager.isLowRamDevice && manager.memoryClass >= 256) 3840 else if (manager.memoryClass >= 192) 2560 else 1920
    }

    @JavascriptInterface
    fun haptic() { activity.runOnUiThread { activity.window.decorView.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY) } }

    @JavascriptInterface
    fun pickPhoto(source: String, draftKey: String, callback: String) {
        if (draftKey.length > 1024 || callback.length > 80) return
        activity.runOnUiThread {
            if (photoCallback != null) { fail(callback, "Pemilih foto masih terbuka."); return@runOnUiThread }
            photoCallback = callback
            photoDraft = draftKey
            awaitingActivityResult = true
            resumeRecoveryTask?.let { mainHandler.removeCallbacks(it) }
            resumeRecoveryTask = null
            try {
                if (source == "camera") {
                    val file = File.createTempFile("camera-", ".jpg", cache)
                    cameraFile = file
                    val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.studio.files", file)
                    val intent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                        putExtra(MediaStore.EXTRA_OUTPUT, uri)
                        clipData = ClipData.newRawUri("PangLink Camera", uri)
                        addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    @Suppress("DEPRECATION")
                    activity.startActivityForResult(intent, CAMERA)
                } else {
                    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        type = "image/*"
                        addCategory(Intent.CATEGORY_OPENABLE)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    @Suppress("DEPRECATION")
                    activity.startActivityForResult(intent, PICK)
                }
            } catch (_: Exception) {
                photoCallback = null; photoDraft = null; awaitingActivityResult = false; cameraFile?.delete(); cameraFile = null
                fail(callback, if (source == "camera") "Aplikasi kamera tidak tersedia. Pilih foto dari galeri." else "Pemilih foto tidak dapat dibuka.")
            }
        }
    }

    fun saveState(out: Bundle) {
        out.putString("studio.photoCallback", photoCallback)
        out.putString("studio.photoDraft", photoDraft)
        out.putString("studio.cameraFile", cameraFile?.name)
        out.putBoolean("studio.awaitingActivityResult", awaitingActivityResult)
    }

    fun restoreState(saved: Bundle?) {
        photoCallback = saved?.getString("studio.photoCallback")
        photoDraft = saved?.getString("studio.photoDraft")
        awaitingActivityResult = saved?.getBoolean("studio.awaitingActivityResult", photoCallback != null) ?: false
        saved?.getString("studio.cameraFile")?.takeIf { it.matches(Regex("camera-[A-Za-z0-9.-]+\\.jpg")) }?.let { cameraFile = File(cache, it) }
    }

    fun onResume() {
        if (!awaitingActivityResult || photoCallback == null) return
        resumeRecoveryTask?.let { mainHandler.removeCallbacks(it) }
        val task = Runnable {
            resumeRecoveryTask = null
            if (!destroyed && awaitingActivityResult && photoCallback != null) {
                val callback = photoCallback
                photoCallback = null
                photoDraft = null
                awaitingActivityResult = false
                cameraFile?.delete()
                cameraFile = null
                if (callback != null) reply(callback, JSONObject().put("cancelled", true))
            }
        }
        resumeRecoveryTask = task
        // Jika onActivityResult tidak pernah kembali (mis. re-entry singleTask atau kamera OEM),
        // bebaskan kunci pemilih foto agar Galeri/Kamera tidak macet permanen.
        mainHandler.postDelayed(task, 600L)
    }

    fun onActivityResult(request: Int, result: Int, data: Intent?): Boolean {
        if (request != PICK && request != CAMERA) return false
        resumeRecoveryTask?.let { mainHandler.removeCallbacks(it) }
        resumeRecoveryTask = null
        awaitingActivityResult = false
        val callback = photoCallback ?: return true
        val draft = photoDraft
        photoCallback = null; photoDraft = null
        val camera = cameraFile
        cameraFile = null
        if (result != Activity.RESULT_OK) {
            camera?.delete(); reply(callback, JSONObject().put("cancelled", true)); return true
        }
        val uri = if (request == CAMERA) camera?.let { Uri.fromFile(it) } else data?.data
        if (uri == null) { camera?.delete(); fail(callback, "Foto tidak tersedia."); return true }
        executor.execute {
            try {
                val image = importPhoto(uri)
                val response = JSONObject().put("url", IMAGE_ORIGIN + image.first.name).put("width", image.second.first).put("height", image.second.second)
                // Activity recreation while in camera/picker: attach the result to the same saved draft on next open.
                if (draft != null) activity.getSharedPreferences("trip-studio", 0).edit()
                    .putString("recovered", JSONObject(response.toString()).put("draft", draft).toString()).apply()
                reply(callback, response)
            } catch (_: OutOfMemoryError) { fail(callback, "Memori tidak cukup untuk foto ini. Pilih foto dengan ukuran lebih kecil.") }
            catch (e: Exception) { fail(callback, "Foto gagal dibaca: ${e.message ?: "format tidak didukung"}") }
            finally { camera?.delete() }
        }
        return true
    }

    @JavascriptInterface
    fun takeRecoveredPhoto(draftKey: String): String {
        val prefs = activity.getSharedPreferences("trip-studio", 0)
        return try {
            val result = JSONObject(prefs.getString("recovered", "{}") ?: "{}")
            if (result.optString("draft") == draftKey) {
                prefs.edit().remove("recovered").apply(); result.toString()
            } else "{}"
        } catch (_: Exception) { "{}" }
    }

    private fun importPhoto(uri: Uri): Pair<File, Pair<Int, Int>> {
        val raw = File.createTempFile("input-", ".tmp", cache)
        var bitmap: Bitmap? = null
        try {
            activity.contentResolver.openInputStream(uri).use { input ->
                checkNotNull(input) { "Sumber foto tidak tersedia" }
                raw.outputStream().use { output ->
                    val buffer = ByteArray(65536); var total = 0L
                    while (true) { val n = input.read(buffer); if (n < 0) break; total += n; check(total <= MAX_BYTES) { "Maksimum ukuran foto 40 MB" }; output.write(buffer, 0, n) }
                }
            }
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(raw.absolutePath, bounds)
            check(bounds.outWidth > 0 && bounds.outHeight > 0 && bounds.outWidth.toLong() * bounds.outHeight <= 200_000_000L) { "Format / ukuran foto tidak didukung" }
            var sample = 1
            while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 2048) sample *= 2
            bitmap = BitmapFactory.decodeFile(raw.absolutePath, BitmapFactory.Options().apply { inSampleSize = sample; inPreferredConfig = Bitmap.Config.ARGB_8888 })
                ?: error("Foto tidak dapat didekode")
            val matrix = Matrix()
            val orientation = try { ExifInterface(raw).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL) } catch (_: Exception) { ExifInterface.ORIENTATION_NORMAL }
            when (orientation) {
                ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> matrix.setScale(-1f, 1f)
                ExifInterface.ORIENTATION_ROTATE_180 -> matrix.setRotate(180f)
                ExifInterface.ORIENTATION_FLIP_VERTICAL -> matrix.setScale(1f, -1f)
                ExifInterface.ORIENTATION_TRANSPOSE -> { matrix.setRotate(90f); matrix.postScale(-1f, 1f) }
                ExifInterface.ORIENTATION_ROTATE_90 -> matrix.setRotate(90f)
                ExifInterface.ORIENTATION_TRANSVERSE -> { matrix.setRotate(-90f); matrix.postScale(-1f, 1f) }
                ExifInterface.ORIENTATION_ROTATE_270 -> matrix.setRotate(-90f)
            }
            if (!matrix.isIdentity) {
                val adjusted = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
                if (adjusted !== bitmap) bitmap.recycle()
                bitmap = adjusted
            }
            val output = File(images, "${UUID.randomUUID()}.jpg")
            try { output.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.JPEG, 94, it)) { "Gagal menyimpan foto" } } }
            catch (e: Exception) { output.delete(); throw e }
            // Re-encoding strips EXIF GPS/device metadata from the private working copy and final export.
            return output to (bitmap.width to bitmap.height)
        } finally { bitmap?.recycle(); raw.delete() }
    }

    private fun assetNameFromUrl(url: String): String? {
        if (!url.startsWith(IMAGE_ORIGIN)) return null
        val name = url.removePrefix(IMAGE_ORIGIN)
        return name.takeIf { it.matches(ASSET_NAME_REGEX) }
    }

    private fun imageFile(url: String): File? {
        val name = assetNameFromUrl(url) ?: return null
        return File(images, name).takeIf { it.isFile && it.canonicalFile.parentFile == images.canonicalFile }
    }

    @JavascriptInterface
    fun pruneAssets(keepUrlsJson: String) {
        if (destroyed || keepUrlsJson.length > 200_000) return
        val keep = HashSet<String>()
        try {
            val array = JSONArray(keepUrlsJson)
            val limit = minOf(array.length(), 500)
            for (i in 0 until limit) {
                assetNameFromUrl(array.optString(i, ""))?.let { keep.add(it) }
            }
        } catch (_: Exception) {
            return
        }
        try {
            val recovered = JSONObject(activity.getSharedPreferences("trip-studio", 0).getString("recovered", "{}") ?: "{}")
            assetNameFromUrl(recovered.optString("url", ""))?.let { keep.add(it) }
        } catch (_: Exception) {}
        executor.execute {
            if (destroyed) return@execute
            val now = System.currentTimeMillis()
            val rootDir = try { images.canonicalFile } catch (_: Exception) { return@execute }
            images.listFiles()?.forEach { file ->
                try {
                    if (file.isFile &&
                        file.name.matches(ASSET_NAME_REGEX) &&
                        file.canonicalFile.parentFile == rootDir &&
                        file.name !in keep &&
                        now - file.lastModified() > PRUNE_GRACE_MS
                    ) {
                        file.delete()
                    }
                } catch (_: Exception) {}
            }
        }
    }

    fun intercept(url: String): WebResourceResponse? {
        if (!url.startsWith("https://studio.panglink.local/")) return null
        val file = imageFile(url)
        return if (file == null) WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
        else WebResourceResponse(if (file.extension == "png") "image/png" else "image/jpeg", null, 200, "OK",
            mapOf("Access-Control-Allow-Origin" to "*", "Cache-Control" to "private, max-age=86400"), file.inputStream())
    }

    @JavascriptInterface
    fun segmentPhoto(url: String, callback: String) {
        val file = imageFile(url)
        if (file == null) { fail(callback, "Pilih foto dari perangkat terlebih dahulu."); return }
        if (!segmentationBusy.compareAndSet(false, true)) { fail(callback, "Deteksi objek masih berjalan."); return }
        executor.execute {
            var bitmap: Bitmap? = null
            try {
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }; BitmapFactory.decodeFile(file.absolutePath, bounds)
                var sample = 1; while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 1536) sample *= 2
                bitmap = BitmapFactory.decodeFile(file.absolutePath, BitmapFactory.Options().apply { inSampleSize = sample }) ?: error("Foto tidak terbaca")
                val input = bitmap
                segmenterUsed = true
                segmenter.process(InputImage.fromBitmap(input, 0))
                    .addOnSuccessListener(executor) { result ->
                        var foreground: Bitmap? = null
                        try {
                            foreground = result.foregroundBitmap ?: error("Objek belum ditemukan")
                            val out = File(images, "${UUID.randomUUID()}.png")
                            try { out.outputStream().use { check(foreground.compress(Bitmap.CompressFormat.PNG, 100, it)) } }
                            catch (e: Exception) { out.delete(); throw e }
                            reply(callback, JSONObject().put("url", IMAGE_ORIGIN + out.name))
                        } catch (_: OutOfMemoryError) { fail(callback, "Memori tidak cukup. Gunakan seleksi manual.") }
                        catch (_: Exception) { fail(callback, "Objek belum dapat dipisahkan. Gunakan seleksi manual atau foto yang lebih jelas.") }
                        finally { if (foreground !== input) foreground?.recycle(); input.recycle(); finishSegmentation() }
                    }
                    .addOnFailureListener(executor) {
                        input.recycle(); finishSegmentation()
                        fail(callback, "Model segmentasi belum siap. Pastikan Google Play services tersedia dan internet aktif untuk unduhan model pertama; lalu coba kembali atau gunakan seleksi manual.")
                    }
            } catch (_: OutOfMemoryError) { bitmap?.recycle(); finishSegmentation(); fail(callback, "Memori tidak cukup. Gunakan seleksi manual.") }
            catch (_: Exception) { bitmap?.recycle(); finishSegmentation(); fail(callback, "Segmentasi tidak tersedia pada perangkat ini. Gunakan seleksi manual.") }
        }
    }

    private fun finishSegmentation() {
        segmentationBusy.set(false)
        if (destroyed) { if (segmenterUsed) segmenter.close(); executor.shutdown() }
    }

    @Synchronized
    @JavascriptInterface
    fun beginImageExport(mime: String, bytes: Long): String {
        if (export != null || pendingGallery != null || mime !in listOf("image/png", "image/jpeg") || bytes !in 1..MAX_BYTES) return ""
        return try {
            val id = UUID.randomUUID().toString()
            val file = File(cache, "export-$id.${if (mime == "image/png") "png" else "jpg"}")
            export = Transfer(id, file, mime, bytes, FileOutputStream(file)); id
        } catch (_: Exception) { "" }
    }

    @Synchronized
    @JavascriptInterface
    fun appendImageExport(id: String, chunk: String): Boolean {
        val t = export ?: return false
        if (id != t.id || chunk.length > 70000) return false
        return try {
            val bytes = Base64.decode(chunk, Base64.NO_WRAP)
            check(t.written + bytes.size <= t.expected)
            t.stream.write(bytes); t.written += bytes.size; true
        } catch (_: Exception) { cancelImageExport(id); false }
    }

    @Synchronized
    @JavascriptInterface
    fun cancelImageExport(id: String) {
        val t = export ?: return
        if (t.id != id) return
        try { t.stream.close() } catch (_: Exception) {}
        t.file.delete(); export = null
    }

    @Synchronized
    @JavascriptInterface
    fun finishImageExport(id: String, action: String, callback: String) {
        val t = export
        if (t == null || t.id != id) { fail(callback, "Sesi ekspor tidak ditemukan."); return }
        try {
            t.stream.close(); check(t.written == t.expected) { "Gambar belum selesai ditulis" }
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }; BitmapFactory.decodeFile(t.file.absolutePath, bounds)
            check(bounds.outWidth in 1..3840 && bounds.outHeight in 1..3840 && bounds.outMimeType == t.mime) { "Format gambar tidak valid" }
            export = null
            if (action == "share") activity.runOnUiThread {
                try {
                    val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.studio.files", t.file)
                    val intent = Intent(Intent.ACTION_SEND).apply {
                        type = t.mime; putExtra(Intent.EXTRA_STREAM, uri)
                        clipData = ClipData.newRawUri("Perjalanan PangLink", uri)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    activity.startActivity(Intent.createChooser(intent, "Bagikan perjalanan PangLink"))
                    reply(callback, JSONObject().put("ok", true))
                } catch (_: Exception) { fail(callback, "Tidak ada aplikasi yang dapat membagikan gambar.") }
            } else if (action == "save") {
                if (Build.VERSION.SDK_INT < 29 && activity.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
                    pendingGallery = Triple(t.file, t.mime, callback)
                    activity.runOnUiThread { activity.requestPermissions(arrayOf(Manifest.permission.WRITE_EXTERNAL_STORAGE), STORAGE_PERMISSION) }
                } else saveGallery(t.file, t.mime, callback)
            } else { t.file.delete(); fail(callback, "Mode ekspor tidak valid.") }
        } catch (e: Exception) { export = null; t.file.delete(); fail(callback, "Ekspor gagal: ${e.message}") }
    }

    fun onRequestPermissionsResult(request: Int, grants: IntArray): Boolean {
        if (request != STORAGE_PERMISSION) return false
        val pending = synchronized(this) { val current = pendingGallery; pendingGallery = null; current }
        if (pending != null) {
            if (grants.firstOrNull() == PackageManager.PERMISSION_GRANTED) saveGallery(pending.first, pending.second, pending.third)
            else { pending.first.delete(); fail(pending.third, "Izin penyimpanan ditolak. Anda tetap dapat membagikan gambar lewat tombol Bagikan.") }
        }
        return true
    }

    private fun saveGallery(file: File, mime: String, callback: String) {
        executor.execute {
            try {
                val name = "PangLink-Trip-${System.currentTimeMillis()}.${file.extension}"
                if (Build.VERSION.SDK_INT >= 29) {
                    val values = ContentValues().apply {
                        put(MediaStore.Images.Media.DISPLAY_NAME, name); put(MediaStore.Images.Media.MIME_TYPE, mime)
                        put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/PangLink")
                        put(MediaStore.Images.Media.IS_PENDING, 1)
                    }
                    val uri = activity.contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: error("Galeri tidak tersedia")
                    try {
                        activity.contentResolver.openOutputStream(uri).use { output -> checkNotNull(output); file.inputStream().use { it.copyTo(output) } }
                        check(activity.contentResolver.update(uri, ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }, null, null) > 0)
                    } catch (e: Exception) {
                        try { activity.contentResolver.delete(uri, null, null) } catch (_: Exception) {}
                        throw e
                    }
                } else {
                    @Suppress("DEPRECATION")
                    val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "PangLink")
                    check(dir.isDirectory || dir.mkdirs()) { "Folder galeri tidak tersedia" }
                    val destination = File(dir, name)
                    try { file.copyTo(destination); MediaScannerConnection.scanFile(activity, arrayOf(destination.absolutePath), arrayOf(mime), null) }
                    catch (e: Exception) { destination.delete(); throw e }
                }
                reply(callback, JSONObject().put("ok", true))
            } catch (_: Exception) {
                fail(callback, "Gagal menyimpan ke galeri. Periksa ruang penyimpanan.")
            } finally { file.delete() }
        }
    }

    fun destroy() {
        destroyed = true
        resumeRecoveryTask?.let { mainHandler.removeCallbacks(it) }
        resumeRecoveryTask = null
        awaitingActivityResult = false
        synchronized(this) {
            export?.id?.let { cancelImageExport(it) }
            pendingGallery?.first?.delete()
            pendingGallery = null
        }
        if (segmenterUsed && !segmentationBusy.get()) segmenter.close()
        // Tasks already queued finish and release their bitmaps. ML callbacks also use this executor.
        if (!segmentationBusy.get()) executor.shutdown()
    }
}
