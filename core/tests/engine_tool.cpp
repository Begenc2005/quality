// Runs the Android engine code on Linux.
//   engine_tool MODEL_FOLDER MODEL in.rgb WIDTH HEIGHT out.png gpu|cpu TILE [cancel-after]
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iterator>

#include <net.h>

#include "parallel.h"
#include "pixels.h"
#include "png_writer.h"
#include "upscaler.h"

int main(int argc, char** argv) {
    if (argc < 9) return 2;
    const std::string base = std::string(argv[1]) + "/" + argv[2];
    std::ifstream f(argv[3], std::ios::binary);
    std::vector<char> rgb((std::istreambuf_iterator<char>(f)), {});
    const int w = std::atoi(argv[4]), h = std::atoi(argv[5]), tile = std::atoi(argv[8]);
    const bool gpu = !std::strcmp(argv[7], "gpu");
    const int cancelAfter = argc > 9 ? std::atoi(argv[9]) : -1;
    if (rgb.size() != static_cast<size_t>(w) * h * 3) return 2;
    if (gpu) {
        auto info = sl::queryGpu();
        std::printf("gpu %d %s %lld MB\n", info.available, info.name.c_str(), static_cast<long long>(info.freeMegabytes));
    }
    sl::Upscaler engine([&](ncnn::Net& net) { return net.load_param((base + ".param").c_str()) == 0 && net.load_model((base + ".bin").c_str()) == 0; });
    std::vector<uint8_t> out(static_cast<size_t>(w) * h * 48);
    std::atomic<bool> cancel{false};
    int seen = 0;
    auto result = engine.run(reinterpret_cast<uint8_t*>(rgb.data()), w, h, tile, gpu, sl::workerCount(), cancel, [&](const sl::UpscaledTile& t) {
        sl::blendTile(out.data(), w, h, t.rect, t.area, t.rgb);
        std::printf("tile %d/%d at %d,%d\n", t.index + 1, t.total, t.rect.x, t.rect.y);
        if (++seen == cancelAfter) cancel = true;
    });
    std::printf("result %d gpu %d tile %d tiles %d\n", static_cast<int>(result), engine.usedGpu(), engine.tileUsed(), seen);
    if (result != sl::Upscaler::Result::Ok) return result == sl::Upscaler::Result::Cancelled ? 3 : 1;
    return sl::writePng(std::fopen(argv[6], "wb"), out.data(), static_cast<size_t>(w) * 12, w * 4, h * 4, 3) ? 0 : 1;
}
