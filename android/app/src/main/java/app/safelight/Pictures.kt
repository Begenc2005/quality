package app.safelight

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapRegionDecoder
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorSpace
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.graphics.Rect
import android.os.Build
import android.system.ErrnoException
import android.system.OsConstants
import androidx.exifinterface.media.ExifInterface
import java.io.File
import java.io.IOException
import kotlin.math.max
import kotlin.math.min

/** An image file with its upright size. All coordinates used outside this class are upright. */
class Picture(val file: File, val rawWidth: Int, val rawHeight: Int, val mime: String, private val turn: Int, private val flip: Boolean) {
    val width = if (turn % 180 == 0) rawWidth else rawHeight
    val height = if (turn % 180 == 0) rawHeight else rawWidth
    val hasAlpha: Boolean by lazy { mime != "image/jpeg" && mime != "image/bmp" && mime != "image/x-ms-bmp" && looksTransparent() }

    private fun options(sample: Int = 1) = BitmapFactory.Options().apply {
        inSampleSize = sample
        inPreferredConfig = Bitmap.Config.ARGB_8888
        inPreferredColorSpace = ColorSpace.get(ColorSpace.Named.SRGB)
    }

    /** The whole picture, upright, at least as large as asked for, using little memory for large files. */
    fun read(atLeastWidth: Int, atLeastHeight: Int): Bitmap {
        var sample = 1
        while (width / (sample * 2) >= atLeastWidth && height / (sample * 2) >= atLeastHeight) sample *= 2
        val raw = guarded { BitmapFactory.decodeFile(file.path, options(sample)) } ?: throw Trouble("damaged_file")
        return upright(raw)
    }

    /** The whole picture, not larger than `limit` on its longer side. */
    fun small(limit: Int): Bitmap {
        val f = min(1.0, limit.toDouble() / max(width, height))
        val w = max(1, Math.round(width * f).toInt())
        val h = max(1, Math.round(height * f).toInt())
        val big = read(w, h)
        if (big.width == w && big.height == h) return big
        // Halve first: a single bilinear step over more than a factor of two would leave out pixels.
        val scaled = Bitmap.createScaledBitmap(big, w, h, true)
        if (scaled !== big) big.recycle()
        return scaled
    }

    private fun upright(raw: Bitmap): Bitmap {
        if (turn == 0 && !flip) return raw
        val m = Matrix()
        if (flip) m.postScale(-1f, 1f)
        m.postRotate(turn.toFloat())
        val out = Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, m, false)
        if (out !== raw) raw.recycle()
        return out
    }

    /** Part of the picture. Large files are never opened as a whole for this, except formats that need it. */
    inner class Regions : AutoCloseable {
        private val decoder: BitmapRegionDecoder? = try {
            if (Build.VERSION.SDK_INT >= 31) BitmapRegionDecoder.newInstance(file.path)
            else @Suppress("DEPRECATION") BitmapRegionDecoder.newInstance(file.path, false)
        } catch (_: IOException) { null }
        private var whole: Bitmap? = null

        fun read(x: Int, y: Int, w: Int, h: Int, sample: Int = 1): Bitmap {
            val r = rawRect(x, y, w, h)
            val d = decoder ?: return cutWhole(x, y, w, h)
            val part = guarded { d.decodeRegion(r, options(sample)) } ?: throw Trouble("damaged_file")
            val out = upright(part)
            if (out.config == Bitmap.Config.ARGB_8888) return out
            return out.copy(Bitmap.Config.ARGB_8888, false).also { out.recycle() }
        }
        private fun cutWhole(x: Int, y: Int, w: Int, h: Int): Bitmap {
            val all = whole ?: this@Picture.read(width, height).also { whole = it }
            return Bitmap.createBitmap(all, x, y, w, h).let { if (it === all) it.copy(Bitmap.Config.ARGB_8888, false) else it }
        }
        override fun close() { decoder?.recycle(); whole?.recycle() }
    }

    /** Turns an upright rectangle into the matching rectangle of the stored, unrotated image. */
    fun rawRect(x: Int, y: Int, w: Int, h: Int): Rect {
        val r = when (turn) {
            90 -> Rect(y, rawHeight - x - w, y + h, rawHeight - x)
            180 -> Rect(rawWidth - x - w, rawHeight - y - h, rawWidth - x, rawHeight - y)
            270 -> Rect(rawWidth - y - h, x, rawWidth - y, x + w)
            else -> Rect(x, y, x + w, y + h)
        }
        return if (flip) Rect(rawWidth - r.right, r.top, rawWidth - r.left, r.bottom) else r
    }

    private fun looksTransparent(): Boolean {
        val b = try { small(512) } catch (_: Trouble) { return false }
        if (!b.hasAlpha()) { b.recycle(); return false }
        val row = IntArray(b.width)
        var found = false
        for (y in 0 until b.height) {
            b.getPixels(row, 0, b.width, 0, y, b.width, 1)
            if (row.any { it ushr 24 < 250 }) { found = true; break }
        }
        b.recycle()
        return found
    }

    companion object {
        fun open(file: File): Picture {
            val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(file.path, o)
            if (o.outWidth <= 0 || o.outHeight <= 0) throw Trouble(if (looksLikeImage(file)) "damaged_file" else "unsupported_file")
            // The decoder ignores the orientation that phones store beside the pixels, so it is applied here.
            val orientation = try {
                ExifInterface(file.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
            } catch (_: IOException) { ExifInterface.ORIENTATION_NORMAL }
            val (turn, flip) = when (orientation) {
                ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> 0 to true
                ExifInterface.ORIENTATION_ROTATE_180 -> 180 to false
                ExifInterface.ORIENTATION_FLIP_VERTICAL -> 180 to true
                ExifInterface.ORIENTATION_TRANSPOSE -> 270 to true
                ExifInterface.ORIENTATION_ROTATE_90 -> 90 to false
                ExifInterface.ORIENTATION_TRANSVERSE -> 90 to true
                ExifInterface.ORIENTATION_ROTATE_270 -> 270 to false
                else -> 0 to false
            }
            return Picture(file, o.outWidth, o.outHeight, o.outMimeType ?: "", turn, flip)
        }

        /** Reads the file once to the end. A cut-off download or a broken card gives an error here, not a grey area later. */
        fun check(file: File) {
            if (Build.VERSION.SDK_INT < 28) return
            try {
                ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, _, _ ->
                    decoder.setTargetSampleSize(8)
                    decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                    decoder.setOnPartialImageListener { false }
                }.recycle()
            } catch (e: IOException) {
                throw Trouble("damaged_file", e)
            }
        }

        private fun looksLikeImage(file: File): Boolean {
            val b = ByteArray(16)
            val n = file.inputStream().use { it.read(b) }
            if (n < 12) return false
            val s = String(b, Charsets.ISO_8859_1)
            return s.startsWith("\u00FF\u00D8") || s.startsWith("\u0089PNG") || s.startsWith("BM") || (s.startsWith("RIFF") && s.substring(8, 12) == "WEBP")
        }
    }
}

/** Runs work that needs a lot of memory and reports a clear error when there is not enough. */
inline fun <T> guarded(block: () -> T): T = try {
    block()
} catch (e: OutOfMemoryError) {
    throw Trouble("out_of_memory", e)
}

fun isDiskFull(e: Throwable): Boolean = generateSequence(e) { it.cause }.any { (it is ErrnoException && it.errno == OsConstants.ENOSPC) || it.message?.contains("ENOSPC") == true }

fun Bitmap.writeTo(file: File, keepAlpha: Boolean, quality: Int = 92) {
    try {
        file.outputStream().buffered().use { compress(if (keepAlpha) Bitmap.CompressFormat.PNG else Bitmap.CompressFormat.JPEG, quality, it) }
    } catch (e: IOException) {
        throw Trouble(if (isDiskFull(e)) "disk_full" else "engine_failed", e)
    }
}

/** JPG has no transparency: put white paper behind the picture. */
fun Bitmap.onWhite(): Bitmap {
    if (!hasAlpha()) return this
    val out = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    Canvas(out).apply { drawColor(Color.WHITE); drawBitmap(this@onWhite, 0f, 0f, null) }
    recycle()
    return out
}
