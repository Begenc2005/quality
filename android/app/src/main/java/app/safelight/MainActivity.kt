package app.safelight

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Log
import android.view.HapticFeedbackConstants
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.util.concurrent.Executors

/** One window: the camera preview behind, the page in front, and the message bridge between them. */
class MainActivity : ComponentActivity() {
    private val app get() = application as SafelightApp
    private val developer get() = app.developer
    private val exporter by lazy { Exporter(this, app.prints) }
    private val files = Executors.newFixedThreadPool(2)
    lateinit var web: WebView
        private set
    private lateinit var camera: CameraBox
    private var insets = JSONObject().put("top", 0).put("right", 0).put("bottom", 0).put("left", 0)
    private var pageReady = false
    private val early = ArrayList<Pair<String, JSONObject>>()

    private var picked: ((List<Uri>) -> Unit)? = null
    private val picker = registerForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(30)) { picked?.invoke(it); picked = null }
    private var permitted: ((Boolean) -> Unit)? = null
    private val permission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { permitted?.invoke(it); permitted = null }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
        val root = FrameLayout(this)
        web = WebView(this)
        web.setBackgroundColor(Color.TRANSPARENT)
        web.isHapticFeedbackEnabled = true
        web.overScrollMode = WebView.OVER_SCROLL_NEVER
        web.isVerticalScrollBarEnabled = false
        web.isHorizontalScrollBarEnabled = false
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = false
            allowFileAccess = false
            allowContentAccess = false
            setSupportZoom(false)
            textZoom = 100
            mediaPlaybackRequiresUserGesture = false
        }
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        camera = CameraBox(this, root)
        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/media/") { path -> media(path) }
            .addPathHandler("/") { path -> asset(path.ifEmpty { "index.html" }) }
            .build()
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? = loader.shouldInterceptRequest(request.url)
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = request.url.host != WebViewAssetLoader.DEFAULT_DOMAIN
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                // The system may end the page to save memory while a photo is being developed. Open a new one.
                Log.w("Safelight", "page ended, crashed=${detail.didCrash()}")
                recreate()
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(m: ConsoleMessage): Boolean {
                if (m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) Log.e("Safelight", "page: ${m.message()} (${m.lineNumber()})")
                return true
            }
        }
        web.addJavascriptInterface(object {
            @JavascriptInterface
            fun postMessage(message: String) { runOnUiThread { if (!isDestroyed) handle(JSONObject(message)) } }
        }, "SafelightHost")
        root.addView(web, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        setContentView(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, all ->
            val i = all.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val d = resources.displayMetrics.density
            insets = JSONObject().put("top", (i.top / d).toInt()).put("right", (i.right / d).toInt()).put("bottom", (i.bottom / d).toInt()).put("left", (i.left / d).toInt())
            if (pageReady) emit("insets", insets)
            all
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() { if (pageReady) emit("back", null) else moveTaskToBack(true) }
        })
        developer.listener = { event, data -> runOnUiThread { if (!isDestroyed) emit(event, data) } }
        web.loadUrl("https://${WebViewAssetLoader.DEFAULT_DOMAIN}/")
        if (savedInstanceState == null) receive(intent)
    }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); receive(intent) }

    override fun onDestroy() {
        developer.listener = null
        files.shutdown()
        web.destroy()
        super.onDestroy()
    }

    // ------------------------------------------------------------ files for the page

    private fun reply(mime: String, stream: java.io.InputStream) = WebResourceResponse(mime, if (mime.startsWith("text") || mime.endsWith("javascript")) "utf-8" else null, 200, "OK", mapOf("Cache-Control" to "no-store"), stream)
    private fun missing() = WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), "".byteInputStream())

    private fun asset(path: String): WebResourceResponse = try {
        val mime = when (path.substringAfterLast('.')) {
            "html" -> "text/html"; "js" -> "text/javascript"; "css" -> "text/css"; "woff2" -> "font/woff2"; else -> "text/plain"
        }
        reply(mime, assets.open("ui/$path"))
    } catch (_: IOException) { missing() }

    private fun media(path: String): WebResourceResponse {
        val base = when (path.substringBefore('/')) { "bench" -> app.prints.bench; "prints" -> app.prints.line; else -> return missing() }
        val file = File(base, path.substringAfter('/')).canonicalFile
        if (!file.path.startsWith(base.canonicalPath + File.separator) || !file.isFile) return missing()
        return reply(if (file.extension == "png") "image/png" else "image/jpeg", FileInputStream(file))
    }

    // ------------------------------------------------------------ messages

    private fun emit(event: String, data: JSONObject?) {
        if (!pageReady && event == "received") { early.add(event to data!!); return }
        send(JSONObject().put("event", event).put("data", data ?: JSONObject.NULL))
    }
    private fun send(message: JSONObject) = web.evaluateJavascript("window.safelightReceive&&safelightReceive($message)", null)

    private fun answer(id: Int, result: Result<Any?>) = runOnUiThread {
        if (isDestroyed) return@runOnUiThread
        val m = JSONObject().put("id", id)
        result.onSuccess { m.put("result", if (it == null || it == Unit) JSONObject.NULL else it) }
        result.onFailure { e ->
            if (e !is Trouble) Log.e("Safelight", "call failed", e)
            m.put("error", when { e is Trouble -> e.code; e is OutOfMemoryError -> "out_of_memory"; isDiskFull(e) -> "disk_full"; else -> "engine_failed" })
        }
        send(m)
    }

    private fun handle(m: JSONObject) {
        val id = m.getInt("id")
        val p = m.getJSONObject("params")
        fun now(block: () -> Any?) = answer(id, runCatching(block))
        fun later(block: () -> Any?) = files.execute { answer(id, runCatching(block)) }
        when (m.getString("method")) {
            "deviceInfo" -> later { deviceInfo() }
            "listHistory" -> later { JSONObject().put("items", app.prints.list()) }.also { ready() }
            "pickImage" -> {
                picked = { uris -> later { importAll(uris) } }
                try { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) } catch (e: Exception) { picked = null; answer(id, Result.failure(e)) }
            }
            "discard" -> later { app.prints.discard(p.getString("id")) }
            "estimate" -> developer.estimate(p.getString("id"), p.getString("mode"), p.getInt("scale"), p.getDouble("limit")) { answer(id, it) }
            "enhance" -> now {
                val job = developer.add(app.prints.source(p.getString("id")), p.getString("mode"), p.getInt("scale"), p.getDouble("limit"))
                askForNotifications()
                try { DevelopService.start(this) } catch (e: IllegalStateException) { Log.w("Safelight", "service", e) }
                JSONObject().put("job", job.id)
            }
            "cancel" -> now { developer.cancel(p.getString("job")) }
            "save" -> withStorage(id) { later { JSONObject().put("saved", true).put("where", exporter.save(p.getString("id"), p.getString("format"), p.getInt("quality"))) } }
            "share" -> later { exporter.share(p.getString("id"), p.getString("format"), p.getInt("quality")).let { runOnUiThread { startActivity(it) } }; null }
            "region" -> later { region(p) }
            "deleteHistory" -> later { app.prints.remove(p.getString("id")) }
            "restoreHistory" -> later { app.prints.restore(p.getString("id")) }
            "openCamera" -> openCamera(id, p.getBoolean("front"))
            "cameraFrame" -> now {
                val d = web.width.toDouble() / p.optDouble("view", web.width / resources.displayMetrics.density.toDouble())
                camera.place((p.getDouble("x") * d).toInt(), (p.getDouble("y") * d).toInt(), (p.getDouble("w") * d).toInt() + 1, (p.getDouble("h") * d).toInt() + 1, (p.optDouble("radius", 0.0) * d).toFloat())
            }
            "capture" -> {
                val shot = File(cacheDir, "shot.jpg")
                camera.take(shot, p.getBoolean("flash")) { trouble ->
                    if (trouble != null) answer(id, Result.failure(trouble))
                    else later {
                        val name = "Photo ${java.text.SimpleDateFormat("yyyy-MM-dd HH.mm.ss", java.util.Locale.ROOT).format(java.util.Date())}.jpg"
                        app.prints.take(name) { file -> if (!shot.renameTo(file)) { shot.copyTo(file, true); shot.delete() } }.json()
                    }
                }
            }
            "closeCamera" -> now { camera.close() }
            "daylight" -> now {
                WindowCompat.getInsetsController(window, web).apply { val on = p.getBoolean("on"); isAppearanceLightStatusBars = on; isAppearanceLightNavigationBars = on }
                null
            }
            "haptic" -> now {
                web.performHapticFeedback(when (p.getString("kind")) {
                    "tick" -> HapticFeedbackConstants.CLOCK_TICK
                    "shutter" -> HapticFeedbackConstants.VIRTUAL_KEY
                    else -> if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.KEYBOARD_TAP
                })
                null
            }
            "setPreference" -> now { getSharedPreferences("choices", MODE_PRIVATE).edit().putString(p.getString("key"), p.getString("value")).apply() }
            "leave" -> now { moveTaskToBack(true); null }
            else -> answer(id, Result.failure(Trouble("engine_failed")))
        }
    }

    /** The page listens from now on: hand over what arrived before. */
    private fun ready() {
        pageReady = true
        early.toList().also { early.clear() }.forEach { emit(it.first, it.second) }
    }

    private fun deviceInfo() = JSONObject().put("platform", "android").put("version", BuildConfig.VERSION_NAME).put("gpu", developer.gpu ?: JSONObject.NULL)
        .put("nativeCamera", true).put("hasCamera", packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)).put("canShare", true).put("canPaste", false)
        .put("safeArea", insets).put("preferences", JSONObject(getSharedPreferences("choices", MODE_PRIVATE).all as Map<*, *>)).put("jobs", developer.active())

    private fun region(p: JSONObject): JSONObject {
        val file = File(app.prints.folder(p.getString("id")), if (p.getString("which") == "before") "original" else "result.png")
        val picture = Picture.open(file)
        val x = (p.getDouble("x") * picture.width).toInt().coerceIn(0, picture.width - 1)
        val y = (p.getDouble("y") * picture.height).toInt().coerceIn(0, picture.height - 1)
        val w = (p.getDouble("w") * picture.width).toInt().coerceIn(1, picture.width - x)
        val h = (p.getDouble("h") * picture.height).toInt().coerceIn(1, picture.height - y)
        var sample = 1
        while (maxOf(w, h) / (sample * 2) >= p.getInt("size")) sample *= 2
        val part = picture.Regions().use { it.read(x, y, w, h, sample) }
        val folder = File(app.prints.bench, "views").apply { mkdirs() }
        folder.listFiles()?.sortedBy { it.lastModified() }?.dropLast(6)?.forEach { it.delete() }
        val out = File(folder, "${app.prints.newId("v")}.${if (picture.hasAlpha) "png" else "jpg"}")
        part.writeTo(out, picture.hasAlpha, 94)
        part.recycle()
        return JSONObject().put("url", "/media/bench/views/${out.name}")
    }

    // ------------------------------------------------------------ photos from other places

    private fun name(uri: Uri): String {
        val found = try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
        } catch (_: Exception) { null }
        return found ?: uri.lastPathSegment?.substringAfterLast('/') ?: "Photo"
    }
    private fun importAll(uris: List<Uri>): JSONObject {
        val images = JSONArray()
        val problems = JSONArray()
        for (uri in uris) {
            val name = name(uri)
            try {
                images.put(app.prints.take(name) { file ->
                    val stream = try { contentResolver.openInputStream(uri) } catch (e: SecurityException) { throw Trouble("gone", e) }
                    (stream ?: throw Trouble("gone")).use { input -> file.outputStream().use { input.copyTo(it, 1 shl 18) } }
                }.json())
            } catch (e: Exception) {
                Log.w("Safelight", "cannot open a photo", e)
                problems.put(JSONObject().put("name", name).put("code", (e as? Trouble)?.code ?: "damaged_file"))
            }
        }
        return JSONObject().put("images", images).put("problems", problems)
    }
    /** Photos shared from another app, or opened with "Open with". */
    private fun receive(intent: Intent?) {
        val uris = when (intent?.action) {
            Intent.ACTION_SEND -> listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
            Intent.ACTION_SEND_MULTIPLE -> IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
            Intent.ACTION_VIEW, Intent.ACTION_EDIT -> listOfNotNull(intent.data)
            else -> return
        }.filter { it.scheme == "content" && it.authority != "$packageName.files" }.take(30)
        if (uris.isEmpty()) return
        if (pageReady) emit("receiving", JSONObject().put("count", uris.size))
        files.execute { val all = importAll(uris); runOnUiThread { if (!isDestroyed) emit("received", all) } }
    }

    // ------------------------------------------------------------ permissions

    private fun openCamera(id: Int, front: Boolean) {
        val open = { camera.open(front) { answer(id, it) } }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) { open(); return }
        permitted = { yes ->
            if (yes) open()
            else answer(id, Result.failure(Trouble(if (shouldShowRequestPermissionRationale(Manifest.permission.CAMERA)) "camera_denied" else "camera_blocked")))
        }
        permission.launch(Manifest.permission.CAMERA)
    }
    private fun withStorage(id: Int, then: () -> Unit) {
        val what = Manifest.permission.WRITE_EXTERNAL_STORAGE
        if (Build.VERSION.SDK_INT >= 29 || ContextCompat.checkSelfPermission(this, what) == PackageManager.PERMISSION_GRANTED) { then(); return }
        permitted = { yes -> if (yes) then() else answer(id, Result.failure(Trouble("cannot_write"))) }
        permission.launch(what)
    }
    /** Asked once, when the first photo goes into the tray, because only then it makes sense. */
    private fun askForNotifications() {
        if (Build.VERSION.SDK_INT < 33) return
        val choices = getSharedPreferences("asked", MODE_PRIVATE)
        if (choices.getBoolean("notifications", false) || ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return
        choices.edit().putBoolean("notifications", true).apply()
        permitted = { }
        permission.launch(Manifest.permission.POST_NOTIFICATIONS)
    }
}
