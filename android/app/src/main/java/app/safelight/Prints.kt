package app.safelight

import android.content.Context
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.util.concurrent.atomic.AtomicInteger

/** A photo that waits on the bench. Its bytes were copied into the app's own folder. */
class Source(val id: String, val name: String, val folder: File, val picture: Picture) {
    val preview get() = File(folder, if (picture.hasAlpha) "preview.png" else "preview.jpg")
    fun json(): JSONObject = JSONObject().put("id", id).put("name", name).put("width", picture.width).put("height", picture.height)
        .put("hasAlpha", picture.hasAlpha).put("preview", Prints.url(preview))
}

/** Files of the app: photos on the bench (cache) and finished prints on the drying line. */
class Prints(private val context: Context) {
    val bench = File(context.cacheDir, "bench")
    val line = File(context.filesDir, "prints")
    private val trash = File(context.filesDir, "trash")
    private val sources = HashMap<String, Source>()
    private val counter = AtomicInteger()

    init {
        bench.deleteRecursively()
        trash.deleteRecursively()
        bench.mkdirs()
        line.mkdirs()
        trash.mkdirs()
        // A folder without its description was interrupted while it was written.
        line.listFiles()?.filter { !File(it, "print.json").exists() }?.forEach { it.deleteRecursively() }
    }

    fun newId(prefix: String) = "$prefix${System.currentTimeMillis().toString(36)}${counter.incrementAndGet()}"

    /** Copies a photo in, checks it and makes a preview. `fill` writes the bytes. */
    fun take(name: String, fill: (File) -> Unit): Source {
        val id = newId("s")
        val folder = File(bench, id).apply { mkdirs() }
        try {
            val original = File(folder, "original")
            try { fill(original) } catch (e: java.io.IOException) { throw Trouble(if (isDiskFull(e)) "disk_full" else "damaged_file", e) }
            val picture = Picture.open(original)
            Picture.check(original)
            val source = Source(id, name, folder, picture)
            val small = picture.small(PREVIEW)
            small.writeTo(source.preview, picture.hasAlpha)
            small.recycle()
            synchronized(sources) { sources[id] = source }
            return source
        } catch (e: Throwable) {
            folder.deleteRecursively()
            throw e
        }
    }
    fun source(id: String): Source = synchronized(sources) { sources[id] } ?: throw Trouble("gone")
    fun discard(id: String) { synchronized(sources) { sources.remove(id) }?.folder?.deleteRecursively() }

    fun folder(id: String): File {
        val f = File(line, id)
        if (f.parentFile != line || !File(f, "print.json").exists()) throw Trouble("gone")
        return f
    }
    fun describe(id: String): JSONObject = read(folder(id)) ?: throw Trouble("gone")
    private fun read(folder: File): JSONObject? = try {
        val j = JSONObject(File(folder, "print.json").readText())
        val ext = if (j.getBoolean("hasAlpha")) "png" else "jpg"
        j.put("before", url(File(folder, "before.$ext"))).put("after", url(File(folder, "after.$ext"))).put("thumb", url(File(folder, "thumb.$ext")))
    } catch (_: JSONException) { null } catch (_: java.io.IOException) { null }

    fun list(): JSONArray {
        val all = line.listFiles().orEmpty().mapNotNull { read(it) }.sortedByDescending { it.getLong("created") }
        return JSONArray(all)
    }
    fun remove(id: String) { folder(id).renameTo(File(trash, id)) }
    fun restore(id: String): JSONObject {
        val f = File(trash, id)
        if (f.parentFile != trash || !f.renameTo(File(line, id))) throw Trouble("gone")
        return describe(id)
    }
    /** The line has room for a limited number of prints; the oldest ones make place for new ones. */
    fun tidy() {
        val all = line.listFiles().orEmpty().filter { File(it, "print.json").exists() }.sortedByDescending { File(it, "print.json").lastModified() }
        all.drop(LINE_LENGTH).forEach { it.deleteRecursively() }
    }

    companion object {
        const val PREVIEW = 2048
        const val LINE_LENGTH = 60
        /** Files inside the app's folders have an address that only the app's own page can open. */
        fun url(file: File) = "/media/${file.parentFile!!.parentFile!!.name}/${file.parentFile!!.name}/${file.name}"
    }
}
