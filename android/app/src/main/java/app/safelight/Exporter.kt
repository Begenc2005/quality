package app.safelight

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaScannerConnection
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.FileProvider
import java.io.File
import java.io.IOException
import java.io.OutputStream

/** Saves finished prints to the gallery and hands them to other apps. */
class Exporter(private val context: Context, private val prints: Prints) {
    private class Kind(val extension: String, val mime: String)
    private fun kind(format: String) = when (format) {
        "jpg" -> Kind("jpg", "image/jpeg")
        "webp" -> Kind("webp", "image/webp")
        else -> Kind("png", "image/png")
    }
    private fun title(id: String) = prints.describe(id).getString("name").substringBeforeLast('.').replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]"), "_").take(80).ifBlank { "Photo" } + " (Safelight)"

    private fun write(id: String, format: String, quality: Int, out: OutputStream) {
        val result = File(prints.folder(id), "result.png")
        if (format == "png") { result.inputStream().use { it.copyTo(out, 1 shl 18) }; return }
        val picture = Picture.open(result)
        if (format == "webp" && maxOf(picture.width, picture.height) > 16383) throw Trouble("too_large_webp")
        var b = guarded { BitmapFactory.decodeFile(result.path) } ?: throw Trouble("gone")
        if (format == "jpg") b = guarded { b.onWhite() }
        @Suppress("DEPRECATION")
        val how = if (format == "jpg") Bitmap.CompressFormat.JPEG else if (Build.VERSION.SDK_INT >= 30) Bitmap.CompressFormat.WEBP_LOSSY else Bitmap.CompressFormat.WEBP
        val good = b.compress(how, quality, out)
        b.recycle()
        if (!good) throw IOException("compress")
    }

    /** Returns the folder that the user will find the picture in. The original is never touched. */
    fun save(id: String, format: String, quality: Int): String {
        val kind = kind(format)
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                val resolver = context.contentResolver
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.DISPLAY_NAME, "${title(id)}.${kind.extension}")
                    put(MediaStore.Images.Media.MIME_TYPE, kind.mime)
                    put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/Safelight")
                    put(MediaStore.Images.Media.IS_PENDING, 1)
                }
                val uri = resolver.insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values) ?: throw Trouble("cannot_write")
                try {
                    (resolver.openOutputStream(uri) ?: throw Trouble("cannot_write")).use { write(id, format, quality, it) }
                    resolver.update(uri, ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }, null, null)
                } catch (e: Throwable) {
                    resolver.delete(uri, null, null)
                    throw e
                }
            } else {
                @Suppress("DEPRECATION")
                val folder = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "Safelight").apply { mkdirs() }
                var file = File(folder, "${title(id)}.${kind.extension}")
                var n = 2
                while (file.exists()) file = File(folder, "${title(id)} ${n++}.${kind.extension}")
                try { file.outputStream().use { write(id, format, quality, it) } } catch (e: Throwable) { file.delete(); throw e }
                MediaScannerConnection.scanFile(context, arrayOf(file.path), arrayOf(kind.mime), null)
            }
        } catch (e: IOException) {
            throw Trouble(if (isDiskFull(e)) "disk_full" else "cannot_write", e)
        }
        return "your gallery, album Safelight"
    }

    fun share(id: String, format: String, quality: Int): Intent {
        val kind = kind(format)
        val folder = File(context.cacheDir, "shared").apply { deleteRecursively(); mkdirs() }
        val file = File(folder, "${title(id)}.${kind.extension}")
        try { file.outputStream().use { write(id, format, quality, it) } } catch (e: IOException) { throw Trouble(if (isDiskFull(e)) "disk_full" else "cannot_write", e) }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.files", file)
        val send = Intent(Intent.ACTION_SEND).setType(kind.mime).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        send.clipData = android.content.ClipData.newRawUri(null, uri)
        return Intent.createChooser(send, null)
    }
}
