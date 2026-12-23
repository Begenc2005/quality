#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <string>

#include <zlib.h>

#include "exe_output.h"
#include "json.h"
#include "pixels.h"
#include "plan.h"
#include "png_writer.h"

static int failures = 0;
#define CHECK(condition) \
    do { if (!(condition)) { std::printf("FAILED %s:%d  %s\n", __FILE__, __LINE__, #condition); ++failures; } } while (0)

using namespace sl;

static void testJson() {
    auto v = Json::parse(R"({"name":"Aşgabat Ödül фото 日本 \u0131\ud83d\ude00","n":-12.5e1,"list":[1,true,null,"a\"b\\"],"o":{}})");
    CHECK(v.has_value());
    CHECK((*v)["name"].str() == "Aşgabat Ödül фото 日本 ı😀");
    CHECK((*v)["n"].num() == -125);
    CHECK((*v)["list"].array().size() == 4);
    CHECK((*v)["missing"]["deeper"].str("x") == "x");
    CHECK(Json::parse(v->dump())->dump() == v->dump());
    CHECK(!Json::parse("{\"a\":1,}"));
    CHECK(!Json::parse("[1,2"));
    CHECK(!Json::parse(""));
    CHECK(!Json::parse(std::string(500, '[')));
    CHECK(Json(0.25).dump() == "0.25");
}

static void testExeOutput() {
    CHECK(*parsePercent("11.11%") == 11.11);
    CHECK(std::fabs(*parsePercent("11,11%") - 11.11) < 1e-9);
    CHECK(*parsePercent(" 0,00%\r") == 0);
    CHECK(*parsePercent("100.00%") == 100);
    CHECK(!parsePercent("%"));
    CHECK(!parsePercent("[0 AMD] 12%"));
    CHECK(!parsePercent("1.2.3%"));
    auto done = parseExeLine("C:\\t\\in\\t0007.png -> C:\\t\\out\\t0007.png done");
    CHECK(done.kind == ExeEvent::FileDone && done.file == "C:\\t\\in\\t0007.png");
    CHECK(parseExeLine("vkAllocateMemory failed -2").kind == ExeEvent::OutOfMemory);
    CHECK(parseExeLine("invalid gpu device").kind == ExeEvent::NoGpu);
    CHECK(parseExeLine("[0 AMD Radeon(TM) Vega 8 Graphics]  queueC=1[2]").kind == ExeEvent::Other);
}

static void testPlan() {
    PlanRequest r;
    r.width = 4000; r.height = 3000;
    r.secondsPerMegapixel = 170;         // about the user's Vega 8 with x4plus
    r.startupSeconds = 2;
    r.maxAiOutputPixels = 64'000'000;
    r.maxOutputPixels = 200'000'000;
    for (double limit : {60.0, 180.0, 600.0, 0.0})
        for (int scale : {1, 2, 4}) {
            r.timeLimitSeconds = limit;
            r.scale = scale;
            Plan p = makePlan(r);
            CHECK(p.outWidth >= r.width && p.outHeight >= r.height);
            CHECK(p.aiWidth <= r.width && p.aiWidth > 0);
            CHECK(static_cast<int64_t>(p.aiWidth) * p.aiHeight * 16 <= 64'100'000);
            if (limit > 0) CHECK(p.seconds <= limit * 1.02);
            CHECK(p.aiReduced);
            r.timeLimitSeconds = 0;          // the time that is promised is the time it takes
            CHECK(std::fabs(p.fullSeconds - makePlan(r).seconds) < 0.001 && p.fullSeconds > 680);
            CHECK(std::fabs(static_cast<double>(p.aiWidth) / p.aiHeight - 4.0 / 3) < 0.01);
        }
    r.width = 220; r.height = 220; r.scale = 4; r.timeLimitSeconds = 180;
    Plan small = makePlan(r);
    CHECK(!small.aiReduced && small.outWidth == 880 && small.outHeight == 880);

    r.width = 12000; r.height = 9000; r.scale = 4; r.maxOutputPixels = 100'000'000;
    Plan huge = makePlan(r);             // already larger than the budget
    CHECK(huge.outWidth == 12000 && huge.outHeight == 9000 && huge.outputReduced);

    r.width = 20000; r.height = 3; r.scale = 1;
    Plan thin = makePlan(r);
    CHECK(thin.outWidth == 20000 && thin.outHeight == 3 && thin.aiHeight >= 1);

    r.secondsPerMegapixel = 5000; r.width = 4000; r.height = 3000; r.timeLimitSeconds = 60;
    Plan slow = makePlan(r);
    CHECK(static_cast<int64_t>(slow.aiWidth) * slow.aiHeight > 150'000);

    int64_t area = 0;
    for (auto& t : makeTiles(450, 333, 200)) area += t.w * t.h;
    CHECK(area == 450 * 333);
    CHECK(makeTiles(450, 333, 200).size() == 6);
    CHECK(tileForMemory(2500) == 180 && tileForMemory(100) == 32);
    for (auto& tile : makeTiles(1001, 65, 64)) CHECK(tile.w >= 62 && tile.h >= 32 && tile.w <= 64);
    TileRect g = grow({100, 0, 50, 50}, 6, 153, 200);
    CHECK(g.x == 94 && g.y == 0 && g.w == 59 && g.h == 56);
    int t = 200, steps = 0;
    while ((t = smallerTile(t)) > 0) ++steps;
    CHECK(steps == 3);
}

// Smooth colours with a sharp edge, RGBA.
static std::vector<uint8_t> picture(int w, int h) {
    std::vector<uint8_t> p(static_cast<size_t>(w) * h * 4);
    for (int y = 0; y < h; ++y)
        for (int x = 0; x < w; ++x) {
            uint8_t* q = &p[(static_cast<size_t>(y) * w + x) * 4];
            q[0] = static_cast<uint8_t>(255 * x / w);
            q[1] = static_cast<uint8_t>(255 * y / h);
            q[2] = x > w / 2 ? 200 : 40;
            q[3] = 255;
        }
    return p;
}

static void testPixels() {
    std::vector<uint8_t> flat(64 * 48 * 3, 137);
    for (uint8_t v : scaleImage(flat.data(), 64 * 3, 64, 48, 3, 201, 7)) CHECK(v == 137);

    // Scaling band by band equals scaling as a whole.
    auto p = picture(97, 131);
    Scaler scaler(97, 131, 61, 200);
    std::vector<float> whole(61 * 200 * 3), band(61 * 200 * 3);
    scaler.run(p.data(), 97 * 4, 4, 3, 0, 0, 200, whole.data());
    for (int y = 0; y < 200; y += 17) {
        const int end = std::min(200, y + 17);
        auto [first, last] = scaler.sourceRows(y, end);
        CHECK(first >= 0 && last <= 131);
        scaler.run(p.data() + static_cast<size_t>(first) * 97 * 4, 97 * 4, 4, 3, first, y, end, band.data() + static_cast<size_t>(y) * 61 * 3);
    }
    CHECK(whole == band);

    // Transparent pixels hold bright green; it must not reach the AI input.
    auto t = picture(80, 80);
    for (int y = 0; y < 80; ++y)
        for (int x = 0; x < 80; ++x)
            if (x < 40) { uint8_t* q = &t[(static_cast<size_t>(y) * 80 + x) * 4]; q[0] = 0; q[1] = 255; q[2] = 0; q[3] = 0; }
            else { uint8_t* q = &t[(static_cast<size_t>(y) * 80 + x) * 4]; q[0] = 200; q[1] = 30; q[2] = 30; }
    for (int size : {80, 50}) {
        auto in = makeAiInput(t.data(), 80 * 4, 80, 80, true, size, size);
        for (size_t i = 0; i < in.size(); i += 3) CHECK(in[i] >= 195 && in[i + 1] <= 40);
    }

    // Bands of the composer join without a trace, with and without detail and alpha.
    const int sw = 300, sh = 200, aw = 100, ah = 67;
    auto source = picture(sw, sh);
    for (size_t i = 0; i < source.size(); i += 4) source[i + 1] = static_cast<uint8_t>((source[i + 1] + (std::rand() % 40)) & 255);
    for (bool alpha : {false, true}) {
        auto input = makeAiInput(source.data(), sw * 4, sw, sh, alpha, aw, ah);
        auto ai = scaleImage(input.data(), aw * 3, aw, ah, 3, aw * 4, ah * 4);
        ComposeSetup setup{ai.data(), input.data(), aw, ah, sw, sh, sw, sh, alpha, true};
        Composer composer(setup);
        const size_t row = static_cast<size_t>(sw) * composer.channels();
        std::vector<uint8_t> once(row * sh), parts(row * sh);
        composer.compose(0, sh, source.data(), sw * 4, 0, once.data());
        for (int y = 0; y < sh; y += 23) {
            const int end = std::min(sh, y + 23);
            auto [first, last] = composer.originalRows(y, end);
            CHECK(last <= sh);
            composer.compose(y, end, source.data() + static_cast<size_t>(first) * sw * 4, sw * 4, first, parts.data() + row * y);
        }
        CHECK(once == parts);
        double error = 0;
        for (int i = 0; i < sw * sh; ++i) error += std::abs(once[static_cast<size_t>(i) * composer.channels()] - source[static_cast<size_t>(i) * 4]);
        CHECK(error / (sw * sh) < 3);
    }
}

// PNG test: reads the file back with nothing but zlib to prove that the file is valid.
static void testColourDrift() {
    // An "AI" that brightens everything by 14 and leaves a sharp line: the line stays, the shift goes.
    const int w = 120, h = 90;
    std::vector<uint8_t> source(static_cast<size_t>(w) * h * 4, 100), input(static_cast<size_t>(w) * h * 3, 100), ai(static_cast<size_t>(w) * h * 48, 114);
    for (int y = 0; y < h * 4; ++y) for (int c = 0; c < 3; ++c) ai[(static_cast<size_t>(y) * w * 4 + 240) * 3 + c] = 255;
    ComposeSetup setup{ai.data(), input.data(), w, h, w, h, w * 4, h * 4, false, false};
    std::vector<uint8_t> out(ai.size());
    Composer(setup).compose(0, h * 4, nullptr, 0, 0, out.data());
    CHECK(std::abs(out[(100 * w * 4 + 20) * 3] - 100) <= 1);
    CHECK(out[(100 * w * 4 + 240) * 3] > 220);
}

static void testBlend() {
    // Tiles cut from one picture and joined again give that picture.
    const int w = 70, h = 53;
    std::vector<uint8_t> whole(static_cast<size_t>(w) * h * 48), joined(whole.size());
    for (size_t i = 0; i < whole.size(); ++i) whole[i] = static_cast<uint8_t>((i * 31 + i / 211) & 255);
    for (const TileRect& t : makeTiles(w, h, 32)) {
        const TileRect a = grow(t, kTileBlend, w, h);
        std::vector<uint8_t> part(static_cast<size_t>(a.w) * a.h * 48);
        for (int y = 0; y < a.h * 4; ++y)
            std::copy_n(whole.data() + (static_cast<size_t>(a.y * 4 + y) * w * 4 + static_cast<size_t>(a.x) * 4) * 3, a.w * 12, part.data() + static_cast<size_t>(y) * a.w * 12);
        blendTile(joined.data(), w, h, t, a, part.data());
    }
    CHECK(whole == joined);
}

static void testPng(const std::string& folder) {
    for (int channels : {3, 4})
        for (auto [w, h] : {std::pair{1, 1}, std::pair{333, 217}, std::pair{1500, 2600}}) {
            std::vector<uint8_t> p(static_cast<size_t>(w) * h * channels);
            for (size_t i = 0; i < p.size(); ++i) p[i] = static_cast<uint8_t>((i * 7 + i / 97 + (std::rand() & 15)) & 255);
            const std::string path = folder + "/test.png";
            PngWriter png(std::fopen(path.c_str(), "wb"), w, h, channels);
            const size_t stride = static_cast<size_t>(w) * channels;
            for (int y = 0; y < h; y += 100) CHECK(png.rows(p.data() + stride * y, stride, std::min(100, h - y)));
            CHECK(png.finish());

            std::ifstream f(path, std::ios::binary);
            std::string bytes((std::istreambuf_iterator<char>(f)), {});
            std::string packed;
            auto u32 = [&](size_t at) { return static_cast<uint32_t>(static_cast<uint8_t>(bytes[at])) << 24 | static_cast<uint32_t>(static_cast<uint8_t>(bytes[at + 1])) << 16 | static_cast<uint32_t>(static_cast<uint8_t>(bytes[at + 2])) << 8 | static_cast<uint8_t>(bytes[at + 3]); };
            for (size_t at = 8; at + 12 <= bytes.size();) {
                const uint32_t size = u32(at);
                const std::string type = bytes.substr(at + 4, 4);
                CHECK(u32(at + 8 + size) == crc32(0, reinterpret_cast<const Bytef*>(bytes.data() + at + 4), size + 4));
                if (type == "IDAT") packed += bytes.substr(at + 8, size);
                at += 12 + size;
            }
            std::vector<uint8_t> raw((stride + 1) * h);
            uLongf length = static_cast<uLongf>(raw.size());
            CHECK(uncompress(raw.data(), &length, reinterpret_cast<const Bytef*>(packed.data()), static_cast<uLong>(packed.size())) == Z_OK);
            CHECK(length == raw.size());
            std::vector<uint8_t> up(stride), row(stride);
            bool same = true;
            for (int y = 0; y < h; ++y) {
                const uint8_t* in = raw.data() + (stride + 1) * y;
                for (size_t i = 0; i < stride; ++i) {
                    const int a = i >= static_cast<size_t>(channels) ? row[i - channels] : 0, b = up[i], c = i >= static_cast<size_t>(channels) ? up[i - channels] : 0;
                    const int e = a + b - c, pa = std::abs(e - a), pb = std::abs(e - b), pc = std::abs(e - c);
                    const int guess = in[0] == 1 ? a : in[0] == 2 ? b : pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
                    row[i] = static_cast<uint8_t>(in[i + 1] + guess);
                }
                same = same && std::equal(row.begin(), row.end(), p.begin() + static_cast<std::ptrdiff_t>(stride * y));
                up = row;
            }
            CHECK(same);
        }
    PngWriter missing(nullptr, 4, 4, 3);
    CHECK(!missing.finish());
#ifdef __linux__
    PngWriter full(std::fopen("/dev/full", "wb"), 400, 400, 3);
    std::vector<uint8_t> noise(400 * 400 * 3);
    for (auto& v : noise) v = static_cast<uint8_t>(std::rand());
    full.rows(noise.data(), 1200, 400);
    CHECK(!full.finish());               // a full disk is reported
#endif
}

int main(int argc, char** argv) {
    testJson();
    testExeOutput();
    testPlan();
    testPixels();
    testColourDrift();
    testBlend();
    testPng(argc > 1 ? argv[1] : ".");
    std::printf(failures ? "%d checks failed\n" : "all checks passed\n", failures);
    return failures != 0;
}
