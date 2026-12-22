#include "upscaler.h"

#include <gpu.h>
#include <net.h>

#include <algorithm>
#include <cmath>
#include <mutex>
#include <vector>

#include "pixels.h"

namespace sl {

GpuInfo queryGpu() {
    static std::once_flag once;
    static bool ready = false;
    std::call_once(once, [] { ready = ncnn::create_gpu_instance() == 0 && ncnn::get_gpu_count() > 0; });
    GpuInfo info;
    if (!ready) return info;
    const int index = ncnn::get_default_gpu_index();
    if (index < 0) return info;
    ncnn::VulkanDevice* device = ncnn::get_gpu_device(index);
    if (!device || !device->is_valid()) return info;
    info.software = device->info.type() == 3;  // a driver that only pretends to have a GPU
    info.available = true;
    info.name = device->info.device_name();
    info.freeMegabytes = device->get_heap_budget();
    return info;
}

Upscaler::Upscaler(Loader loader) : loader_(std::move(loader)) {}
Upscaler::~Upscaler() = default;

bool Upscaler::open(bool gpu, bool halfFloat, int threads) {
    net_ = std::make_unique<ncnn::Net>();
    ncnn::Option& o = net_->opt;
    o.use_vulkan_compute = gpu;
    o.num_threads = threads;
    o.use_fp16_packed = halfFloat;
    o.use_fp16_storage = halfFloat;
    o.use_fp16_arithmetic = false;       // some phone drivers round this wrongly and give black tiles
    o.use_bf16_storage = false;
    o.use_int8_storage = gpu;
    if (gpu) net_->set_vulkan_device(ncnn::get_default_gpu_index());
    return loader_(*net_);
}

bool Upscaler::runModel(const uint8_t* rgb, int width, int height, const TileRect& r, uint8_t* out) {
    const int w = r.w + 2 * kTilePad, h = r.h + 2 * kTilePad;
    ncnn::Mat in(w, h, 3);
    if (in.empty()) return false;
    float brightest = 0;
    for (int c = 0; c < 3; ++c) {
        ncnn::Mat channel = in.channel(c);
        for (int y = 0; y < h; ++y) {
            float* p = channel.row(y);
            const uint8_t* row = rgb + static_cast<size_t>(std::clamp(r.y + y - kTilePad, 0, height - 1)) * width * 3 + c;
            for (int x = 0; x < w; ++x) {
                p[x] = row[static_cast<size_t>(std::clamp(r.x + x - kTilePad, 0, width - 1)) * 3] * (1.f / 255.f);
                brightest = std::max(brightest, p[x]);
            }
        }
    }
    ncnn::Extractor ex = net_->create_extractor();
    ex.set_light_mode(true);
    ncnn::Mat result;
    if (ex.input("data", in) != 0 || ex.extract("output", result) != 0) return false;
    if (result.empty() || result.w != w * kModelScale || result.h != h * kModelScale || result.c != 3) return false;

    // A driver that ran out of memory may report success and return black or NaN.
    const int skip = kTilePad * kModelScale, outW = r.w * kModelScale, outH = r.h * kModelScale;
    float highest = 0;
    for (int c = 0; c < 3; ++c) {
        const ncnn::Mat channel = result.channel(c);
        for (int y = 0; y < outH; ++y) {
            const float* p = channel.row(y + skip) + skip;
            uint8_t* q = out + static_cast<size_t>(y) * outW * 3 + c;
            for (int x = 0; x < outW; ++x) {
                const float v = p[x];
                if (!(std::fabs(v) < 1e4f)) return false;
                highest = std::max(highest, v);
                q[static_cast<size_t>(x) * 3] = static_cast<uint8_t>(std::clamp(v * 255.f + 0.5f, 0.f, 255.f));
            }
        }
    }
    return brightest < 0.08f || highest > 0.004f;
}

bool Upscaler::runArea(const uint8_t* rgb, int width, int height, const TileRect& area, int tile,
                       const std::atomic<bool>& cancel, std::vector<uint8_t>& out) {
    out.assign(static_cast<size_t>(area.w) * area.h * kModelScale * kModelScale * 3, 0);
    if (area.w <= tile + 2 * kTileBlend && area.h <= tile + 2 * kTileBlend) return runModel(rgb, width, height, area, out.data());
    std::vector<uint8_t> part;
    for (const TileRect& sub : makeTiles(area.w, area.h, tile)) {
        if (cancel.load()) return true;
        const TileRect inner = grow(sub, kTileBlend, area.w, area.h);
        part.resize(static_cast<size_t>(inner.w) * inner.h * kModelScale * kModelScale * 3);
        if (!runModel(rgb, width, height, {area.x + inner.x, area.y + inner.y, inner.w, inner.h}, part.data())) return false;
        blendTile(out.data(), area.w, area.h, sub, inner, part.data());
    }
    return true;
}

Upscaler::Result Upscaler::run(const uint8_t* rgb, int width, int height, int tile, bool allowGpu, int threads,
                               const std::atomic<bool>& cancel, const std::function<void(const UpscaledTile&)>& onTile) {
    struct Step { bool gpu, half; int tile; };
    std::vector<Step> steps;
    if (allowGpu && queryGpu().available) {
        for (int t = tile; t > 0; t = smallerTile(t)) steps.push_back({true, true, t});
        steps.push_back({true, false, 32});
    }
    // On the processor, small tiles keep cancelling quick.
    steps.push_back({false, true, std::min(tile, 64)});

    // `tile` fixes the visible grid. A fallback step splits each grid cell further,
    // so tiles that are already finished never have to be repeated.
    const std::vector<TileRect> grid = makeTiles(width, height, tile);
    std::vector<uint8_t> out;
    size_t step = 0;
    bool opened = false;
    for (size_t i = 0; i < grid.size(); ++i) {
        const TileRect area = grow(grid[i], kTileBlend, width, height);
        for (;;) {
            if (cancel.load()) return Result::Cancelled;
            if (step >= steps.size()) return Result::Failed;
            const Step& now = steps[step];
            if (!opened) {
                net_.reset();
                if (!open(now.gpu, now.half, threads)) {
                    if (!now.gpu) return Result::ModelMissing;
                    ++step;
                    continue;
                }
                opened = true;
                usedGpu_ = now.gpu;
                tileUsed_ = now.tile;
            }
            if (runArea(rgb, width, height, area, now.tile, cancel, out)) break;
            ++step;
            opened = false;
        }
        if (cancel.load()) return Result::Cancelled;
        onTile({static_cast<int>(i), static_cast<int>(grid.size()), grid[i], area, out.data()});
    }
    return Result::Ok;
}

}  // namespace sl
