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
    /** How fast the page draws here, and which effects it has given up. */
    private fun ActivityScenario<MainActivity>.pace(where: String) {
        js("(window.__n=0,window.__t=performance.now(),(function f(){window.__n++;if(performance.now()-window.__t<3000)requestAnimationFrame(f);else window.__fps=window.__n/3})(),1)")
        Thread.sleep(3500)
        Log.i("Safelight", "pace at $where: ${js("Math.round(window.__fps)+' fps, '+(document.documentElement.className||'all effects')+', '+innerWidth+'x'+innerHeight+'@'+devicePixelRatio")}")
    }
    private val here = "document.querySelector('.place.here')?.getAttribute('aria-label')"
    private fun press(label: String) = "(()=>{const b=[...document.querySelectorAll('.place.here button, .bar button, .menu.here button')].find(b=>b.offsetParent!==null&&(b.innerText+' '+(b.getAttribute('aria-label')||'')).includes('$label'));b.click();return true})()"

    @Test fun sharedPhotoIsEnhancedInTheWindow() {
        instrumentation.uiAutomation.executeShellCommand("pm grant app.safelight android.permission.POST_NOTIFICATIONS").close()
        val shared = File(app.cacheDir, "shared").apply { mkdirs() }
        val photo = File(shared, "Çiçekli kedi фото.png")
        instrumentation.context.assets.open("cat.png").use { i -> photo.outputStream().use { i.copyTo(it) } }
        ActivityScenario.launch(MainActivity::class.java).use { s ->
            s.until("the start screen", 90, "$here=='Start'&&document.querySelector('.engine').textContent.includes('Works offline')")
            Thread.sleep(6000)
            s.pace("start")
            shot("1-start")
            s.onActivity { a ->
                // The app refuses links to its own files from outside, so the photo is taken in like one from the picker.
                val item = app.prints.take(photo.name) { photo.copyTo(it, true) }.json()
                val picked = org.json.JSONObject().put("images", org.json.JSONArray().put(item)).put("problems", org.json.JSONArray())
                a.web.evaluateJavascript("safelightReceive({event:'received',data:$picked})", null)
            }
            s.until("the estimate", 240, "document.querySelector('.sheet .main small')?.innerText.match(/^about|^a few/)!=null")
            Thread.sleep(4000)
            s.pace("photo")
            shot("2-photo")
            assertTrue(s.js("document.querySelector('.title b').innerText").contains("kedi"))
            s.js(press("Fast"))
            s.until("the estimate for Fast", 120, "document.querySelector('.sheet .main small')?.innerText.match(/^about|^a few/)!=null")
            s.js("document.querySelector('.place.here .sheet .main').click()")
            s.until("the work", 60, "['Enhancing','Result'].includes($here)")
            Thread.sleep(600)
            shot("3-enhancing")
            s.until("the result", 300, "$here=='Result'")
            Thread.sleep(9000)
            shot("4-result")
            s.js(press("New photo"))
            s.until("the start screen again", 30, "$here=='Start'")
            s.js(press("Library"))
            s.until("the library", 30, "$here=='Library'&&!!document.querySelector('.print img:not(.soft)')")
            Thread.sleep(3000)
            s.pace("library")
            shot("5-library")
            s.js(press("Appearance"))
            Thread.sleep(1500)
            s.js(press("Darkroom"))
            s.until("the darkroom", 90, "$here=='Bench'")
            Thread.sleep(6000)
            shot("8-darkroom")
            s.js(press("Modern look"))
            s.until("the way back", 90, "$here=='Start'")
        }
        assertTrue(app.prints.list().length() > 0)
    }

    @Test fun cameraOpensAndAPhotoIsDevelopedWithoutMoreTaps() {
        for (p in listOf("CAMERA", "POST_NOTIFICATIONS")) instrumentation.uiAutomation.executeShellCommand("pm grant app.safelight android.permission.$p").close()
        app.getSharedPreferences("choices", 0).edit().putString("mode", "fast").putString("scale", "1").commit()
        ActivityScenario.launch(MainActivity::class.java).use { s ->
            s.until("the start screen", 90, "$here=='Start'&&document.querySelector('.engine').textContent.includes('Works offline')")
            s.js(press("Camera"))
            s.until("the camera", 60, "$here=='Camera'&&!document.querySelector('.shoot').disabled")
            Thread.sleep(6000)
            shot("6-camera")
            s.onActivity { a ->
                val root = a.web.parent as android.view.ViewGroup
                assertTrue("the camera must lie behind the page", root.childCount > 1 && root.indexOfChild(a.web) == root.childCount - 1)
            }
            s.js("document.querySelector('.shoot').click()")
            s.until("the work", 90, "['Enhancing','Result'].includes($here)")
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
