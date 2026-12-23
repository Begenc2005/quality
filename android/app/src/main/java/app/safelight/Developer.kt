package app.safelight

import android.app.ActivityManager
import android.content.Context
import android.os.SystemClock
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** Runs the photos through the engine, one after another. It lives as long as the app's process, not as long as a window. */
class Developer(private val context: Context, private val prints: Prints) {
    class Job(val id: String, val source: Source, val mode: String, val scale: Int, val limit: Double) {
        @Volatile var cancelled = false
        @Volatile var handle = 0L
        fun json(): JSONObject = JSONObject().put("job", id).put("source", source.json()).put("mode", mode).put("scale", scale)
    }

    private val worker = Executors.newSingleThreadExecutor { Thread(it, "developer").apply { priority = Thread.NORM_PRIORITY - 1 } }
    private val jobs = ArrayList<Job>()
    private val speeds = context.getSharedPreferences("speed", Context.MODE_PRIVATE)
    /** Receives (event, data). Set by the window while there is one. */
    @Volatile var listener: ((String, JSONObject) -> Unit)? = null
    /** Receives a short text and a percentage for the notification; null when all work is done. */
    @Volatile var status: ((String?, Int) -> Unit)? = null

    val gpu: String? by lazy { Native.gpuName() }
    private val gpuTile by lazy { Native.gpuTile() }

    private val memory: Long by lazy {
        ActivityManager.MemoryInfo().also { (context.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).getMemoryInfo(it) }.totalMem
    }
    private val maxAiOutput get() = (memory / 96).coerceIn(16_000_000, 64_000_000)
    private val maxOutput get() = (memory / 80).coerceIn(24_000_000, 100_000_000)

    private fun model(mode: String) = when (mode) {
        "illustration" -> "realesrgan-x4plus-anime"
        "fast" -> "realesr-animevideov3-x4"
        else -> "realesrgan-x4plus"
    }
    private fun tile(mode: String) = when {
        gpuTile == 0 -> 64
        mode == "fast" -> min(180, gpuTile * 3 / 2)
        else -> gpuTile
    }

    fun active(): JSONArray = synchronized(jobs) { JSONArray(jobs.map { it.json() }) }
    val busy get() = synchronized(jobs) { jobs.isNotEmpty() }

    // ------------------------------------------------------------ time

    private fun key(mode: String, what: String) = "$mode.$what.${if (gpuTile == 0) "cpu" else "gpu"}"

    /** Times two tiles once per kind of picture; later jobs keep correcting the numbers. Runs on the worker thread. */
    private fun measure(mode: String) {
        if (speeds.contains(key(mode, "speed"))) return
        val size = 64
        val handle = Native.create()
        try {
            val b = android.graphics.Bitmap.createBitmap(size * 2, size, android.graphics.Bitmap.Config.ARGB_8888)
            b.setPixels(IntArray(size * 2 * size) { i -> 0xFF000000.toInt() or ((i * 2654435) and 0x7F7F7F) + 0x404040 }, 0, size * 2, 0, 0, size * 2, size)
            Native.prepare(handle, b, false, size * 2, size)
            b.recycle()
            val start = SystemClock.elapsedRealtime()
            val at = LongArray(2)
            val result = Native.upscale(handle, context.assets, model(mode), size, gpuTile > 0, null, object : Native.TileListener {
                override fun onTile(index: Int, total: Int, columns: Int, rows: Int, x: Int, y: Int, w: Int, h: Int, file: String) { if (index < 2) at[index] = SystemClock.elapsedRealtime() }
            })
            if (result != 0) throw Trouble(if (result == 2) "engine_missing" else "engine_failed")
            val each = max(1L, at[1] - at[0]) / 1000.0
            val padded = (size + 2 * MARGIN) * (size + 2 * MARGIN) / 1e6
            speeds.edit().putFloat(key(mode, "speed"), (each / padded).toFloat()).putFloat(key(mode, "startup"), max(0.1, (at[0] - start) / 1000.0 - each).toFloat()).apply()
            Log.i("Safelight", "measured $mode: ${each / padded} s per megapixel, startup ${(at[0] - start) / 1000.0 - each} s")
        } finally {
            Native.destroy(handle)
        }
    }
    private fun plan(source: Source, mode: String, scale: Int, limit: Double) = Native.plan(
        source.picture.width, source.picture.height, scale, tile(mode), speeds.getFloat(key(mode, "speed"), 60f).toDouble(),
        speeds.getFloat(key(mode, "startup"), 1f).toDouble(), limit, maxAiOutput, maxOutput)

    fun estimate(id: String, mode: String, scale: Int, limit: Double, answer: (Result<JSONObject>) -> Unit) = worker.execute {
        answer(runCatching {
            val source = prints.source(id)
            measure(mode)
            val p = plan(source, mode, scale, limit)
            JSONObject().put("aiWidth", p[0]).put("aiHeight", p[1]).put("outWidth", p[2]).put("outHeight", p[3]).put("aiReduced", p[4] > 0)
                .put("outputReduced", p[5] > 0).put("seconds", p[6]).put("fullSeconds", p[7]).put("onProcessor", gpuTile == 0)
        })
    }

    // ------------------------------------------------------------ work

    fun add(source: Source, mode: String, scale: Int, limit: Double): Job {
        val job = Job(prints.newId("j"), source, mode, scale, limit)
        synchronized(jobs) { jobs.add(job) }
        worker.execute { run(job) }
        return job
    }
    fun cancel(id: String) {
        val job = synchronized(jobs) { jobs.find { it.id == id } } ?: return
        job.cancelled = true
        synchronized(job) { if (job.handle != 0L) Native.cancel(job.handle) }
    }
    fun cancelAll() = synchronized(jobs) { jobs.map { it.id } }.forEach { cancel(it) }

    private fun emit(event: String, data: JSONObject) { listener?.invoke(event, data) }

    private fun run(job: Job) {
        // The job leaves the list before anyone hears about it, so the list is right when they look.
        fun done(event: String, data: JSONObject) {
            val left = synchronized(jobs) { jobs.remove(job); jobs.size }
            emit(event, data.put("job", job.id))
            if (left == 0) status?.invoke(null, 100)
        }
        try {
            if (job.cancelled) throw Trouble("cancelled")
            done("finished", JSONObject().put("item", develop(job)))
        } catch (e: Throwable) {
            val code = when {
                job.cancelled -> "cancelled"
                e is Trouble -> e.code
                e is OutOfMemoryError -> "out_of_memory"
                isDiskFull(e) -> "disk_full"
                else -> "engine_failed"
            }
            if (code != "cancelled") Log.e("Safelight", "job failed: $code", e)
            done("failed", JSONObject().put("code", code))
        }
    }

    private fun develop(job: Job): JSONObject {
        val started = SystemClock.elapsedRealtime()
        val picture = job.source.picture
        fun progress(phase: String, percent: Double, done: Int, total: Int, left: Double) {
            emit("progress", JSONObject().put("job", job.id).put("phase", phase).put("percent", percent).put("done", done).put("total", total).put("secondsLeft", left))
            status?.invoke(job.source.name, percent.roundToInt())
        }
        progress("preparing", 0.0, 0, 0, -1.0)
        measure(job.mode)
        val p = plan(job.source, job.mode, job.scale, job.limit)
        val aiW = p[0].toInt(); val aiH = p[1].toInt(); val outW = p[2].toInt(); val outH = p[3].toInt()
        val reduced = p[4] > 0; val expected = p[6]

        val handle = Native.create()
        synchronized(job) { job.handle = handle; if (job.cancelled) Native.cancel(handle) }
        val tiles = File(job.source.folder, "tiles").apply { deleteRecursively(); mkdirs() }
        val id = prints.newId("p")
        val folder = File(prints.line, id)
        try {
            picture.read(aiW, aiH).let { b ->
                if (!Native.prepare(handle, b, picture.hasAlpha, aiW, aiH)) throw Trouble("out_of_memory")
                b.recycle()
            }
            var first = 0L
            val engineStart = SystemClock.elapsedRealtime()
            val result = guarded {
                Native.upscale(handle, context.assets, model(job.mode), tile(job.mode), gpuTile > 0, tiles.path, object : Native.TileListener {
                    override fun onTile(index: Int, total: Int, columns: Int, rows: Int, x: Int, y: Int, w: Int, h: Int, file: String) {
                        val now = SystemClock.elapsedRealtime()
                        if (index == 0) first = now
                        val done = index + 1
                        val left = if (done > 1) (now - first) / 1000.0 / index * (total - done) else expected - (now - engineStart) / 1000.0
                        emit("tile", JSONObject().put("job", job.id).put("index", index).put("columns", columns).put("rows", rows)
                            .put("x", x.toDouble() / aiW).put("y", y.toDouble() / aiH).put("w", w.toDouble() / aiW).put("h", h.toDouble() / aiH).put("url", "/media/bench/${job.source.id}/tiles/${File(file).name}"))
                        progress("developing", 100.0 * done / total, done, total, max(0.0, left) + 1)
                        if (done == total && total > 1 && Native.usedGpu(handle) == (gpuTile > 0)) learn(job.mode, (now - first) / 1000.0, p[8] / 1e6 * (total - 1) / total)
                    }
                })
            }
            when (result) {
                1 -> throw Trouble("cancelled")
                2 -> throw Trouble("engine_missing")
                3 -> throw Trouble("out_of_memory")
            }
            progress("finishing", 100.0, 0, 0, 1.0)
            folder.mkdirs()
            val file = File(folder, "result.png")
            write(job, handle, file, outW, outH, reduced)
            if (job.cancelled) throw Trouble("cancelled")

            // Previews for the finishing table and the line.
            val ext = if (picture.hasAlpha) "png" else "jpg"
            val after = Picture.open(file)
            after.small(Prints.PREVIEW).let { it.writeTo(File(folder, "after.$ext"), picture.hasAlpha); it.recycle() }
            after.small(720).let { it.writeTo(File(folder, "thumb.$ext"), picture.hasAlpha); it.recycle() }
            job.source.preview.copyTo(File(folder, "before.$ext"), true)
            picture.file.copyTo(File(folder, "original"), true)
            val json = JSONObject().put("id", id).put("name", job.source.name).put("created", System.currentTimeMillis()).put("width", outW).put("height", outH)
                .put("sourceWidth", picture.width).put("sourceHeight", picture.height).put("mode", job.mode).put("scale", job.scale)
                .put("seconds", (SystemClock.elapsedRealtime() - started) / 1000.0).put("hasAlpha", picture.hasAlpha)
            File(folder, "print.json").writeText(json.toString())
            prints.tidy()
            return prints.describe(id)
        } catch (e: Throwable) {
            folder.deleteRecursively()
            throw e
        } finally {
            synchronized(job) { job.handle = 0 }
            Native.destroy(handle)
        }
    }

    private fun learn(mode: String, seconds: Double, megapixels: Double) {
        if (megapixels < 0.02) return
        val old = speeds.getFloat(key(mode, "speed"), 0f)
        val now = (seconds / megapixels).toFloat()
        speeds.edit().putFloat(key(mode, "speed"), if (old > 0) old * 0.4f + now * 0.6f else now).apply()
    }

    /** Joins the AI result with the original and writes the finished PNG in bands. */
    private fun write(job: Job, handle: Long, file: File, outW: Int, outH: Int, reduced: Boolean) {
        val picture = job.source.picture
        if (!Native.beginOutput(handle, file.path, picture.width, picture.height, outW, outH, picture.hasAlpha, reduced)) throw Trouble("disk_full")
        val needed = picture.hasAlpha || reduced
        val band = if (needed) max(64, min(768, (6_000_000L / outW).toInt())) else 128
        val regions = if (needed) picture.Regions() else null
        try {
            var y = 0
            while (y < outH) {
                if (job.cancelled) throw Trouble("cancelled")
                val end = min(outH, y + band)
                var original: android.graphics.Bitmap? = null
                var firstRow = 0
                if (regions != null) {
                    val r = Native.originalRows(handle, y, end)
                    firstRow = r[0]
                    original = regions.read(0, r[0], picture.width, r[1] - r[0])
                }
                val good = Native.writeRows(handle, y, end, original, firstRow, outW)
                original?.recycle()
                if (!good) throw Trouble("disk_full")
                y = end
            }
        } finally {
            regions?.close()
        }
        if (!Native.endOutput(handle)) throw Trouble("disk_full")
    }

    companion object { const val MARGIN = 16 }
}
