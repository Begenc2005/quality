package app.safelight

import android.graphics.Outline
import android.util.Size
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.camera.core.AspectRatio
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.Observer
import org.json.JSONObject
import java.io.File

/**
 * The native camera. Its preview lies behind the page, which leaves a real hole for it
 * between the iris blades. Photos are taken with the camera's full still resolution.
 */
class CameraBox(private val activity: ComponentActivity, private val behind: FrameLayout) {
    private var view: PreviewView? = null
    private var capture: ImageCapture? = null
    private var provider: ProcessCameraProvider? = null
    private var frame = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)

    /** Answers when the live picture is really there. A camera that does not start gets a second chance. */
    fun open(front: Boolean, done: (Result<JSONObject>) -> Unit) = start(front, 2, done)

    private fun start(front: Boolean, chances: Int, done: (Result<JSONObject>) -> Unit) {
        val future = ProcessCameraProvider.getInstance(activity)
        future.addListener({
            val opened = runCatching {
                val p = try { future.get() } catch (e: Exception) { throw Trouble("camera_failed", e) }
                provider = p
                val back = p.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA)
                val self = p.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA)
                if (!back && !self) throw Trouble("no_camera")
                val lens = if ((front && self) || !back) CameraSelector.DEFAULT_FRONT_CAMERA else CameraSelector.DEFAULT_BACK_CAMERA
                val still = ImageCapture.Builder()
                    .setCaptureMode(ImageCapture.CAPTURE_MODE_MAXIMIZE_QUALITY).setJpegQuality(98)
                    .setResolutionSelector(ResolutionSelector.Builder().setAllowedResolutionMode(ResolutionSelector.PREFER_HIGHER_RESOLUTION_OVER_CAPTURE_RATE)
                        .setAspectRatioStrategy(AspectRatioStrategy(AspectRatio.RATIO_4_3, AspectRatioStrategy.FALLBACK_RULE_AUTO))
                        .setResolutionStrategy(ResolutionStrategy.HIGHEST_AVAILABLE_STRATEGY).build()).build()
                val preview = Preview.Builder().setResolutionSelector(ResolutionSelector.Builder()
                    .setAspectRatioStrategy(AspectRatioStrategy(AspectRatio.RATIO_4_3, AspectRatioStrategy.FALLBACK_RULE_AUTO))
                    .setResolutionStrategy(ResolutionStrategy(Size(1440, 1080), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER)).build()).build()
                val v = view ?: PreviewView(activity).also {
                    it.implementationMode = PreviewView.ImplementationMode.COMPATIBLE
                    it.scaleType = PreviewView.ScaleType.FILL_CENTER
                    behind.addView(it, 0, frame)        // under the page, which shows it through its hole
                    round(it)
                    view = it
                }
                p.unbindAll()
                preview.surfaceProvider = v.surfaceProvider
                val camera = try { p.bindToLifecycle(activity, lens, preview, still) } catch (e: Exception) { throw Trouble("camera_failed", e) }
                capture = still
                val info = still.resolutionInfo ?: throw Trouble("camera_failed")
                val sideways = info.rotationDegrees % 180 != 0
                val r = info.resolution
                JSONObject().put("width", if (sideways) r.height else r.width).put("height", if (sideways) r.width else r.height)
                    .put("hasFlash", camera.cameraInfo.hasFlashUnit()).put("canSwitch", back && self).put("mirrored", lens == CameraSelector.DEFAULT_FRONT_CAMERA)
            }
            val v = view
            if (opened.isFailure || v == null) { done(opened); return@addListener }
            var answered = false
            val states = v.previewStreamState
            val watch = object : Observer<PreviewView.StreamState> {
                override fun onChanged(value: PreviewView.StreamState) {
                    if (answered || value != PreviewView.StreamState.STREAMING) return
                    answered = true
                    states.removeObserver(this)
                    done(opened)
                }
            }
            states.observe(activity, watch)
            behind.postDelayed({
                if (!answered) {
                    answered = true
                    states.removeObserver(watch)
                    provider?.unbindAll()
                    if (chances > 1) start(front, chances - 1, done) else done(Result.failure(Trouble("camera_failed")))
                }
            }, 12_000)
        }, ContextCompat.getMainExecutor(activity))
    }

    /** Puts the preview exactly behind the opening of the lens. Values are in physical pixels. */
    fun place(x: Int, y: Int, w: Int, h: Int, radius: Float) {
        frame = FrameLayout.LayoutParams(w, h).apply { leftMargin = x; topMargin = y }
        corner = radius
        view?.let { it.layoutParams = frame; round(it) }
    }
    private var corner = 0f
    private fun round(v: View) {
        v.clipToOutline = corner > 0
        v.outlineProvider = object : ViewOutlineProvider() {
            override fun getOutline(view: View, outline: Outline) = outline.setRoundRect(0, 0, view.width, view.height, corner)
        }
    }

    fun take(file: File, flash: Boolean, done: (Trouble?) -> Unit) {
        val c = capture ?: return done(Trouble("camera_failed"))
        c.flashMode = if (flash) ImageCapture.FLASH_MODE_ON else ImageCapture.FLASH_MODE_OFF
        activity.display?.let { c.targetRotation = it.rotation }
        // Some cameras never answer when something goes wrong. Do not leave the user waiting.
        var answered = false
        val once = { t: Trouble? -> if (!answered) { answered = true; done(t) } }
        behind.postDelayed({ once(Trouble("camera_failed")) }, 25_000)
        c.takePicture(ImageCapture.OutputFileOptions.Builder(file).build(), ContextCompat.getMainExecutor(activity), object : ImageCapture.OnImageSavedCallback {
            override fun onImageSaved(results: ImageCapture.OutputFileResults) = once(null)
            override fun onError(e: ImageCaptureException) = once(Trouble(if (isDiskFull(e)) "disk_full" else "camera_failed", e))
        })
    }

    fun close() {
        provider?.unbindAll()
        capture = null
        view?.let { behind.removeView(it) }
        view = null
    }
}
