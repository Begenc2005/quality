// The AI engine of the Android app: runs a Real-ESRGAN model tile by tile with ncnn.
// It also builds on Linux, where the tests run it on a software Vulkan driver.
#pragma once
#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "plan.h"

namespace ncnn { class Net; }

namespace sl {

struct GpuInfo {
    bool available = false;
    bool software = false;               // the "GPU" is really the processor; ncnn on the CPU is faster
    std::string name;
    int64_t freeMegabytes = 0;
};
// Starts Vulkan on the first call.
GpuInfo queryGpu();

struct UpscaledTile {
    int index = 0, total = 0;
    TileRect rect;                       // the part of the AI input this tile stands for
    TileRect area;                       // what it really covers: rect grown by kTileBlend
    const uint8_t* rgb = nullptr;        // 4 * area.w by 4 * area.h, for blendTile()
};

class Upscaler {
public:
    enum class Result { Ok, Cancelled, ModelMissing, Failed };
    // Loads the model into the given net. Returns false when the files cannot be read.
    using Loader = std::function<bool(ncnn::Net&)>;

    explicit Upscaler(Loader loader);
    ~Upscaler();

    // Upscales an RGB image 4x. Tiles arrive in reading order. When graphics memory
    // runs out the tile gets smaller, and in the end the processor takes over; tiles
    // that were already delivered are kept.
    Result run(const uint8_t* rgb, int width, int height, int tile, bool allowGpu, int threads,
               const std::atomic<bool>& cancel, const std::function<void(const UpscaledTile&)>& onTile);

    bool usedGpu() const { return usedGpu_; }
    int tileUsed() const { return tileUsed_; }

private:
    bool open(bool gpu, bool halfFloat, int threads);
    bool runModel(const uint8_t* rgb, int width, int height, const TileRect& area, uint8_t* out);
    bool runArea(const uint8_t* rgb, int width, int height, const TileRect& area, int tile,
                 const std::atomic<bool>& cancel, std::vector<uint8_t>& out);

    Loader loader_;
    std::unique_ptr<ncnn::Net> net_;
    bool usedGpu_ = false;
    int tileUsed_ = 0;
};

}  // namespace sl
