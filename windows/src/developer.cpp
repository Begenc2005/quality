#include "developer.h"

#include <objbase.h>

#include <algorithm>
#include <cmath>
#include <cstring>

#include "../../core/exe_output.h"
#include "../../core/pixels.h"
#include "../../core/png_writer.h"
#include "bundle.h"
#include "gpu.h"
#include "plain_path.h"

using sl::Json;
using sl::TileRect;

namespace {

// Every tile goes to the engine as its own small file with real neighbouring pixels around
// it. The engine loads the model once and writes each result as soon as it is ready, so the
// interface can show finished tiles in their true places.
constexpr int kAround = sl::kTilePad + sl::kTileBlend;
constexpr int kEngineOwnPad = 10;        // the engine repeats this many edge pixels once more

std::wstring modelName(const std::string& mode) {
    return mode == "illustration" ? L"realesrgan-x4plus-anime" : mode == "fast" ? L"realesr-animevideov3" : L"realesrgan-x4plus";
}
std::wstring tileName(int i) {
    wchar_t name[16];
    swprintf_s(name, L"t%05d.png", i);
    return name;
}
FILE* create(const fs::path& file) {
    FILE* f = nullptr;
    if (_wfopen_s(&f, file.c_str(), L"wb") != 0 || !f) throw writeTrouble(GetLastError());
    return f;
}
struct AwakeWhile {                       // the PC does not go to sleep in the middle of a photo
    AwakeWhile() { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED); }
    ~AwakeWhile() { SetThreadExecutionState(ES_CONTINUOUS); }
};

}  // namespace

Developer::Developer(Prints& prints, Emit emit)
    : prints_(prints), emit_(std::move(emit)), memory_(physicalMemory()), tile_(sl::tileForMemory(queryGpu().memoryMegabytes * 8 / 10)) {
    if (auto saved = Json::parse(readText(dataFolder() / L"speed.json")))
        if ((*saved)["gpu"].str() == queryGpu().name)
            for (const auto& [mode, v] : (*saved)["modes"].object()) speeds_[mode] = {v["speed"].num(), v["startup"].num()};
    thread_ = std::thread([this] { loop(); });
}

Developer::~Developer() {
    {
        std::lock_guard guard(lock_);
        closing_ = true;
        tasks_.clear();
        for (auto& j : jobs_) { j->cancelled = true; j->engine.stop(); }
    }
    wake_.notify_all();
    thread_.join();
}

void Developer::loop() {
    // Done while the first photo is still being chosen. A problem is reported when the engine is needed.
    try { bundle::unpackEngine(); } catch (const std::exception&) {}
    CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    for (;;) {
        std::function<void()> task;
        {
            std::unique_lock guard(lock_);
            wake_.wait(guard, [this] { return closing_ || !tasks_.empty(); });
            if (closing_) break;
            task = std::move(tasks_.front());
            tasks_.pop_front();
        }
        task();
    }
    CoUninitialize();
}
void Developer::post(std::function<void()> task) {
    { std::lock_guard guard(lock_); tasks_.push_back(std::move(task)); }
    wake_.notify_one();
}

Json Developer::active() {
    std::lock_guard guard(lock_);
    Json::Array out;
    for (auto& j : jobs_) out.push_back(Json::Object{{"job", j->id}, {"source", j->source.json()}, {"mode", j->mode}, {"scale", j->scale}});
    return out;
}
bool Developer::busy() { std::lock_guard guard(lock_); return !jobs_.empty(); }

// ---------------------------------------------------------------- time

void Developer::remember(const std::string& mode, Speed speed) {
    speeds_[mode] = speed;
    Json::Object modes;
    for (auto& [m, s] : speeds_) modes[m] = Json::Object{{"speed", s.perMegapixel}, {"startup", s.startup}};
    try { writeText(dataFolder() / L"speed.json", Json(Json::Object{{"gpu", queryGpu().name}, {"modes", modes}}).dump()); } catch (const Trouble&) {}
}

sl::Plan Developer::plan(const Source& s, const std::string& mode, int scale, double limit) const {
    const Speed speed = speeds_.count(mode) ? speeds_.at(mode) : Speed{200, 3};
    sl::PlanRequest r;
    r.width = s.width; r.height = s.height; r.scale = scale;
    r.tile = tile_;
    r.margin = kAround + kEngineOwnPad;
    r.secondsPerMegapixel = speed.perMegapixel; r.startupSeconds = speed.startup; r.timeLimitSeconds = limit;
    r.maxAiOutputPixels = std::clamp<int64_t>(memory_ / 72, 24'000'000, 120'000'000);
    r.maxOutputPixels = std::clamp<int64_t>(memory_ / 48, 50'000'000, 260'000'000);
    return sl::makePlan(r);
}

/// Times two small tiles, once per kind of picture. Later jobs keep correcting the numbers.
void Developer::measure(const std::string& mode, EngineProcess& engine) {
    if (speeds_.count(mode)) return;
    const fs::path folder = prints_.bench / L"timing";
    std::error_code e;
    fs::remove_all(folder, e);
    fs::create_directories(folder / L"in", e);
    fs::create_directories(folder / L"out", e);
    constexpr int size = 64;
    std::vector<uint8_t> grey(size * size * 3);
    for (size_t i = 0; i < grey.size(); ++i) grey[i] = static_cast<uint8_t>(90 + (i * 7919 >> 3) % 80);
    for (int i = 0; i < 2; ++i) sl::writePng(create(folder / L"in" / tileName(i)), grey.data(), size * 3, size, size, 3);
    bundle::unpackEngine();                               // not part of the time that is measured
    const ULONGLONG start = GetTickCount64();
    std::vector<double> at;
    launch(engine, folder, mode, size + 2 * kEngineOwnPad, [&](const fs::path&) { at.push_back(secondsSince(start)); });
    fs::remove_all(folder, e);
    if (at.size() < 2) throw Trouble("engine_failed");
    const double each = std::max(0.01, at[1] - at[0]);
    const double megapixels = (size + 2 * kEngineOwnPad) * (size + 2 * kEngineOwnPad) / 1e6;
    remember(mode, {each / megapixels, std::max(0.1, at[0] - each)});
    logLine("measured " + mode + ": " + std::to_string(each / megapixels) + " s per megapixel, start " + std::to_string(at[0] - each) + " s");
}

void Developer::estimate(const std::string& id, const std::string& mode, int scale, double limit, Answer answer) {
    post([=, this] {
        try {
            const Source s = prints_.source(id);
            EngineProcess engine;
            measure(mode, engine);
            const sl::Plan p = plan(s, mode, scale, limit);
            answer(Json::Object{{"aiWidth", p.aiWidth}, {"aiHeight", p.aiHeight}, {"outWidth", p.outWidth}, {"outHeight", p.outHeight},
                                {"aiReduced", p.aiReduced}, {"outputReduced", p.outputReduced}, {"seconds", p.seconds}, {"fullSeconds", p.fullSeconds},
                                {"onProcessor", false}}, {});
        } catch (const Trouble& t) { answer({}, t.code); } catch (const std::exception&) { answer({}, "engine_failed"); }
    });
}

// ---------------------------------------------------------------- engine

/// Runs the engine over folder/in and reports every finished file in folder/out.
void Developer::launch(EngineProcess& engine, const fs::path& folder, const std::string& mode, int tile,
                       const std::function<void(const fs::path&)>& onFile) {
    const fs::path ai = bundle::unpackEngine();
    if (!queryGpu().loader) throw Trouble("no_vulkan");
    bool noGpu = false, noMemory = false;
    std::vector<std::wstring> seen;
    std::string tail;
    auto deliver = [&](const std::wstring& name) {
        if (std::find(seen.begin(), seen.end(), name) != seen.end()) return;
        seen.push_back(name);
        onFile(folder / L"out" / name);
    };
    const DWORD code = engine.run(ai / L"engine" / L"realesrgan-ncnn-vulkan.exe", plainPath(folder),
        {L"-i", L"in", L"-o", L"out", L"-n", modelName(mode), L"-m", (ai / L"models").wstring(), L"-s", L"4",
         L"-t", std::to_wstring(tile), L"-j", L"1:1:1", L"-f", L"png", L"-v"},
        [&](const std::string& text) {
            const sl::ExeEvent event = sl::parseExeLine(text);
            switch (event.kind) {
                case sl::ExeEvent::FileDone: deliver(fs::path(wide(event.file)).filename().wstring()); break;
                case sl::ExeEvent::NoGpu: noGpu = true; break;
                case sl::ExeEvent::OutOfMemory: noMemory = true; break;
                case sl::ExeEvent::Percent: break;
                default: if (tail.size() < 1500) tail += text + " | ";
            }
        }, [] {});
    // Anything that was written but not announced.
    std::error_code e;
    for (const auto& entry : fs::directory_iterator(folder / L"in", e))
        if (fs::exists(folder / L"out" / entry.path().filename(), e)) deliver(entry.path().filename().wstring());
    if (code == 0xC0000135) throw Trouble("no_vulkan");        // vulkan-1.dll could not be loaded
    if (noGpu) throw Trouble("no_vulkan");
    if (code != 0 || noMemory) logLine("engine ended with " + std::to_string(code) + ": " + tail);
}

std::string Developer::add(const std::string& source, const std::string& mode, int scale, double limit) {
    auto job = std::make_shared<Job>();
    job->id = newId("j");
    job->mode = mode == "illustration" || mode == "fast" ? mode : "photo";
    job->source = prints_.source(source);
    job->scale = scale == 4 ? 4 : scale == 2 ? 2 : 1;
    job->limit = limit;
    { std::lock_guard guard(lock_); jobs_.push_back(job); }
    post([this, job] { run(job); });
    return job->id;
}
void Developer::cancel(const std::string& id) {
    std::lock_guard guard(lock_);
    for (auto& j : jobs_) if (j->id == id) { j->cancelled = true; j->engine.stop(); }
}

void Developer::run(const std::shared_ptr<Job>& job) {
    std::string error;
    Json item;
    try {
        if (job->cancelled) throw Trouble("cancelled");
        AwakeWhile awake;
        item = develop(*job);
    } catch (const Trouble& t) { error = t.code; } catch (const std::bad_alloc&) { error = "out_of_memory"; } catch (const std::exception& e) { logLine(e.what()); error = "engine_failed"; }
    if (job->cancelled) error = "cancelled";
    { std::lock_guard guard(lock_); std::erase(jobs_, job); }
    if (error.empty()) emit_("finished", Json::Object{{"job", job->id}, {"item", item}});
    else {
        if (error != "cancelled") logLine("job failed: " + error);
        emit_("failed", Json::Object{{"job", job->id}, {"code", error}});
    }
}

Json Developer::develop(Job& job) {
    const ULONGLONG started = GetTickCount64();
    const Source& s = job.source;
    auto progress = [&](const char* phase, double percent, int done, int total, double left) {
        emit_("progress", Json::Object{{"job", job.id}, {"phase", phase}, {"percent", percent}, {"done", done}, {"total", total}, {"secondsLeft", left}});
    };
    auto stopIfCancelled = [&] { if (job.cancelled) throw Trouble("cancelled"); };
    progress("preparing", 0, 0, 0, -1);
    measure(job.mode, job.engine);
    const sl::Plan p = plan(s, job.mode, job.scale, job.limit);

    // The whole original is only kept when its pixels are needed again at the end.
    Picture original = readPicture(s.file);
    std::vector<uint8_t> input = sl::makeAiInput(original.rgba.data(), original.stride(), original.width, original.height, original.alpha, p.aiWidth, p.aiHeight);
    const bool alpha = original.alpha, reduced = p.aiReduced;
    if (!alpha && !reduced) original.rgba = {};
    stopIfCancelled();

    const int W = p.aiWidth, H = p.aiHeight;
    const std::vector<TileRect> grid = sl::makeTiles(W, H, tile_);
    int columns = 0;
    for (const auto& t : grid) columns += t.y == 0;
    const int rows = static_cast<int>(grid.size()) / columns, total = static_cast<int>(grid.size());

    const fs::path work = s.folder / L"work", tiles = s.folder / L"tiles";
    std::error_code e;
    for (const auto& f : {work, tiles}) fs::remove_all(f, e);
    for (const auto& f : {work / L"in", work / L"out", tiles}) fs::create_directories(f, e);
    auto prepare = [&](int i) {
        const TileRect a = sl::grow(grid[static_cast<size_t>(i)], kAround, W, H);
        if (!sl::writePng(create(work / L"in" / tileName(i)), input.data() + (static_cast<size_t>(a.y) * W + a.x) * 3, static_cast<size_t>(W) * 3, a.w, a.h, 3)) throw Trouble("disk_full");
    };
    for (int i = 0; i < total; ++i) prepare(i);

    std::vector<uint8_t> result(static_cast<size_t>(W) * H * 48);
    std::vector<bool> finished(grid.size());
    int done = 0;
    double firstDone = 0;
    const ULONGLONG engineStart = GetTickCount64();
    std::vector<uint8_t> covered;

    auto accept = [&](const fs::path& file) {
        const int i = _wtoi(file.filename().c_str() + 1);
        if (i < 0 || i >= total || finished[static_cast<size_t>(i)]) return;
        const TileRect rect = grid[static_cast<size_t>(i)], seen = sl::grow(rect, kAround, W, H), area = sl::grow(rect, sl::kTileBlend, W, H);
        Picture tile;
        try { tile = readPicture(file); } catch (const Trouble&) { return; }
        if (tile.width != seen.w * 4 || tile.height != seen.h * 4) return;
        // A driver without enough memory may produce black tiles and call that success.
        uint8_t brightIn = 0, brightOut = 0;
        for (int y = area.y; y < area.y + area.h; ++y)
            for (int x = area.x * 3; x < (area.x + area.w) * 3; ++x) brightIn = std::max(brightIn, input[static_cast<size_t>(y) * W * 3 + x]);
        covered.resize(static_cast<size_t>(area.w) * area.h * 48);
        const int ox = (area.x - seen.x) * 4, oy = (area.y - seen.y) * 4;
        uint8_t* q = covered.data();
        for (int y = 0; y < area.h * 4; ++y) {
            const uint8_t* c = tile.rgba.data() + tile.stride() * (oy + y) + static_cast<size_t>(ox) * 4;
            for (int x = 0; x < area.w * 4; ++x, c += 4, q += 3) { q[0] = c[0]; q[1] = c[1]; q[2] = c[2]; brightOut = std::max({brightOut, c[0], c[1], c[2]}); }
        }
        if (brightIn > 20 && brightOut < 2) return;
        sl::blendTile(result.data(), W, H, rect, area, covered.data());
        finished[static_cast<size_t>(i)] = true;
        ++done;
        fs::remove(work / L"in" / file.filename(), e);
        fs::remove(file, e);
        const fs::path shown = tiles / tileName(i);
        const size_t row = static_cast<size_t>(W) * 12;
        sl::writePng(create(shown), result.data() + static_cast<size_t>(rect.y) * 4 * row + static_cast<size_t>(rect.x) * 12, row, rect.w * 4, rect.h * 4, 3);
        const double now = secondsSince(engineStart);
        if (done == 1) firstDone = now;
        const double left = done > 1 ? (now - firstDone) / (done - 1) * (total - done) : p.seconds - now;
        emit_("tile", Json::Object{{"job", job.id}, {"index", i}, {"columns", columns}, {"rows", rows}, {"x", double(rect.x) / W}, {"y", double(rect.y) / H},
                                   {"w", double(rect.w) / W}, {"h", double(rect.h) / H}, {"url", "/media/bench/" + s.id + "/tiles/" + utf8(shown.filename().wstring())}});
        progress("developing", 100.0 * done / total, done, total, std::max(0.0, left) + 1);
    };

    // The engine splits the files again when `tile` is smaller than they are, so a lack of
    // graphics memory only repeats the tiles that are missing.
    for (int size = tile_; size > 0; size = sl::smallerTile(size)) {
        launch(job.engine, work, job.mode, size + 2 * kAround, accept);
        stopIfCancelled();
        if (done == total) break;
        logLine(std::to_string(total - done) + " of " + std::to_string(total) + " tiles missing at tile size " + std::to_string(size));
    }
    if (done < total) throw Trouble(done == 0 ? "engine_failed" : "out_of_memory");
    if (total > 2) {
        const double each = (secondsSince(engineStart) - firstDone) / (total - 1);
        const double megapixels = static_cast<double>(sl::paddedPixels(W, H, tile_, kAround + kEngineOwnPad)) / 1e6 / total;
        Speed speed = speeds_[job.mode];
        speed.perMegapixel = speed.perMegapixel * 0.4 + each / megapixels * 0.6;
        remember(job.mode, speed);
    }

    progress("finishing", 100, 0, 0, 1);
    const std::string id = newId("p");
    const fs::path folder = prints_.line / wide(id);
    fs::create_directories(folder, e);
    try {
        sl::ComposeSetup setup;
        setup.aiResult = result.data(); setup.aiInput = input.data(); setup.aiW = W; setup.aiH = H;
        setup.srcW = s.width; setup.srcH = s.height; setup.outW = p.outWidth; setup.outH = p.outHeight;
        setup.hasAlpha = alpha; setup.keepDetail = reduced;
        const fs::path file = folder / L"result.png";
        {
            const sl::Composer composer(setup);
            sl::PngWriter png(create(file), p.outWidth, p.outHeight, composer.channels());
            const size_t row = static_cast<size_t>(p.outWidth) * composer.channels();
            const int band = std::clamp(static_cast<int>(8'000'000 / p.outWidth), 32, 512);
            std::vector<uint8_t> out(row * static_cast<size_t>(band));
            for (int y = 0; y < p.outHeight; y += band) {
                stopIfCancelled();
                const int end = std::min(p.outHeight, y + band);
                const int first = composer.originalRows(y, end).first;
                composer.compose(y, end, original.rgba.empty() ? nullptr : original.rgba.data() + original.stride() * static_cast<size_t>(first), original.stride(), first, out.data());
                if (!png.rows(out.data(), row, end - y)) throw Trouble("disk_full");
            }
            if (!png.finish()) throw Trouble("disk_full");
        }
        original.rgba = {};
        result = {};
        const wchar_t* ending = alpha ? L".png" : L".jpg";
        const Picture after = readPicture(file, Prints::kPreview);
        writePreview(folder / (std::wstring(L"after") + ending), after);
        writePreview(folder / (std::wstring(L"thumb") + ending), shrinkPicture(after, 720));
        fs::copy_file(s.preview, folder / (std::wstring(L"before") + ending), e);
        if (e) throw Trouble("disk_full");
        if (!CopyFileW(s.file.c_str(), (folder / L"original").c_str(), FALSE)) throw writeTrouble(GetLastError());
        FILETIME now;
        GetSystemTimeAsFileTime(&now);
        const double created = static_cast<double>(((static_cast<uint64_t>(now.dwHighDateTime) << 32) | now.dwLowDateTime) / 10000 - 11644473600000ull);
        writeText(folder / L"print.json", Json(Json::Object{{"id", id}, {"name", s.name}, {"created", created}, {"width", p.outWidth}, {"height", p.outHeight},
            {"sourceWidth", s.width}, {"sourceHeight", s.height}, {"mode", job.mode}, {"scale", job.scale}, {"seconds", secondsSince(started)}, {"hasAlpha", alpha},
            {"origin", utf8(s.origin.wstring())}}).dump());
    } catch (...) {
        fs::remove_all(folder, e);
        throw;
    }
    for (const auto& f : {work, tiles}) fs::remove_all(f, e);
    prints_.tidy();
    return prints_.describe(id);
}
