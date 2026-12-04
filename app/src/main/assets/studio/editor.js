/* Standalone editor; reads a sanitized trip snapshot, never mutates vehicle/trip history. */
(function (root) {
    'use strict';
    const C = root.TripStudioCore, R = root.TripStudioRenderer, Store = root.TripStudioStorage;
    const paths = {
        close: 'M6 6l12 12M18 6L6 18', undo: 'M9 4L4 9l5 5M4 9h9a7 7 0 0 1 0 14', redo: 'M15 4l5 5-5 5M20 9h-9a7 7 0 0 0 0 14',
        save: 'M5 3h12l4 4v14H3V3h2M7 3v7h10V3M7 21v-7h10v7', share: 'M12 16V3m-4 4 4-4 4 4M5 12v8h14v-8',
        template: 'M3 4h18v16H3zM3 9h18M9 9v11', background: 'M3 3h18v18H3zM3 17l6-6 4 4 3-3 5 5M8 7h.01',
        stats: 'M5 20V10M12 20V4M19 20v-7', sticker: 'M4 3h16v11l-6 7H4zM14 21v-7h6',
        depth: 'M12 3l10 6-10 6L2 9zM2 14l10 6 10-6M2 19l10 6 10-6', adjust: 'M4 6h16M4 12h16M4 18h16M8 3v6M16 9v6M10 15v6',
        filter: 'M9 4a5 5 0 1 0 0 10 5 5 0 0 0 0-10M15 4a5 5 0 1 0 0 10 5 5 0 0 0 0-10M12 10a5 5 0 1 0 0 10 5 5 0 0 0 0-10',
        crop: 'M6 2v16h16M2 6h16v16', layers: 'M12 2l10 6-10 6L2 8zM2 12l10 6 10-6M2 16l10 6 10-6',
        sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1 1M18 18l1 1M5 19l1-1M18 6l1-1',
        moon: 'M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11', position: 'M12 2v20M2 12h20M8 6l4-4 4 4M8 18l4 4 4-4M6 8l-4 4 4 4M18 8l4 4-4 4',
        lock: 'M6 10h12v11H6zM8 10V6a4 4 0 0 1 8 0v4', unlock: 'M6 10h12v11H6zM8 10V6a4 4 0 0 1 8 0',
        eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6', trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
        camera: 'M3 7h5l2-3h4l2 3h5v13H3zM12 10a4 4 0 1 0 0 8 4 4 0 0 0 0-8', privacy: 'M12 2l9 4v6c0 5-9 10-9 10S3 17 3 12V6zM8 12l3 3 5-6'
    };
    const icon = name => '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + (paths[name] || paths.adjust) + '"/></svg>';
    const esc = v => String(v === undefined ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const labels = { template: 'Template', background: 'Background', stats: 'Statistik', sticker: 'Stiker', depth: 'Depth', adjust: 'Adjust', filter: 'Filter', crop: 'Crop', layers: 'Layers', route: 'Gaya rute', privacy: 'Privasi' };
    const styleNames = ['Classic Route', 'Speed Heatmap', 'Racing Sector', 'Neon Route', 'Minimal Route', 'Dashed Route', 'Start / Finish'];
    let host, canvas, handles, data, state, history, assets, key, selected = null, tab = 'template', raf = 0, saveTimer, thumbTimer, toastTimer;
    let mapTask = Promise.resolve(), busy = false, closing = false, session = 0, lastFocus, previousOverflow = '', manual = false, manualPoints = [], gesture = null;
    const pointers = new Map(); const callbacks = new Map(); let callbackId = 0;
    let exportFormat = 'png', exportSide = 1920, maxSide = 1920;
    const $ = id => host.querySelector('#' + id);
    function toast(message) { if (!host || host.hidden) return; $('ss-toast').textContent = message; $('ss-toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { if (host) $('ss-toast').hidden = true; }, 4500); }
    function haptic() { try { if (root.StudioBridge) root.StudioBridge.haptic(); else if (navigator.vibrate) navigator.vibrate(8); } catch (_) {} }
    function native(method, args) {
        const id = 'ss-' + (++callbackId), current = session;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => { callbacks.delete(id); reject(Error('Operasi belum selesai. Coba kembali.')); }, method === 'pickPhoto' ? 300000 : 90000);
            callbacks.set(id, { current, resolve, reject, timer });
            try { root.StudioBridge[method].apply(root.StudioBridge, (args || []).concat(id)); }
            catch (e) { clearTimeout(timer); callbacks.delete(id); reject(e); }
        });
    }
    root.onTripStudioNative = function (id, result) {
        const cb = callbacks.get(id); if (!cb) return; clearTimeout(cb.timer); callbacks.delete(id);
        if (cb.current !== session) { cb.reject(Error('Editor sudah ditutup.')); return; }
        if (result.error) cb.reject(Error(result.error)); else cb.resolve(result);
    };
    function markup() {
        host = document.createElement('section'); host.id = 'trip-studio'; host.hidden = true; host.setAttribute('role', 'dialog'); host.setAttribute('aria-modal', 'true'); host.setAttribute('aria-label', 'Trip Share Studio');
        host.innerHTML = '<header class="ss-top"><button class="ss-icon" data-action="close" aria-label="Tutup Studio">' + icon('close') + '</button><div class="ss-heading"><strong>TRIP SHARE <span style="color:var(--ss-accent)">STUDIO</span></strong><small id="ss-draft">PANGLINK / YOUR JOURNEY, YOUR STORY</small></div><button id="ss-undo" class="ss-icon" data-action="undo" aria-label="Undo">' + icon('undo') + '</button><button id="ss-redo" class="ss-icon" data-action="redo" aria-label="Redo">' + icon('redo') + '</button><button class="ss-icon" data-action="save" aria-label="Simpan gambar">' + icon('save') + '</button><button class="ss-primary" data-action="share">' + icon('share') + '<span>Bagikan</span></button></header>' +
            '<main class="ss-stage" id="ss-stage"><div class="ss-artboard" id="ss-artboard"><canvas id="ss-canvas" aria-label="Preview poster perjalanan"></canvas><canvas id="ss-handles" class="ss-handles" tabindex="0" aria-label="Area edit. Geser elemen atau gunakan panel Adjust untuk posisi dan ukuran."></canvas></div></main>' +
            '<div class="ss-status" id="ss-status" role="status">Geser elemen · cubit untuk ukuran dan rotasi</div><div id="ss-carousel" class="ss-carousel" aria-label="Pilihan template"></div>' +
            '<div class="ss-quick"><button data-action="theme" aria-label="Mode terang atau gelap">' + icon('sun') + '</button>' + ['#00e5ff', '#ff4058', '#ff9c42', '#ffda4e', '#b3f56c', '#c19cff'].map(c => '<button class="ss-swatch" style="background:' + c + '" data-accent="' + c + '" aria-label="Aksen ' + c + '"></button>').join('') + '<span class="ss-spacer"></span><button data-tab="adjust" aria-label="Posisi elemen">' + icon('position') + '</button><button data-tab="stats" aria-label="Statistik">' + icon('stats') + '</button><button data-tab="privacy" aria-label="Privasi">' + icon('privacy') + '</button></div>' +
            '<section id="ss-panel" class="ss-panel" hidden></section><nav class="ss-tabs" aria-label="Peralatan editor">' + ['template', 'background', 'stats', 'sticker', 'depth', 'adjust', 'filter', 'crop', 'layers'].map(t => '<button data-tab="' + t + '" class="ss-tab" id="ss-tab-' + t + '">' + icon(t) + '<span>' + labels[t] + '</span></button>').join('') + '</nav>' +
            '<section class="ss-export" id="ss-export" hidden role="dialog" aria-label="Ekspor poster"><div class="ss-export-box"><div class="ss-panel-head"><h2>Siap dibagikan.</h2><button data-action="export-close" aria-label="Tutup ekspor">' + icon('close') + '</button></div><p class="ss-hint">Hasil memakai desain yang sama dengan preview. Foto diproses di perangkat Anda.</p><div class="ss-row"><label for="ss-format">Format</label><select id="ss-format"><option value="png">PNG</option><option value="jpeg">JPG · kualitas 95%</option><option value="transparent">PNG transparan</option></select></div><div class="ss-row"><label for="ss-resolution">Resolusi</label><select id="ss-resolution"></select></div><p id="ss-export-info" class="ss-hint"></p><div class="ss-grid two"><button data-action="export-save">' + icon('save') + ' Simpan ke Galeri</button><button class="ss-primary" data-action="export-share">' + icon('share') + ' Bagikan</button></div><button data-action="draft" style="width:100%">Simpan draft sekarang</button></div></section><div class="ss-toast" id="ss-toast" hidden role="status"></div><input id="ss-file" type="file" accept="image/*" hidden>';
        document.body.appendChild(host); canvas = $('ss-canvas'); handles = $('ss-handles');
        host.addEventListener('click', click); host.addEventListener('input', input); host.addEventListener('change', change);
        handles.addEventListener('pointerdown', pointerDown); handles.addEventListener('pointermove', pointerMove);
        handles.addEventListener('pointerup', pointerUp); handles.addEventListener('pointercancel', pointerCancel);
        handles.addEventListener('dblclick', () => { if (selected) setTab('adjust'); });
        handles.addEventListener('keydown', keyDown);
        host.addEventListener('keydown', event => {
            if (event.key === 'Escape') { event.preventDefault(); back(); }
            if (event.key === 'Tab') {
                const nodes = Array.from(host.querySelectorAll('button,input,select,textarea,[tabindex]')).filter(el => !el.disabled && el.getClientRects().length);
                const first = nodes[0], last = nodes[nodes.length - 1];
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
            }
        });
        $('ss-file').addEventListener('change', async event => { const file = event.target.files[0]; event.target.value = ''; if (file) await importBrowserPhoto(file); });
        window.addEventListener('resize', fit);
        if (typeof ResizeObserver !== 'undefined') new ResizeObserver(fit).observe($('ss-stage'));
        document.addEventListener('visibilitychange', () => { if (document.hidden && host && !host.hidden) persist(); });
        root.addEventListener('pagehide', () => { if (host && !host.hidden) persist(); });
    }
    function fit() {
        if (!host || host.hidden || !state) return;
        const area = $('ss-stage'), s = C.size(state, 960), maxW = Math.max(80, area.clientWidth - 24), maxH = Math.max(90, area.clientHeight - 24);
        const factor = Math.min(maxW / s.w, maxH / s.h); const art = $('ss-artboard'); art.style.width = s.w * factor + 'px'; art.style.height = s.h * factor + 'px';
        if (canvas.width !== s.w || canvas.height !== s.h) { canvas.width = handles.width = s.w; canvas.height = handles.height = s.h; }
        schedule();
    }
    function schedule() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (!host || host.hidden || !state) return; R.render(canvas, state, data, assets); drawHandles(); }); }
    function setStatus() {
        let text = manual ? 'Ketuk keliling kendaraan · minimal 3 titik · ketuk Selesai' : 'Geser elemen · cubit untuk ukuran dan rotasi';
        if (!data.segments.length) text = 'Rute belum tersedia · statistik yang tersimpan tetap dapat dibagikan';
        else if (!C.privateRoutes(data.segments, state.privacy).length) text = 'Seluruh rute tersembunyi oleh radius privasi';
        else if (wantsMap()) text = assets.mapStatus || 'Memuat peta…';
        $('ss-status').textContent = text;
    }
    function wantsMap() { return !state.privacy.noMap && state.mode !== 'sticker' && (state.route.map || state.background.type === 'map' || state.mode === 'map'); }
    function prepareMap() {
        if (!wantsMap()) { setStatus(); return; }
        const route = state.elements.find(e => e.kind === 'route'), s = C.size(state, 960);
        const fullMap = state.background.type === 'map' && state.mode !== 'card' && state.mode !== 'map';
        const aspect = (!fullMap && route) ? route.w * s.w / (route.h * s.h) : s.w / s.h;
        const current = session;
        mapTask = assets.prepareMap(C.privateRoutes(data.segments, state.privacy), aspect).catch(() => { assets.mapStatus = 'Peta tidak tersedia — jalur GPS tetap ditampilkan'; }).then(() => { if (session === current && !host.hidden) { setStatus(); schedule(); thumbnails(); } });
        setStatus();
    }
    function changed(push) {
        if (push !== false) history.push(state);
        $('ss-undo').disabled = history.index === 0; $('ss-redo').disabled = history.index === history.items.length - 1;
        host.classList.toggle('ss-light', state.light); schedule(); setStatus();
        clearTimeout(saveTimer); saveTimer = setTimeout(persist, 450);
        clearTimeout(thumbTimer); thumbTimer = setTimeout(thumbnails, 180);
    }
    async function persist() {
        clearTimeout(saveTimer); if (!state || !key) return false;
        const current = session, snapshot = C.clone(state), draftKey = key;
        try { await Store.save(draftKey, snapshot); if (current === session) $('ss-draft').textContent = 'DRAFT TERSIMPAN DI PERANGKAT'; return true; }
        catch (e) { if (current === session) { $('ss-draft').textContent = 'DRAFT BELUM TERSIMPAN'; toast(e.message); } return false; }
    }
    function thumbnails() {
        if (!host || host.hidden) return;
        const container = $('ss-carousel');
        if (!container.children.length) container.innerHTML = C.templates.map(t => '<button class="ss-template" data-template="' + t.id + '" aria-label="Template ' + t.name + '"><canvas width="128" height="170"></canvas><span>' + t.name + '</span></button>').join('');
        Array.from(container.children).forEach(button => {
            const id = button.dataset.template, tmp = C.applyTemplate(C.clone(state), data, id), c = button.querySelector('canvas'), s = C.size(tmp, 170);
            c.width = s.w; c.height = s.h; R.render(c, tmp, data, assets); button.classList.toggle('active', id === state.template); button.setAttribute('aria-pressed', String(id === state.template));
        });
    }
    const range = (label, path, value, min, max, step) => '<div class="ss-row"><label>' + label + '</label><input type="range" aria-label="' + label + '" data-bind="' + path + '" min="' + min + '" max="' + max + '" step="' + (step || 1) + '" value="' + value + '"><output>' + Number(value).toFixed(step && step < 1 ? 2 : 0) + '</output></div>';
    const toggle = (label, path, value, hint) => '<label class="ss-toggle"><input type="checkbox" data-bind="' + path + '"' + (value ? ' checked' : '') + '><span>' + label + (hint ? '<small>' + hint + '</small>' : '') + '</span></label>';
    const select = (label, path, value, options) => '<div class="ss-row"><label>' + label + '</label><select aria-label="' + label + '" data-bind="' + path + '">' + options.map(v => '<option value="' + esc(v[0]) + '"' + (value === v[0] ? ' selected' : '') + '>' + esc(v[1]) + '</option>').join('') + '</select></div>';
    const colorInput = (label, path, value) => '<div class="ss-row"><label>' + label + '</label><input aria-label="' + label + '" type="color" data-bind="' + path + '" value="' + value + '"></div>';
    function setTab(next) {
        tab = next; manual = false; scalingBase = null; panel(); host.querySelectorAll('.ss-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab)); fit();
    }
    function panel() {
        scalingBase = null;
        const p = $('ss-panel'), el = state.elements.find(e => e.id === selected);
        if (tab === 'template') { p.hidden = true; return; }
        p.hidden = false; let html = '<div class="ss-panel-head"><strong>' + esc(labels[tab] || tab) + '</strong><button data-action="panel-close" aria-label="Tutup pengaturan">' + icon('close') + '</button></div>';
        if (tab === 'background') {
            html += '<div class="ss-grid"><button data-action="gallery">' + icon('background') + ' Galeri</button><button data-action="camera">' + icon('camera') + ' Kamera</button><button data-bg="builtin">Bawaan</button><button data-bg="map">Peta</button><button data-bg="solid">Solid</button><button data-bg="gradient">Gradient</button><button data-bg="transparent">Transparan</button>' + (state.background.photo ? '<button data-bg="photo">Foto terakhir</button>' : '') + '</div>';
            if (state.background.type === 'builtin') html += select('Background', 'background.preset', state.background.preset, [['carbon', 'Carbon night'], ['sunset', 'Desert sunset'], ['arctic', 'Arctic drive']]);
            if (['solid', 'gradient'].includes(state.background.type)) html += colorInput('Warna', 'background.color', state.background.color);
            if (state.background.type === 'gradient') html += colorInput('Warna kedua', 'background.color2', state.background.color2) + range('Sudut gradient', 'background.angle', state.background.angle, 0, 360);
            if (state.background.type === 'photo') html += '<div class="ss-grid two"><button data-tab="crop">Crop & posisi foto</button><button data-tab="filter">Filter & warna</button></div>';
            html += select('Mode hasil', 'mode', state.mode, [['card', 'Card Only'], ['overlay', 'Photo Overlay'], ['poster', 'Full Poster'], ['map', 'Map Only'], ['sticker', 'Transparent Sticker']]);
        } else if (tab === 'stats') {
            html += '<div class="ss-grid two">' + Object.keys(data.fields).map(id => {
                const e = state.elements.find(e => e.field === id), field = data.fields[id];
                return '<label class="ss-toggle"><input data-stat="' + id + '" type="checkbox"' + (e && e.visible ? ' checked' : '') + (field.value === null ? ' disabled' : '') + '><span>' + field.label + '<small>' + esc(field.value === null ? 'Belum tersedia' : field.value) + '</small></span></label>';
            }).join('') + '</div><div class="ss-grid two"><button data-tab="route">Gaya rute GPS</button><button data-tab="privacy">Privasi perjalanan</button></div>';
        } else if (tab === 'route') {
            html += '<div class="ss-grid two">' + C.styles.map((s, i) => '<button data-route="' + s + '" aria-pressed="' + (state.route.style === s) + '"' + (s === 'heatmap' && !data.heatmap ? ' disabled' : '') + '>' + styleNames[i] + '</button>').join('') + '</div>';
            if (!data.heatmap) html += '<p class="ss-hint">Heatmap membutuhkan kecepatan GPS per titik. Riwayat ini hanya menyimpan koordinat; kecepatan tidak dibuat-buat.</p>';
            html += '<p class="ss-hint">Racing Sector membagi panjang jalur menjadi tiga bagian visual, bukan waktu sektor sirkuit.</p>' + toggle('Tampilkan peta di belakang rute', 'route.map', state.route.map) + colorInput('Warna jalur', 'route.color', state.route.color) + range('Ketebalan', 'route.width', state.route.width, 1, 18) + range('Opacity', 'route.opacity', state.route.opacity, .1, 1, .05) + range('Outline', 'route.outline', state.route.outline, 0, 8) + range('Glow', 'route.glow', state.route.glow, 0, 30);
            const route = state.elements.find(e => e.kind === 'route'); html += '<button data-action="toggle-route">' + (route && route.visible ? 'Sembunyikan jalur' : 'Tampilkan jalur') + '</button>';
        } else if (tab === 'sticker') {
            html += '<div class="ss-row"><input id="ss-custom-text" type="text" maxlength="250" placeholder="Tulis cerita perjalanan…" aria-label="Teks custom" style="flex:1"><button data-action="add-text">Tambah</button></div><div class="ss-grid">' + ['↗', '★', '⚑', '♡', '➜', '✦', '❖', '▲', '◎', '✹', '➤', '⌖'].map(v => '<button data-sticker="' + v + '" style="font-size:23px">' + v + '</button>').join('') + '</div><p class="ss-hint">Ketuk elemen lalu buka Adjust untuk font, warna, ukuran, dan posisi.</p>';
        } else if (tab === 'depth') {
            html += '<p class="ss-hint">Foto → statistik & rute → kendaraan. Segmentasi diproses di perangkat. Model Google Play services perlu diunduh saat pertama kali digunakan.</p>';
            if (state.background.type !== 'photo') html += '<button data-action="gallery">Pilih foto kendaraan</button>';
            else {
                html += toggle('Aktifkan Depth Effect', 'depth.enabled', state.depth.enabled) + '<div class="ss-grid two"><button data-action="segment"' + (!root.StudioBridge ? ' disabled' : '') + '>Deteksi objek otomatis</button><button data-action="manual-depth">Seleksi manual</button></div>';
                if (!root.StudioBridge) html += '<p class="ss-hint">Deteksi otomatis tersedia di aplikasi Android. Seleksi manual tersedia di semua perangkat.</p>';
                if (manual) html += '<p class="ss-hint">Ketuk tepi kendaraan berurutan untuk membuat seleksi polygon.</p><div class="ss-grid"><button data-action="depth-back">Hapus titik</button><button data-action="depth-done">Selesai seleksi</button><button data-action="depth-cancel">Batal</button></div>';
                html += '<div class="ss-grid two"><button data-action="subject-select">Atur layer kendaraan</button><button data-action="depth-clear">Hapus seleksi</button></div>';
            }
        } else if (tab === 'adjust') {
            if (!el) html += '<p class="ss-hint">Pilih elemen pada canvas atau dari Layers. Foto dapat digeser melalui Crop.</p><div class="ss-grid two"><button data-tab="layers">Layers</button><button data-tab="crop">Crop foto</button></div>';
            else {
                html += '<p class="ss-hint">' + esc(layerName(el)) + (el.locked ? ' · terkunci' : '') + '</p><button data-action="lock">' + icon(el.locked ? 'lock' : 'unlock') + (el.locked ? ' Buka kunci' : ' Kunci elemen') + '</button>';
                if (!el.locked) {
                    if (el.kind === 'text') html += '<div class="ss-row"><textarea aria-label="Teks elemen" data-bind="element.text" maxlength="500" style="width:100%">' + esc(el.text) + '</textarea></div>';
                    html += range('Posisi X', 'element.x', el.x, el.kind === 'subject' ? 0 : -.1, 1, .005) + range('Posisi Y', 'element.y', el.y, el.kind === 'subject' ? 0 : -.1, 1, .005);
                    if (el.kind !== 'subject') html += range('Ukuran', 'element.scale', 1, .3, 2.5, .01) + range('Rotasi', 'element.rotation', el.rotation, -180, 180);
                    html += range('Opacity', 'element.opacity', el.opacity, .05, 1, .05);
                    if (!['route', 'subject'].includes(el.kind)) html += select('Font', 'element.font', el.font, [['modern', 'Modern Sans'], ['technical', 'Technical Mono'], ['classic', 'Classic Serif'], ['rounded', 'Rounded Sans']]) + range('Ukuran font', 'element.fontSize', el.fontSize, 10, 120) + colorInput('Warna teks', 'element.color', el.color || '#ffffff') + select('Perataan teks', 'element.align', el.align, [['left', 'Kiri'], ['center', 'Tengah'], ['right', 'Kanan']]);
                    if (el.kind !== 'subject') html += '<div class="ss-grid"><button data-align="left">Kiri</button><button data-align="center">Tengah X</button><button data-align="right">Kanan</button><button data-align="top">Atas</button><button data-align="middle">Tengah Y</button><button data-align="bottom">Bawah</button></div>';
                }
                html += '<div class="ss-grid two"><button data-action="duplicate"' + (['subject', 'route'].includes(el.kind) ? ' disabled' : '') + '>Duplikat</button><button data-action="delete" class="ss-danger"' + (el.locked ? ' disabled' : '') + '>Hapus elemen</button></div>';
            }
        } else if (tab === 'filter' || tab === 'crop') {
            if (tab === 'crop') {
                html += select('Rasio canvas', 'ratio', state.ratio, [['9:16', '9:16 · Story'], ['4:5', '4:5 · Feed'], ['1:1', '1:1 · Square'], ['16:9', '16:9 · Landscape'], ['3:4', '3:4 · Portrait'], ['original', 'Original · Rasio foto']]);
                if (state.background.photo) html += '<p class="ss-hint">Geser area kosong atau cubit untuk memindahkan / memperbesar foto. Zoom tidak mengubah elemen statistik.</p>' + range('Zoom foto', 'background.zoom', state.background.zoom, 1, 4, .05) + range('Geser X', 'background.x', state.background.x, -.75, .75, .01) + range('Geser Y', 'background.y', state.background.y, -.75, .75, .01) + range('Rotasi foto', 'background.rotation', state.background.rotation, -180, 180);
                html += '<button data-action="crop-reset">Reset crop foto</button>';
            } else {
                html += '<div class="ss-grid"><button data-filter="original">Original</button><button data-filter="noir">Noir</button><button data-filter="vivid">Vivid</button><button data-filter="soft">Soft</button><button data-filter="cinema">Cinema</button><button data-filter="faded">Faded</button></div>' + range('Blur foto', 'background.blur', state.background.blur, 0, 16) + range('Brightness', 'background.brightness', state.background.brightness, .3, 1.8, .05) + range('Contrast', 'background.contrast', state.background.contrast, .3, 2, .05) + range('Saturation', 'background.saturation', state.background.saturation, 0, 2, .05) + range('Overlay', 'background.overlay', state.background.overlay, 0, .9, .05) + select('Warna overlay', 'background.overlayColor', state.background.overlayColor, [['#000000', 'Gelap'], ['#ffffff', 'Terang']]);
                if (state.background.type !== 'photo') html += '<p class="ss-hint">Pengaturan ini diterapkan pada background foto saat foto dipilih.</p>';
            }
        } else if (tab === 'layers') {
            html += '<p class="ss-hint">Urutan atas berada di depan. Kunci menjaga posisi saat menggeser elemen lain.</p>' + state.elements.slice().reverse().map(e => '<div class="ss-layer"><button class="ss-layer-name' + (e.id === selected ? ' active' : '') + '" data-select="' + esc(e.id) + '">' + esc(layerName(e)) + '</button><button data-visible="' + esc(e.id) + '" aria-label="Tampilkan / sembunyikan" aria-pressed="' + e.visible + '">' + icon('eye') + '</button><button data-lock="' + esc(e.id) + '" aria-label="Kunci / buka kunci">' + icon(e.locked ? 'lock' : 'unlock') + '</button><button data-up="' + esc(e.id) + '" aria-label="Maju satu layer">↑</button><button data-down="' + esc(e.id) + '" aria-label="Mundur satu layer">↓</button></div>').join('') + '<button data-action="reset" style="margin-top:12px">Reset template ini</button>';
        } else if (tab === 'privacy') {
            html += toggle('Sembunyikan area awal & akhir', 'privacy.hideEnds', state.privacy.hideEnds, 'Potong jalur dalam radius, termasuk jalur yang melintas kembali.') + range('Radius privat (m)', 'privacy.radius', state.privacy.radius, 50, 3000, 50) + toggle('Sembunyikan tanggal & waktu', 'privacy.hideDate', state.privacy.hideDate) + toggle('Sembunyikan judul / nama lokasi', 'privacy.hideTitle', state.privacy.hideTitle) + toggle('Jalur saja — tanpa peta / nama jalan', 'privacy.noMap', state.privacy.noMap) + '<p class="ss-hint">Tambahkan koordinat rumah / lokasi sensitif. Area ini dihapus dari garis rute. Gunakan “tanpa peta” untuk menghilangkan nama jalan. Teks custom dan isi foto tetap perlu Anda periksa.</p><div class="ss-row"><input id="ss-zone-lat" type="number" min="-90" max="90" step="any" placeholder="Latitude" aria-label="Latitude privat"><input id="ss-zone-lng" type="number" min="-180" max="180" step="any" placeholder="Longitude" aria-label="Longitude privat"></div><button data-action="zone-add">Tambah lokasi · radius ' + state.privacy.radius + ' m</button>' + state.privacy.zones.map((z, i) => '<div class="ss-layer"><span class="ss-layer-name">Lokasi privat ' + (i + 1) + ' · ' + z.radius + ' m</span><button data-zone-remove="' + i + '">Hapus</button></div>').join('');
        }
        p.innerHTML = html;
        if (tab === 'filter' && !('filter' in canvas.getContext('2d'))) {
            const note = document.createElement('p'); note.className = 'ss-hint'; note.textContent = 'Blur dan koreksi warna membutuhkan Android System WebView yang lebih baru. Overlay tetap dapat digunakan.'; p.appendChild(note);
            p.querySelectorAll('[data-filter],[data-bind="background.blur"],[data-bind="background.brightness"],[data-bind="background.contrast"],[data-bind="background.saturation"]').forEach(control => { control.disabled = true; });
        }
    }
    function layerName(el) { return el.kind === 'stat' ? data.fields[el.field].label : el.kind === 'route' ? 'Jalur perjalanan' : el.kind === 'subject' ? 'Objek kendaraan / Depth' : (el.text || 'Teks').slice(0, 26); }
    async function click(event) {
        const b = event.target.closest('button'); if (!b || b.disabled || busy) return;
        const d = b.dataset, el = state.elements.find(e => e.id === selected);
        if (d.tab) { setTab(d.tab); return; }
        if (d.template) { C.applyTemplate(state, data, d.template); selected = null; state.elements.filter(e => e.kind !== 'subject').forEach(e => C.fitElement(e, state)); changed(); panel(); prepareMap(); haptic(); return; }
        if (d.accent) { state.accent = d.accent; state.route.color = d.accent; changed(); return; }
        if (d.bg) { state.background.type = d.bg; if (d.bg !== 'transparent' && state.mode === 'sticker') state.mode = 'poster'; changed(); panel(); prepareMap(); return; }
        if (d.route) { if (d.route === 'heatmap' && !data.heatmap) return; state.route.style = d.route; changed(); panel(); return; }
        if (d.sticker) { addText(d.sticker, true); return; }
        if (d.select) { selected = d.select; setTab('adjust'); schedule(); return; }
        if (d.visible || d.lock || d.up || d.down) {
            const id = d.visible || d.lock || d.up || d.down, i = state.elements.findIndex(e => e.id === id), e = state.elements[i]; if (!e) return;
            if (d.visible) e.visible = !e.visible;
            else if (d.lock) e.locked = !e.locked;
            else { const j = C.clamp(i + (d.up ? 1 : -1), 0, state.elements.length - 1); state.elements.splice(i, 1); state.elements.splice(j, 0, e); }
            changed(); panel(); return;
        }
        if (d.align && el && !el.locked && el.kind !== 'subject') {
            if (d.align === 'left') el.x = .03; if (d.align === 'center') el.x = .5 - el.w / 2; if (d.align === 'right') el.x = .97 - el.w;
            if (d.align === 'top') el.y = .03; if (d.align === 'middle') el.y = .5 - el.h / 2; if (d.align === 'bottom') el.y = .97 - el.h;
            C.fitElement(el, state); changed(); panel(); return;
        }
        if (d.filter) {
            const f = { original: [1, 1, 1], noir: [1, 1.25, 0], vivid: [1.05, 1.2, 1.5], soft: [1.15, .85, .8], cinema: [.85, 1.3, .7], faded: [1.1, .7, .65] }[d.filter];
            Object.assign(state.background, { brightness: f[0], contrast: f[1], saturation: f[2] }); changed(); panel(); return;
        }
        if (d.zoneRemove !== undefined) { state.privacy.zones.splice(Number(d.zoneRemove), 1); changed(); panel(); prepareMap(); return; }
        switch (d.action) {
        case 'close': await close(); break;
        case 'panel-close': setTab('template'); break;
        case 'undo': state = history.undo(); reconcile(); break;
        case 'redo': state = history.redo(); reconcile(); break;
        case 'theme': state.light = !state.light; state.elements.filter(e => e.kind === 'stat').forEach(e => { e.color = state.light && !['highway', 'cinematic'].includes(state.template) ? '#12212d' : '#f5f7fa'; }); changed(); break;
        case 'gallery': case 'camera': await pick(d.action === 'camera'); break;
        case 'share': case 'save': openExport(); break;
        case 'export-close': $('ss-export').hidden = true; break;
        case 'export-share': await exportImage('share'); break;
        case 'export-save': await exportImage('save'); break;
        case 'draft': if (await persist()) toast('Draft tersimpan. Anda dapat melanjutkan dari detail perjalanan ini.'); break;
        case 'add-text': { const text = $('ss-custom-text').value.trim(); if (text) addText(text, false); break; }
        case 'delete': if (el && !el.locked) { if (el.kind === 'subject') state.depth.enabled = false; state.elements = state.elements.filter(e => e.id !== el.id); selected = null; changed(); panel(); } break;
        case 'duplicate': if (el && !['subject', 'route'].includes(el.kind) && state.elements.length < 60) { const dup = C.clone(el); dup.id = 'copy-' + Date.now(); dup.x += .03; dup.y += .03; dup.locked = false; C.fitElement(dup, state); state.elements.push(dup); selected = dup.id; changed(); panel(); } else toast('Layer ini tidak dapat diduplikat.'); break;
        case 'lock': if (el) { el.locked = !el.locked; changed(); panel(); } break;
        case 'reset': if (confirm('Reset posisi, teks, dan statistik ke template ini? Foto dan privasi tetap tersimpan.')) { C.applyTemplate(state, data, state.template); selected = null; changed(); panel(); prepareMap(); } break;
        case 'toggle-route': { let e = state.elements.find(e => e.kind === 'route'); if (e) e.visible = !e.visible; else state.elements.push(C.element('route', 'route', .12, .28, .76, .38)); changed(); panel(); break; }
        case 'crop-reset': Object.assign(state.background, { x: 0, y: 0, zoom: 1, rotation: 0 }); changed(); panel(); break;
        case 'segment': await segment(); break;
        case 'manual-depth': manual = true; manualPoints = []; panel(); setStatus(); schedule(); break;
        case 'depth-back': manualPoints.pop(); schedule(); break;
        case 'depth-cancel': manual = false; manualPoints = []; panel(); schedule(); break;
        case 'depth-done': if (manualPoints.length < 3) toast('Tambahkan minimal 3 titik mengelilingi kendaraan.'); else { state.depth.asset = ''; state.depth.polygon = C.clone(manualPoints); enableDepth(); manual = false; manualPoints = []; changed(); panel(); } break;
        case 'subject-select': selected = 'subject'; setTab('adjust'); break;
        case 'depth-clear': state.depth = { enabled: false, asset: '', polygon: [] }; changed(); panel(); break;
        case 'zone-add': { const a = $('ss-zone-lat').value, b = $('ss-zone-lng').value, lat = Number(a), lng = Number(b); if (!a || !b || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) { toast('Masukkan latitude dan longitude yang valid.'); break; } if (state.privacy.zones.length >= 20) { toast('Maksimal 20 lokasi privat.'); break; } state.privacy.zones.push({ lat, lng, radius: state.privacy.radius }); changed(); panel(); prepareMap(); break; }
        }
    }
    let scalingBase = null;
    function bindInput(target) {
        const bind = target.dataset.bind; if (!bind) return false;
        const value = target.type === 'checkbox' ? target.checked : (target.type === 'range' || target.type === 'number' ? Number(target.value) : target.value);
        const parts = bind.split('.');
        if (parts[0] === 'element') {
            const e = state.elements.find(e => e.id === selected); if (!e || e.locked) return false;
            if (parts[1] === 'scale') {
                if (!scalingBase || scalingBase.id !== e.id) scalingBase = { id: e.id, w: e.w, h: e.h, x: e.x, y: e.y, fontSize: e.fontSize };
                e.w = scalingBase.w * value; e.h = scalingBase.h * value;
                e.fontSize = C.clamp(scalingBase.fontSize * value, 6, 300);
                e.x = scalingBase.x + (scalingBase.w - e.w) / 2; e.y = scalingBase.y + (scalingBase.h - e.h) / 2;
            } else e[parts[1]] = value;
            if (e.kind !== 'subject') C.fitElement(e, state);
        } else if (bind === 'ratio') { C.changeRatio(state, value); fit(); }
        else if (parts.length === 2) state[parts[0]][parts[1]] = value;
        else if (bind === 'mode') {
            if (value === 'map' && state.mode !== 'map') {
                const route = state.elements.find(e => e.kind === 'route');
                if (route) { state.posterRouteFrame = { x: route.x, y: route.y, w: route.w, h: route.h }; Object.assign(route, { x: .04, y: .04, w: .92, h: .92, visible: true }); }
            } else if (state.mode === 'map' && value !== 'map' && state.posterRouteFrame) {
                const route = state.elements.find(e => e.kind === 'route'); if (route) Object.assign(route, state.posterRouteFrame); delete state.posterRouteFrame;
            }
            state.mode = value; if (value === 'sticker') exportFormat = 'transparent'; else if (exportFormat === 'transparent') exportFormat = 'png';
        }
        if (bind === 'depth.enabled') {
            if (value && !state.depth.asset && state.depth.polygon.length < 3) { state.depth.enabled = false; target.checked = false; toast('Deteksi objek atau buat seleksi manual terlebih dahulu.'); }
            else if (value) enableDepth();
        }
        if (bind.startsWith('background.') || bind === 'ratio') C.fitPhoto(state.background, assets.get(state.background.photo), C.size(state, 1000));
        if (target.type === 'range' && target.nextElementSibling) target.nextElementSibling.textContent = Number(value).toFixed(Number(target.step) < 1 ? 2 : 0);
        return true;
    }
    function input(event) { if (busy) return; if (bindInput(event.target)) { schedule(); setStatus(); } }
    function change(event) {
        if (busy) return;
        const t = event.target;
        if (t.dataset.bind) { bindInput(t); scalingBase = null; changed(); prepareMap(); if (t.tagName === 'SELECT' || t.type === 'checkbox' || t.dataset.bind === 'element.scale') panel(); }
        else if (t.dataset.stat) {
            const id = t.dataset.stat, e = state.elements.find(e => e.field === id);
            if (e) state.elements.filter(item => item.field === id).forEach(item => { item.visible = t.checked; });
            else if (t.checked) state.elements.push(C.element('stat-' + id + '-' + Date.now(), 'stat', .1, .45, .6, .08, { field: id, color: state.light ? '#12212d' : '#f5f7fa' }));
            changed();
        } else if (t.id === 'ss-format') {
            exportFormat = t.value;
            if (exportFormat === 'transparent') { state.mode = 'sticker'; changed(); }
            else if (state.mode === 'sticker') { state.mode = 'poster'; changed(); }
            exportInfo();
        } else if (t.id === 'ss-resolution') { exportSide = Number(t.value); exportInfo(); }
    }
    function addText(text, sticker) {
        if (state.elements.length >= 60) { toast('Maksimal 60 elemen pada satu desain.'); return; }
        const id = 'text-' + Date.now(); state.elements.push(C.element(id, sticker ? 'sticker' : 'text', .15, .45, sticker ? .2 : .7, sticker ? .15 : .08, { text, fontSize: sticker ? 85 : 36, color: state.light ? '#12212d' : '#ffffff' })); selected = id; changed(); setTab('adjust');
    }
    async function reconcile() {
        selected = state.elements.some(e => e.id === selected) ? selected : null; manual = false; scalingBase = null;
        try { if (state.background.photo) await assets.image(state.background.photo); if (state.depth.asset) await assets.image(state.depth.asset); } catch (e) { toast(e.message); }
        changed(false); panel(); fit(); prepareMap();
    }
    function enableDepth() {
        state.depth.enabled = true; let e = state.elements.find(e => e.id === 'subject');
        if (!e) { e = C.element('subject', 'subject', .5, .5, 1, 1, { locked: true }); state.elements.push(e); }
        e.visible = true;
    }
    async function setPhoto(src, width, height) {
        const current = session; await assets.image(src); if (current !== session) return;
        if (state.ratio === 'original') {
            const old = C.size(state, 1000); const nextRatio = C.clamp(width / height, .25, 4);
            const nextW = nextRatio > 1 ? 1000 : Math.round(1000 * nextRatio), nextH = nextRatio > 1 ? Math.round(1000 / nextRatio) : 1000;
            state.elements.filter(e => e.kind !== 'subject').forEach(e => { const cx = e.x + e.w / 2, cy = e.y + e.h / 2; e.w *= old.w / nextW; e.h *= old.h / nextH; e.x = cx - e.w / 2; e.y = cy - e.h / 2; });
        }
        state.background.photo = src; state.background.type = 'photo'; state.photoRatio = width / height;
        Object.assign(state.background, { x: 0, y: 0, zoom: 1, rotation: 0 }); state.depth = { enabled: false, asset: '', polygon: [] };
        if (state.mode === 'card' || state.mode === 'map' || state.mode === 'sticker') state.mode = 'poster';
        if (state.ratio === 'original') state.elements.filter(e => e.kind !== 'subject').forEach(e => C.fitElement(e, state));
        changed(); panel(); fit();
    }
    async function pick(camera) {
        await persist();
        if (root.StudioBridge) {
            setBusy(true, camera ? 'Membuka kamera…' : 'Memilih foto…');
            try { const result = await native('pickPhoto', [camera ? 'camera' : 'gallery', key]); if (!result.cancelled) { await setPhoto(result.url, result.width, result.height); root.StudioBridge.takeRecoveredPhoto(key); } }
            catch (e) { toast(e.message); } finally { setBusy(false); }
        } else { const input = $('ss-file'); if (camera) input.setAttribute('capture', 'environment'); else input.removeAttribute('capture'); input.click(); }
    }
    async function importBrowserPhoto(file) {
        if (file.size > 40 * 1024 * 1024) { toast('Foto terlalu besar. Pilih foto di bawah 40 MB.'); return; }
        setBusy(true, 'Menyiapkan foto…'); let url;
        try {
            // Native path uses bounds-first BitmapFactory sampling; browser path uses resize decoding when supported.
            let image;
            if (root.createImageBitmap) { try { image = await createImageBitmap(file, { resizeWidth: 2048, resizeQuality: 'high', imageOrientation: 'from-image' }); } catch (_) {} }
            if (!image) { url = URL.createObjectURL(file); image = await assets.image(url); }
            const ratio = Math.min(1, 2048 / Math.max(image.width, image.height)), c = document.createElement('canvas'); c.width = Math.round(image.width * ratio); c.height = Math.round(image.height * ratio); c.getContext('2d').drawImage(image, 0, 0, c.width, c.height);
            const blob = await new Promise(resolve => c.toBlob(resolve, 'image/jpeg', .94)); if (!blob) throw Error('Foto tidak dapat diproses.');
            const id = await Store.image(blob); await setPhoto(id, c.width, c.height); c.width = c.height = 1; if (image.close) image.close();
        } catch (e) { toast(e.message); } finally { if (url) URL.revokeObjectURL(url); setBusy(false); }
    }
    async function segment() {
        if (!state.background.photo || !root.StudioBridge) return;
        setBusy(true, 'Memisahkan objek di perangkat…');
        try { const result = await native('segmentPhoto', [state.background.photo]); await assets.image(result.url); state.depth.asset = result.url; state.depth.polygon = []; enableDepth(); changed(); panel(); toast('Objek dipisahkan. Gunakan seleksi manual bila kendaraan belum terpilih dengan tepat.'); }
        catch (e) { toast(e.message); } finally { setBusy(false); }
    }
    function setBusy(value, message) {
        busy = value; host.setAttribute('aria-busy', String(value));
        host.querySelectorAll('.ss-top,.ss-tabs,.ss-quick,.ss-panel,.ss-carousel,.ss-export-box').forEach(el => el.classList.toggle('ss-busy', value));
        if (message) $('ss-status').textContent = message; else setStatus();
    }
    function openExport() {
        $('ss-export').hidden = false;
        exportFormat = state.mode === 'sticker' ? 'transparent' : exportFormat; $('ss-format').value = exportFormat;
        $('ss-resolution').innerHTML = [[1920, 'Full HD'], [2560, '2K'], [3840, '4K']].filter(v => v[0] <= maxSide).map(v => '<option value="' + v[0] + '">' + v[1] + ' · ' + v[0] + ' px</option>').join('');
        exportSide = Math.min(exportSide, maxSide); $('ss-resolution').value = String(exportSide); exportInfo();
    }
    function exportInfo() { const s = C.size(state, exportSide); $('ss-export-info').textContent = s.w + ' × ' + s.h + ' px' + (exportFormat === 'jpeg' ? ' · Area transparan menjadi putih.' : '') + (maxSide < 3840 ? ' · Resolusi dibatasi sesuai memori perangkat.' : ''); }
    async function exportImage(action) {
        setBusy(true, 'Merender poster…'); let output;
        try {
            await persist(); await mapTask;
            // Freeze one exact state. Renderer, assets and privacy are shared with preview.
            const snapshot = C.clone(state), s = C.size(snapshot, exportSide); output = document.createElement('canvas'); output.width = s.w; output.height = s.h;
            if (!output.getContext('2d')) throw Error('Memori gambar tidak cukup. Pilih resolusi Full HD.');
            R.render(output, snapshot, data, assets);
            if (exportFormat === 'jpeg') { const ctx = output.getContext('2d'); ctx.globalCompositeOperation = 'destination-over'; ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, s.w, s.h); ctx.globalCompositeOperation = 'source-over'; }
            const mime = exportFormat === 'jpeg' ? 'image/jpeg' : 'image/png';
            const blob = await new Promise(resolve => output.toBlob(resolve, mime, .95));
            if (!blob || blob.size === 0) throw Error('Gagal mengekspor gambar. Kurangi resolusi.');
            const filename = 'PangLink-Trip-' + Date.now() + (mime === 'image/png' ? '.png' : '.jpg');
            if (root.StudioBridge) {
                const transfer = root.StudioBridge.beginImageExport(mime, blob.size);
                if (!transfer) throw Error('Ekspor lain masih berjalan atau ukuran gambar terlalu besar.');
                try {
                    for (let offset = 0; offset < blob.size; offset += 49152) {
                        const chunk = blob.slice(offset, offset + 49152);
                        const b64 = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = reject; reader.readAsDataURL(chunk); });
                        if (!root.StudioBridge.appendImageExport(transfer, b64)) throw Error('Gagal menulis gambar. Periksa ruang penyimpanan.');
                    }
                    const result = await native('finishImageExport', [transfer, action]);
                    if (!result.cancelled) toast(action === 'save' ? 'Poster tersimpan di galeri / Pictures/PangLink.' : 'Menu bagikan dibuka.');
                } catch (e) { root.StudioBridge.cancelImageExport(transfer); throw e; }
            } else {
                const file = new File([blob], filename, { type: mime });
                if (action === 'share' && navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ title: 'Perjalanan PangLink', files: [file] });
                else { const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10000); toast('Gambar diunduh. Native sharing tersedia di aplikasi Android.'); }
            }
        } catch (e) { if (e.name !== 'AbortError') toast(e.message || 'Ekspor gagal. Coba Full HD.'); }
        finally { if (output) output.width = output.height = 1; setBusy(false); }
    }
    function pointerPoint(event) { const r = handles.getBoundingClientRect(); return { x: (event.clientX - r.left) * handles.width / r.width, y: (event.clientY - r.top) * handles.height / r.height }; }
    function localPoint(p, e) { const cx = (e.x + e.w / 2) * canvas.width, cy = (e.y + e.h / 2) * canvas.height, a = -e.rotation * Math.PI / 180; return { x: (p.x - cx) * Math.cos(a) - (p.y - cy) * Math.sin(a), y: (p.x - cx) * Math.sin(a) + (p.y - cy) * Math.cos(a) }; }
    function handlePositions(e) {
        const w = e.w * canvas.width, h = e.h * canvas.height, cx = (e.x + e.w / 2) * canvas.width, cy = (e.y + e.h / 2) * canvas.height, a = e.rotation * Math.PI / 180;
        const transform = (x, y) => ({ x: cx + x * Math.cos(a) - y * Math.sin(a), y: cy + x * Math.sin(a) + y * Math.cos(a) });
        return { resize: transform(w / 2, h / 2), rotate: transform(0, -h / 2 - 30), corners: [transform(-w / 2, -h / 2), transform(w / 2, -h / 2), transform(w / 2, h / 2), transform(-w / 2, h / 2)] };
    }
    function pointerDown(event) {
        if (busy || event.button > 0) return; event.preventDefault(); handles.setPointerCapture(event.pointerId);
        const p = pointerPoint(event);
        if (manual) {
            const img = assets.get(state.background.photo); if (img) { manualPoints.push(R.inversePhoto(p.x, p.y, img, state.background, canvas.width, canvas.height)); schedule(); } return;
        }
        pointers.set(event.pointerId, p);
        if (pointers.size > 2) return;
        if (pointers.size === 1) {
            let e = state.elements.find(e => e.id === selected), mode = 'move';
            const tolerance = 16 * canvas.width / handles.getBoundingClientRect().width;
            if (e && !e.locked && e.kind !== 'subject') {
                const hs = handlePositions(e);
                if (Math.hypot(p.x - hs.resize.x, p.y - hs.resize.y) < tolerance) mode = 'resize';
                else if (Math.hypot(p.x - hs.rotate.x, p.y - hs.rotate.y) < tolerance) mode = 'rotate';
                else e = null;
            } else e = null;
            if (!e && tab !== 'crop') e = state.elements.slice().reverse().find(layer => {
                if (layer.locked || !R.visible(layer, state) || layer.kind === 'subject') return false;
                const q = localPoint(p, layer); return Math.abs(q.x) <= layer.w * canvas.width / 2 && Math.abs(q.y) <= layer.h * canvas.height / 2;
            });
            selected = e ? e.id : null;
            gesture = { mode: e ? mode : 'background', start: p, before: C.clone(state), moved: false };
            haptic(); schedule();
        } else if (pointers.size === 2 && gesture) {
            const pts = Array.from(pointers.values()); gesture.before = C.clone(state); gesture.distance = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y); gesture.angle = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x); gesture.mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
        }
    }
    function pointerMove(event) {
        if (!pointers.has(event.pointerId) || !gesture || busy) return;
        const p = pointerPoint(event); pointers.set(event.pointerId, p); gesture.moved = true;
        const e = state.elements.find(e => e.id === selected), old = gesture.before.elements.find(e => e.id === selected);
        const dx = (p.x - gesture.start.x) / canvas.width, dy = (p.y - gesture.start.y) / canvas.height;
        let zoom = 1, rotation = 0, midx = dx, midy = dy;
        if (pointers.size === 2 && gesture.distance) {
            const pts = Array.from(pointers.values()); zoom = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) / gesture.distance;
            rotation = (Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x) - gesture.angle) * 180 / Math.PI;
            midx = ((pts[0].x + pts[1].x) / 2 - gesture.mid.x) / canvas.width; midy = ((pts[0].y + pts[1].y) / 2 - gesture.mid.y) / canvas.height;
        }
        if (e && old && !e.locked) {
            if (pointers.size === 2) { e.w = old.w * C.clamp(zoom, .2, 5); e.h = old.h * C.clamp(zoom, .2, 5); e.fontSize = C.clamp(old.fontSize * zoom, 6, 300); e.x = old.x + (old.w - e.w) / 2 + midx; e.y = old.y + (old.h - e.h) / 2 + midy; e.rotation = old.rotation + rotation; }
            else if (gesture.mode === 'resize') {
                const q = localPoint(p, old), factor = C.clamp(Math.max(q.x / (old.w * canvas.width / 2), q.y / (old.h * canvas.height / 2)), .2, 5); e.w = old.w * factor; e.h = old.h * factor; e.fontSize = C.clamp(old.fontSize * factor, 6, 300); e.x = old.x + (old.w - e.w) / 2; e.y = old.y + (old.h - e.h) / 2;
            } else if (gesture.mode === 'rotate') { const cx = (old.x + old.w / 2) * canvas.width, cy = (old.y + old.h / 2) * canvas.height; e.rotation = Math.atan2(p.y - cy, p.x - cx) * 180 / Math.PI + 90; }
            else { e.x = old.x + dx; e.y = old.y + dy; }
            gesture.guideX = gesture.guideY = false;
            if (Math.abs(e.x + e.w / 2 - .5) < .012) { e.x = .5 - e.w / 2; gesture.guideX = true; }
            if (Math.abs(e.y + e.h / 2 - .5) < .012) { e.y = .5 - e.h / 2; gesture.guideY = true; }
            const snapAngle = Math.round(e.rotation / 90) * 90;
            if (Math.abs(e.rotation - snapAngle) < 3) e.rotation = snapAngle;
            C.fitElement(e, state);
        } else if (state.background.type === 'photo') {
            const b = gesture.before.background;
            state.background.x = C.clamp(b.x + midx, -.75, .75); state.background.y = C.clamp(b.y + midy, -.75, .75);
            if (pointers.size === 2) { state.background.zoom = C.clamp(b.zoom * zoom, 1, 4); state.background.rotation = C.clamp(b.rotation + rotation, -180, 180); }
            C.fitPhoto(state.background, assets.get(state.background.photo), C.size(state, 1000));
        }
        schedule();
    }
    function pointerUp(event) {
        pointers.delete(event.pointerId);
        if (pointers.size) {
            if (gesture) { gesture.start = Array.from(pointers.values())[0]; gesture.before = C.clone(state); gesture.distance = 0; gesture.mode = selected ? 'move' : 'background'; }
            return;
        }
        if (gesture) { changed(); gesture = null; if (tab === 'adjust' || tab === 'crop') panel(); prepareMap(); schedule(); }
    }
    function pointerCancel(event) { pointerUp(event); }
    function drawHandles() {
        const ctx = handles.getContext('2d'); ctx.clearRect(0, 0, handles.width, handles.height);
        const e = state.elements.find(e => e.id === selected);
        if (e && R.visible(e, state) && e.kind !== 'subject') {
            const hs = handlePositions(e); ctx.strokeStyle = e.locked ? '#ffda4e' : '#00e5ff'; ctx.lineWidth = 2; ctx.setLineDash([6, 4]); ctx.beginPath(); hs.corners.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.closePath(); ctx.stroke(); ctx.setLineDash([]);
            if (!e.locked) [hs.resize, hs.rotate].forEach(p => { ctx.beginPath(); ctx.arc(p.x, p.y, 9, 0, Math.PI * 2); ctx.fillStyle = '#00e5ff'; ctx.fill(); ctx.strokeStyle = '#051723'; ctx.stroke(); });
        }
        if (gesture) { ctx.strokeStyle = '#ff2bd6'; ctx.lineWidth = 1.5; if (gesture.guideX) { ctx.beginPath(); ctx.moveTo(canvas.width / 2, 0); ctx.lineTo(canvas.width / 2, canvas.height); ctx.stroke(); } if (gesture.guideY) { ctx.beginPath(); ctx.moveTo(0, canvas.height / 2); ctx.lineTo(canvas.width, canvas.height / 2); ctx.stroke(); } }
        if (manual && manualPoints.length) {
            const image = assets.get(state.background.photo); if (!image) return;
            const b = state.background, w = canvas.width, h = canvas.height, a = b.rotation * Math.PI / 180;
            const cover = Math.max((Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a))) / image.width, (Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a))) / image.height) * b.zoom;
            const pts = manualPoints.map(p => { const x = (p.x - .5) * image.width * cover, y = (p.y - .5) * image.height * cover; return { x: w / 2 + b.x * w + x * Math.cos(a) - y * Math.sin(a), y: h / 2 + b.y * h + x * Math.sin(a) + y * Math.cos(a) }; });
            ctx.strokeStyle = '#00e5ff'; ctx.lineWidth = 3; ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.stroke(); pts.forEach(p => { ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(p.x, p.y, 5, 0, Math.PI * 2); ctx.fill(); });
        }
    }
    function keyDown(event) {
        const el = state.elements.find(e => e.id === selected); if (!el || el.locked || busy) return;
        const d = event.shiftKey ? .02 : .003;
        if (event.key === 'ArrowLeft') el.x -= d; else if (event.key === 'ArrowRight') el.x += d; else if (event.key === 'ArrowUp') el.y -= d; else if (event.key === 'ArrowDown') el.y += d;
        else if (event.key === 'Delete') { if (el.kind === 'subject') state.depth.enabled = false; state.elements = state.elements.filter(e => e.id !== el.id); selected = null; }
        else return;
        event.preventDefault(); if (selected && el.kind !== 'subject') C.fitElement(el, state); changed(); panel();
    }
    async function pruneNativeAssets(includeLiveHistory) {
        if (!root.StudioBridge || typeof root.StudioBridge.pruneAssets !== 'function' || !Store || typeof Store.listAssetUrls !== 'function') return;
        try {
            const extra = [];
            if (includeLiveHistory && state) extra.push(state);
            if (includeLiveHistory && history && Array.isArray(history.items)) {
                history.items.forEach(item => { try { extra.push(JSON.parse(item)); } catch (_) {} });
            }
            const keep = await Store.listAssetUrls(extra);
            root.StudioBridge.pruneAssets(JSON.stringify(keep));
        } catch (_) {}
    }
    async function open(car, trip) {
        if (!car || !trip || !trip.tripId) throw Error('Pilih perjalanan yang tersimpan terlebih dahulu.');
        if (host && !host.hidden) return;
        if (!host) markup();
        session++; data = C.tripData(car, trip); key = JSON.stringify([data.carId, data.id]); state = C.create(data); history = new C.History(state); assets = new R.Assets(); selected = null; tab = 'template'; busy = false; closing = false; manual = false; scalingBase = null; pointers.clear(); gesture = null;
        lastFocus = document.activeElement; previousOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden'; host.hidden = false;
        $('ss-export').hidden = true; $('ss-toast').hidden = true; $('ss-draft').textContent = 'MEMUAT DRAFT…'; $('ss-carousel').innerHTML = '';
        setBusy(true, 'Memuat draft…');
        try { if (root.StudioBridge) maxSide = Number(root.StudioBridge.maxExportSide()) || 1920; else maxSide = navigator.deviceMemory && navigator.deviceMemory < 4 ? 1920 : 3840; } catch (_) { maxSide = 1920; }
        if (document.fonts) {
            try { await Promise.all(['500 24px StudioSpace', '800 24px StudioSpace', '500 24px StudioNunito', '800 24px StudioNunito'].map(f => document.fonts.load(f))); }
            catch (_) { toast('Font lokal tidak dapat dimuat; menggunakan font sistem.'); }
        }
        try {
            const saved = await Store.load(key), restored = saved && C.restore(saved.state, data); if (restored) { state = restored; $('ss-draft').textContent = 'DRAFT DILANJUTKAN'; } else $('ss-draft').textContent = 'DESAIN BARU · AUTOSAVE AKTIF';
        }
        catch (e) { toast(e.message); }
        history = new C.History(state); await reconcile();
        if (root.StudioBridge) {
            try { const recovered = JSON.parse(root.StudioBridge.takeRecoveredPhoto(key)); if (recovered.url) { await setPhoto(recovered.url, recovered.width, recovered.height); toast('Foto dari kamera / galeri dipulihkan ke draft ini.'); } } catch (_) { toast('Foto pemulihan tidak dapat dibaca.'); }
        }
        setBusy(false); setTab('template'); thumbnails(); host.querySelector('[data-action="close"]').focus();
        pruneNativeAssets(true);
    }
    async function close() {
        if (!host || host.hidden || closing) return;
        if (busy) { toast('Tunggu proses foto / ekspor selesai.'); return; }
        closing = true;
        if (!await persist() && !confirm('Draft gagal disimpan. Tetap tutup editor?')) { closing = false; return; }
        host.hidden = true; session++; clearTimeout(saveTimer); clearTimeout(thumbTimer); scalingBase = null; assets.clear(); Store.release(); document.body.style.overflow = previousOverflow;
        closing = false;
        pruneNativeAssets(false);
        if (lastFocus && lastFocus.isConnected) lastFocus.focus();
    }
    function back() {
        if (!host || host.hidden) return false;
        if (busy) { toast('Tunggu proses selesai.'); return true; }
        if (!$('ss-export').hidden) $('ss-export').hidden = true;
        else if (manual) { manual = false; manualPoints = []; panel(); schedule(); }
        else if (tab !== 'template') setTab('template'); else close(); return true;
    }
    root.TripShareStudio = { open, close, back, isOpen: () => !!host && !host.hidden };
}(window));
