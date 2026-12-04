# Preserve JavaScript bridge annotations and bridge classes exposed to WebView.
-keepattributes *Annotation*
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.panglink.companion.MainActivity$CompanionBridge { *; }
-keep class com.panglink.companion.TripStudioBridge { *; }
