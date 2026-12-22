// Connects the Kotlin app with the shared core and the ncnn engine.
#include <android/asset_manager_jni.h>
#include <android/bitmap.h>
#include <android/log.h>
#include <cpu.h>
#include <jni.h>
#include <net.h>

#include <algorithm>
#include <atomic>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

#include "pixels.h"
#include "plan.h"
#include "png_writer.h"
#include "upscaler.h"

namespace {

// One photo on its way through the engine.
struct Work {
    std::atomic<bool> cancel{false};
    std::vector<uint8_t> input, result;
    int aiW = 0, aiH = 0;
    bool usedGpu = false;
    int tileUsed = 0;
    std::unique_ptr<sl::Composer> composer;
    std::unique_ptr<sl::PngWriter> png;
    std::vector<uint8_t> band;
};

Work* work(jlong handle) { return reinterpret_cast<Work*>(handle); }

struct Pixels {
    JNIEnv* env;
    jobject bitmap;
    AndroidBitmapInfo info{};
    uint8_t* data = nullptr;
    Pixels(JNIEnv* e, jobject b) : env(e), bitmap(b) {
        void* p = nullptr;
        if (AndroidBitmap_getInfo(env, bitmap, &info) == 0 && info.format == ANDROID_BITMAP_FORMAT_RGBA_8888 &&
            AndroidBitmap_lockPixels(env, bitmap, &p) == 0)
            data = static_cast<uint8_t*>(p);
    }
    ~Pixels() { if (data) AndroidBitmap_unlockPixels(env, bitmap); }
};

std::string text(JNIEnv* env, jstring s) {
    const char* c = env->GetStringUTFChars(s, nullptr);
    std::string out = c ? c : "";
    env->ReleaseStringUTFChars(s, c);
    return out;
}

}  // namespace

#define NATIVE(type, name) extern "C" JNIEXPORT type JNICALL Java_app_safelight_Native_##name

NATIVE(jstring, gpuName)(JNIEnv* env, jobject) {
    const sl::GpuInfo info = sl::queryGpu();
    return info.available && !info.software ? env->NewStringUTF(info.name.c_str()) : nullptr;
}

NATIVE(jint, gpuTile)(JNIEnv*, jobject) {
    const sl::GpuInfo info = sl::queryGpu();
    if (!info.available || info.software) return 0;
    // Phones share their memory with everything else, and a long tile makes the screen stutter.
    return std::min(sl::tileForMemory(info.freeMegabytes / 2), 128);
}

NATIVE(jdoubleArray, plan)(JNIEnv* env, jobject, jint width, jint height, jint scale, jint tile, jdouble secondsPerMegapixel,
                           jdouble startup, jdouble limit, jlong maxAiOutput, jlong maxOutput) {
    sl::PlanRequest r;
    r.width = width; r.height = height; r.scale = scale; r.tile = tile;
    r.secondsPerMegapixel = secondsPerMegapixel; r.startupSeconds = startup; r.timeLimitSeconds = limit;
    r.maxAiOutputPixels = maxAiOutput; r.maxOutputPixels = maxOutput;
    const sl::Plan p = sl::makePlan(r);
    const jdouble v[] = {double(p.aiWidth), double(p.aiHeight), double(p.outWidth), double(p.outHeight),
                         double(p.aiReduced), double(p.outputReduced), p.seconds, p.fullSeconds,
                         double(sl::paddedPixels(p.aiWidth, p.aiHeight, tile, r.margin))};
    jdoubleArray out = env->NewDoubleArray(9);
    env->SetDoubleArrayRegion(out, 0, 9, v);
    return out;
}

NATIVE(jlong, create)(JNIEnv*, jobject) { return reinterpret_cast<jlong>(new Work); }
NATIVE(void, destroy)(JNIEnv*, jobject, jlong handle) { delete work(handle); }
NATIVE(void, cancel)(JNIEnv*, jobject, jlong handle) { work(handle)->cancel = true; }
NATIVE(jboolean, usedGpu)(JNIEnv*, jobject, jlong handle) { return work(handle)->usedGpu; }

// Makes the picture for the AI from an upright bitmap of about the right size.
NATIVE(jboolean, prepare)(JNIEnv* env, jobject, jlong handle, jobject bitmap, jboolean hasAlpha, jint aiW, jint aiH) {
    Pixels p(env, bitmap);
    if (!p.data) return false;
    Work* w = work(handle);
    w->aiW = aiW;
    w->aiH = aiH;
    const int width = static_cast<int>(p.info.width), height = static_cast<int>(p.info.height);
    if (hasAlpha) {
        // Android stores colours multiplied by their opacity; the core expects the plain colours.
        std::vector<uint8_t> plain(static_cast<size_t>(width) * height * 4);
        for (int y = 0; y < height; ++y) {
            const uint8_t* from = p.data + static_cast<size_t>(y) * p.info.stride;
            uint8_t* to = plain.data() + static_cast<size_t>(y) * width * 4;
            for (int x = 0; x < width; ++x, from += 4, to += 4) {
                const int a = from[3];
                for (int c = 0; c < 3; ++c) to[c] = a ? static_cast<uint8_t>(std::min(255, (from[c] * 255 + a / 2) / a)) : 0;
                to[3] = from[3];
            }
        }
        w->input = sl::makeAiInput(plain.data(), static_cast<size_t>(width) * 4, width, height, true, aiW, aiH);
        return true;
    }
    w->input = sl::makeAiInput(p.data, p.info.stride, width, height, false, aiW, aiH);
    return true;
}

// Runs the model. Returns 0 = finished, 1 = cancelled, 2 = model files missing, 3 = failed.
// `listener.onTile(index, total, columns, rows, x, y, w, h, file)` is called after every tile.
NATIVE(jint, upscale)(JNIEnv* env, jobject, jlong handle, jobject assets, jstring model, jint tile, jboolean allowGpu, jstring folder, jobject listener) {
    Work* w = work(handle);
    const std::string base = "models/" + text(env, model), into = folder ? text(env, folder) : std::string();
    AAssetManager* manager = AAssetManager_fromJava(env, assets);
    jmethodID onTile = listener ? env->GetMethodID(env->GetObjectClass(listener), "onTile", "(IIIIIIIILjava/lang/String;)V") : nullptr;
    w->result.assign(static_cast<size_t>(w->aiW) * w->aiH * 48, 0);

    int columns = 0;
    const auto grid = sl::makeTiles(w->aiW, w->aiH, tile);
    for (const auto& t : grid) columns += t.y == 0;
    const int rows = static_cast<int>(grid.size()) / std::max(columns, 1);

    sl::Upscaler engine([&](ncnn::Net& net) {
        return net.load_param(manager, (base + ".param").c_str()) == 0 && net.load_model(manager, (base + ".bin").c_str()) == 0;
    });
    const int threads = std::max(1, ncnn::get_big_cpu_count());
    const auto result = engine.run(w->input.data(), w->aiW, w->aiH, tile, allowGpu, threads, w->cancel, [&](const sl::UpscaledTile& t) {
        sl::blendTile(w->result.data(), w->aiW, w->aiH, t.rect, t.area, t.rgb);
        if (!onTile) return;
        std::string file;
        if (!into.empty()) {
            file = into + "/tile-" + std::to_string(t.index) + ".png";
            const size_t row = static_cast<size_t>(w->aiW) * 12;
            sl::writePng(std::fopen(file.c_str(), "wb"), w->result.data() + static_cast<size_t>(t.rect.y) * 4 * row + static_cast<size_t>(t.rect.x) * 12, row,
                         t.rect.w * 4, t.rect.h * 4, 3);
        }
        jstring path = env->NewStringUTF(file.c_str());
        env->CallVoidMethod(listener, onTile, t.index, t.total, columns, rows, t.rect.x, t.rect.y, t.rect.w, t.rect.h, path);
        env->DeleteLocalRef(path);
    });
    w->usedGpu = engine.usedGpu();
    w->tileUsed = engine.tileUsed();
    __android_log_print(ANDROID_LOG_INFO, "Safelight", "engine result %d, gpu %d, tile %d, %dx%d", static_cast<int>(result), w->usedGpu, w->tileUsed, w->aiW, w->aiH);
    return static_cast<jint>(result);
}

// The finished picture is written band by band, so its size is not limited by memory.
NATIVE(jboolean, beginOutput)(JNIEnv* env, jobject, jlong handle, jstring path, jint srcW, jint srcH, jint outW, jint outH, jboolean hasAlpha, jboolean keepDetail) {
    Work* w = work(handle);
    sl::ComposeSetup s;
    s.aiResult = w->result.data(); s.aiInput = w->input.data(); s.aiW = w->aiW; s.aiH = w->aiH;
    s.srcW = srcW; s.srcH = srcH; s.outW = outW; s.outH = outH; s.hasAlpha = hasAlpha; s.keepDetail = keepDetail;
    w->composer = std::make_unique<sl::Composer>(s);
    std::FILE* file = std::fopen(text(env, path).c_str(), "wb");
    if (!file) return false;
    w->png = std::make_unique<sl::PngWriter>(file, outW, outH, w->composer->channels());
    return true;
}
NATIVE(jintArray, originalRows)(JNIEnv* env, jobject, jlong handle, jint y0, jint y1) {
    const auto [a, b] = work(handle)->composer->originalRows(y0, y1);
    const jint v[] = {a, b};
    jintArray out = env->NewIntArray(2);
    env->SetIntArrayRegion(out, 0, 2, v);
    return out;
}
// `original` holds the upright rows from `firstRow` on, or is null when they are not needed.
NATIVE(jboolean, writeRows)(JNIEnv* env, jobject, jlong handle, jint y0, jint y1, jobject original, jint firstRow, jint outW) {
    Work* w = work(handle);
    const size_t row = static_cast<size_t>(outW) * w->composer->channels();
    w->band.resize(row * static_cast<size_t>(y1 - y0));
    if (original) {
        Pixels p(env, original);
        if (!p.data) return false;
        w->composer->compose(y0, y1, p.data, p.info.stride, firstRow, w->band.data());
    } else {
        w->composer->compose(y0, y1, nullptr, 0, 0, w->band.data());
    }
    return w->png->rows(w->band.data(), row, y1 - y0);
}
NATIVE(jboolean, endOutput)(JNIEnv*, jobject, jlong handle) {
    Work* w = work(handle);
    const bool good = w->png && w->png->finish();
    w->png.reset();
    w->composer.reset();
    return good;
}
