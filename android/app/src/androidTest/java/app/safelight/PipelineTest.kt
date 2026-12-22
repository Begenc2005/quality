package app.safelight

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.math.abs

/** Runs real pictures through the real engine on the device, without the window. */
@RunWith(AndroidJUnit4::class)
class PipelineTest {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as SafelightApp
    private val events = LinkedBlockingQueue<Pair<String, JSONObject>>()

    private fun asset(name: String, title: String = name) = app.prints.take(title) { file ->
        InstrumentationRegistry.getInstrumentation().context.assets.open(name).use { i -> file.outputStream().use { i.copyTo(it) } }
    }
    private fun wait(job: String, seconds: Long = 420): Pair<String, JSONObject> {
        val end = System.currentTimeMillis() + seconds * 1000
        while (System.currentTimeMillis() < end) {
            val e = events.poll(2, TimeUnit.SECONDS) ?: continue
            if (e.second.optString("job") == job && (e.first == "finished" || e.first == "failed")) return e
        }
        fail("no answer from the engine in $seconds s")
        throw IllegalStateException()
    }
    private fun enhance(source: Source, mode: String, scale: Int, limit: Double = 0.0): Pair<JSONObject, Bitmap> {
        app.developer.listener = { event, data -> events.add(event to data) }
        val (event, data) = wait(app.developer.add(source, mode, scale, limit).id)
        assertEquals(data.toString(), "finished", event)
        val item = data.getJSONObject("item")
        return item to BitmapFactory.decodeFile(File(app.prints.folder(item.getString("id")), "result.png").path)
    }
    private fun near(what: String, expected: Int, actual: Int, tolerance: Int = 28) {
        val d = maxOf(abs(Color.red(expected) - Color.red(actual)), abs(Color.green(expected) - Color.green(actual)), abs(Color.blue(expected) - Color.blue(actual)))
        assertTrue("$what: expected ${Integer.toHexString(expected)}, got ${Integer.toHexString(actual)}", d <= tolerance)
    }

    @Test fun everyModelKeepsTheColours() {
        Log.i("Safelight", "gpu: ${app.developer.gpu}")
        val source = asset("cat.png", "Kedi фото ağaç.png")
        val before = source.picture.read(96, 80)
        for ((mode, scale) in listOf("fast" to 4, "illustration" to 2, "photo" to 1)) {
            val (item, after) = enhance(source, mode, scale)
            assertEquals(96 * scale, after.width)
            assertEquals(80 * scale, after.height)
            assertEquals("Kedi фото ağaç.png", item.getString("name"))
            var error = 0L
            for (y in 2 until 78 step 4) for (x in 2 until 94 step 4) {
                val p = before.getPixel(x, y); val q = after.getPixel(x * scale + scale / 2, y * scale + scale / 2)
                error += abs(Color.red(p) - Color.red(q)) + abs(Color.green(p) - Color.green(q)) + abs(Color.blue(p) - Color.blue(q))
            }
            val mean = error / (19.0 * 23 * 3)
            Log.i("Safelight", "$mode ${scale}x: mean difference $mean")
            assertTrue("$mode changes colours: $mean", mean < 16)
        }
    }

    @Test fun sidewaysPhotoComesOutUpright() {
        val names = mutableListOf("sideways.jpg")
        if (android.os.Build.VERSION.SDK_INT >= 29) names += listOf("upright.heic", "sideways.heic")
        for (name in names) {
            val source = try { asset(name) } catch (e: Trouble) {
                if (name.endsWith("heic")) { Log.w("Safelight", "this device cannot read HEIC: ${e.code}"); continue } else throw e
            }
            if (name != "sideways.heic") assertTrue("$name is upright", source.picture.height > source.picture.width)
            if (name == "sideways.heic") continue   // stored sideways without a rotation mark: nothing to correct
            // A small time limit also exercises the path that reads bands of the rotated original.
            val (_, after) = enhance(source, "fast", 1, if (name.endsWith("jpg")) 0.0 else 0.01)
            assertEquals(source.picture.width, after.width)
            assertEquals(source.picture.height, after.height)
            val w = after.width; val h = after.height
            near("$name top left", Color.rgb(230, 30, 30), after.getPixel(w / 4, h / 6))
            near("$name bottom right", Color.rgb(250, 220, 40), after.getPixel(w * 3 / 4, h * 5 / 6))
            near("$name top right", Color.rgb(40, 90, 200), after.getPixel(w * 3 / 4, h / 6))
        }
    }

    @Test fun rotatedBandsMatchTheWholePicture() {
        val p = asset("sideways.jpg").picture
        val whole = p.read(p.width, p.height)
        p.Regions().use { r ->
            val part = r.read(10, 20, 40, 50)
            for (y in 0 until 50 step 7) for (x in 0 until 40 step 7) near("at $x,$y", whole.getPixel(10 + x, 20 + y), part.getPixel(x, y), 12)
        }
    }

    @Test fun transparencyIsKept() {
        val (item, after) = enhance(asset("disc.png"), "fast", 2)
        assertTrue(item.getBoolean("hasAlpha"))
        assertEquals(0, Color.alpha(after.getPixel(3, 3)))
        assertEquals(255, Color.alpha(after.getPixel(80, 64)))
        near("disc", Color.rgb(210, 40, 30), after.getPixel(80, 64))
        // No green or dark outline along the edge of the disc.
        for (x in 24 until 80) { val c = after.getPixel(x, 64); if (Color.alpha(c) > 128) near("edge at $x", Color.rgb(210, 40, 30), c, 60) }
    }

    @Test fun cancelStopsTheWork() {
        app.developer.listener = { event, data -> events.add(event to data) }
        val job = app.developer.add(asset("cat.png"), "photo", 4, 0.0)
        Thread.sleep(300)
        val start = System.currentTimeMillis()
        app.developer.cancel(job.id)
        val (event, data) = wait(job.id, 60)
        assertEquals("failed", event)
        assertEquals("cancelled", data.getString("code"))
        Log.i("Safelight", "cancel took ${System.currentTimeMillis() - start} ms")
        assertEquals(0, app.developer.active().length())
    }

    @Test fun damagedAndForeignFilesAreExplained() {
        for ((file, code) in listOf("cut.jpg" to "damaged_file", "text.jpg" to "unsupported_file")) try {
            asset(file)
            fail("$file was accepted")
        } catch (e: Trouble) { assertEquals(code, e.code) }
    }

    @Test fun veryLargePhotoNeverShrinks() {
        // 40 megapixels with fine texture: a file of tens of megabytes, as big phone cameras write them.
        val w = 7200; val h = 5600
        val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val row = IntArray(w)
        var seed = 1
        for (y in 0 until h) {
            for (x in 0 until w) { seed = seed * 1103515245 + 12345; val n = (seed ushr 20) and 63; row[x] = Color.rgb(x * 190 / w + n, y * 190 / h + n, 90 + n) }
            b.setPixels(row, 0, w, 0, y, w, 1)
        }
        val source = app.prints.take("Büyük fotoğraf.jpg") { f -> f.outputStream().buffered().use { b.compress(Bitmap.CompressFormat.JPEG, 97, it) } }
        b.recycle()
        Log.i("Safelight", "large file: ${source.picture.file.length() / 1_000_000} MB")
        app.developer.listener = { event, data -> events.add(event to data) }
        val job = app.developer.add(source, "fast", 1, 20.0)
        val (event, data) = wait(job.id, 900)
        assertEquals(data.toString(), "finished", event)
        val item = data.getJSONObject("item")
        assertEquals(w, item.getInt("width"))
        assertEquals(h, item.getInt("height"))
        val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(File(app.prints.folder(item.getString("id")), "result.png").path, o)
        assertEquals(w, o.outWidth)
        assertEquals(h, o.outHeight)
        app.prints.remove(item.getString("id"))
    }

    @Test fun deletedPrintComesBack() {
        val (item, _) = enhance(asset("cat.png"), "fast", 1)
        val id = item.getString("id")
        app.prints.remove(id)
        try { app.prints.folder(id); fail("still there") } catch (e: Trouble) { assertEquals("gone", e.code) }
        assertEquals(id, app.prints.restore(id).getString("id"))
    }

    @Test fun savesEveryFormatToTheGallery() {
        val (item, _) = enhance(asset("cat.png", "Şelale № 7.png"), "fast", 2)
        for (format in listOf("png", "jpg", "webp")) assertTrue(Exporter(app, app.prints).save(item.getString("id"), format, 90).isNotEmpty())
        app.contentResolver.query(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, arrayOf("_display_name", "_size"), "_display_name LIKE 'Şelale%'", null, null)!!.use {
            assertTrue("saved files: ${it.count}", it.count >= 3)
            while (it.moveToNext()) { Log.i("Safelight", "saved ${it.getString(0)} ${it.getLong(1)}"); assertTrue(it.getLong(1) > 500) }
        }
    }
}
