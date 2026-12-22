# Called from C++ and from the page by name.
-keep class app.safelight.Native { *; }
-keep interface app.safelight.Native$TileListener { *; }
-keep class * implements app.safelight.Native$TileListener { *; }
-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }
