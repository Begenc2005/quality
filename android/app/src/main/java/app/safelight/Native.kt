package app.safelight

import android.content.res.AssetManager
import android.graphics.Bitmap

/** The C++ side: the shared core and the ncnn engine. */
object Native {
    init { System.loadLibrary("safelight") }

    interface TileListener {
        fun onTile(index: Int, total: Int, columns: Int, rows: Int, x: Int, y: Int, w: Int, h: Int, file: String)
    }

    /** Name of the graphics processor, or null when only the main processor can be used. */
    external fun gpuName(): String?
    /** Largest safe tile for the graphics memory, or 0 without a usable graphics processor. */
    external fun gpuTile(): Int
    external fun plan(width: Int, height: Int, scale: Int, tile: Int, secondsPerMegapixel: Double, startup: Double, limit: Double, maxAiOutput: Long, maxOutput: Long): DoubleArray

    external fun create(): Long
    external fun destroy(handle: Long)
    external fun cancel(handle: Long)
    external fun usedGpu(handle: Long): Boolean
    external fun prepare(handle: Long, bitmap: Bitmap, hasAlpha: Boolean, aiW: Int, aiH: Int): Boolean
    external fun upscale(handle: Long, assets: AssetManager, model: String, tile: Int, allowGpu: Boolean, folder: String?, listener: TileListener?): Int
    external fun beginOutput(handle: Long, path: String, srcW: Int, srcH: Int, outW: Int, outH: Int, hasAlpha: Boolean, keepDetail: Boolean): Boolean
    external fun originalRows(handle: Long, y0: Int, y1: Int): IntArray
    external fun writeRows(handle: Long, y0: Int, y1: Int, original: Bitmap?, firstRow: Int, outW: Int): Boolean
    external fun endOutput(handle: Long): Boolean
}

/** An error with a code that the interface can explain to the user. */
class Trouble(val code: String, cause: Throwable? = null) : Exception(code, cause)
