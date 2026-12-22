package app.safelight

import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.util.Log
import androidx.core.content.FileProvider
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Uses the app as a person would: open the window, bring a photo in, press Develop, look at the result. */
@RunWith(AndroidJUnit4::class)
class WindowTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext.applicationContext as SafelightApp

    private fun ActivityScenario<MainActivity>.js(code: String): String {
        val done = CountDownLatch(1)
        var out = ""
        onActivity { a -> a.web.evaluateJavascript("(()=>{try{return String($code)}catch(e){return 'error '+e.message}})()") { out = it.trim('"'); done.countDown() } }
        done.await(30, TimeUnit.SECONDS)
        return out
    }
    private fun ActivityScenario<MainActivity>.until(what: String, seconds: Int, code: String) {
        repeat(seconds) { if (js(code) == "true") return; Thread.sleep(1000) }
        shot("failed-" + what.replace(' ', '-'))
        fail("$what did not happen in $seconds s; page shows: ${js("document.querySelector('.place.here')?.innerText")}, note: ${js("document.querySelector('.note')?.innerText")}")
    }
    private fun shot(name: String) {
        val b = instrumentation.uiAutomation.takeScreenshot() ?: return
        val folder = File(app.getExternalFilesDir(null), "screens").apply { mkdirs() }
        File(folder, "$name.png").outputStream().use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
        Log.i("Safelight", "screenshot $name")
    }
    private val here = "document.querySelector('.place.here')?.getAttribute('aria-label')"
    private fun press(label: String) = "(()=>{const b=[...document.querySelectorAll('.place.here button')].find(b=>b.offsetParent!==null&&(b.innerText+' '+(b.getAttribute('aria-label')||'')).includes('$label'));b.click();return true})()"

    @Test fun sharedPhotoIsEnhancedInTheWindow() {
        instrumentation.uiAutomation.executeShellCommand("pm grant app.safelight android.permission.POST_NOTIFICATIONS").close()
        val shared = File(app.cacheDir, "shared").apply { mkdirs() }
        val photo = File(shared, "Çiçekli kedi фото.png")
        instrumentation.context.assets.open("cat.png").use { i -> photo.outputStream().use { i.copyTo(it) } }
        ActivityScenario.launch(MainActivity::class.java).use { s ->
            s.until("the bench", 90, "$here=='Bench'&&document.querySelector('.edge span').innerText.includes('Works offline')")
            Thread.sleep(6000)
            shot("1-bench")
            s.onActivity { a ->
                // The app refuses links to its own files from outside, so the photo is taken in like one from the picker.
                val item = app.prints.take(photo.name) { photo.copyTo(it, true) }.json()
                val picked = org.json.JSONObject().put("images", org.json.JSONArray().put(item)).put("problems", org.json.JSONArray())
                a.web.evaluateJavascript("safelightReceive({event:'received',data:$picked})", null)
            }
            s.until("the estimate", 240, "document.querySelector('.tape.main small')?.innerText.startsWith('about')")
            Thread.sleep(4000)
            shot("2-photo-on-the-bench")
            assertTrue(s.js("document.querySelector('.head:not(.gone) b').innerText").contains("kedi"))
            s.js(press("Fast"))
            s.until("the estimate for Fast", 120, "document.querySelector('.tape.main small')?.innerText.startsWith('about')")
            s.js(press("Develop"))
            s.until("the tray", 60, "['Developing','Result'].includes($here)")
            Thread.sleep(600)
            shot("3-tray")
            s.until("the result", 300, "$here=='Result'")
            Thread.sleep(9000)
            shot("4-daylight")
            s.js(press("Drying line"))
            s.until("the line", 30, "$here=='Drying line'")
            Thread.sleep(6000)
            shot("5-line")
            s.js(press("Bench"))
            s.until("the bench again", 30, "$here=='Bench'")
        }
        assertTrue(app.prints.list().length() > 0)
    }

    @Test fun cameraOpensAndAPhotoIsDevelopedWithoutMoreTaps() {
        for (p in listOf("CAMERA", "POST_NOTIFICATIONS")) instrumentation.uiAutomation.executeShellCommand("pm grant app.safelight android.permission.$p").close()
        app.getSharedPreferences("choices", 0).edit().putString("mode", "fast").putString("scale", "1").commit()
        ActivityScenario.launch(MainActivity::class.java).use { s ->
            s.until("the bench", 90, "$here=='Bench'&&document.querySelector('.edge span').innerText.includes('Works offline')")
            s.js(press("Camera"))
            s.until("the camera", 60, "$here=='Camera'&&!document.querySelector('.shutter').disabled")
            Thread.sleep(6000)
            shot("6-enlarger")
            s.js("document.querySelector('.shutter').click()")
            s.until("the tray", 90, "['Developing','Result'].includes($here)")
            s.until("the result", 900, "$here=='Result'")
            Thread.sleep(8000)
            shot("7-camera-result")
        }
    }

    /** What the system sees from outside: other apps can hand photos over. */
    @Test fun otherAppsCanShareToSafelight() {
        val send = Intent(Intent.ACTION_SEND).setType("image/jpeg").putExtra(Intent.EXTRA_STREAM, Uri.parse("content://media/1"))
        val found = instrumentation.context.packageManager.queryIntentActivities(send, 0)
        assertTrue(found.any { it.activityInfo.packageName == "app.safelight" })
        assertTrue(FileProvider.getUriForFile(app, "app.safelight.files", File(app.cacheDir, "shared/x.png")).toString().startsWith("content://"))
    }
}
