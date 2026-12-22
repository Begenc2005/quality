#include "plan.h"

#include <algorithm>
#include <cmath>

namespace sl {

static int divisions(int length, int tile) { return std::max(1, (length + std::max(tile, 32) - 1) / std::max(tile, 32)); }

std::vector<TileRect> makeTiles(int width, int height, int tile) {
    std::vector<TileRect> tiles;
    const int columns = divisions(width, tile), rows = divisions(height, tile);
    auto edge = [](int length, int i, int n) { return static_cast<int>(static_cast<int64_t>(length) * i / n); };
    for (int r = 0; r < rows; ++r)
        for (int c = 0; c < columns; ++c) {
            const int x = edge(width, c, columns), y = edge(height, r, rows);
            tiles.push_back({x, y, edge(width, c + 1, columns) - x, edge(height, r + 1, rows) - y});
        }
    return tiles;
}

TileRect grow(const TileRect& t, int by, int width, int height) {
    const int x = std::max(0, t.x - by), y = std::max(0, t.y - by);
    return {x, y, std::min(width, t.x + t.w + by) - x, std::min(height, t.y + t.h + by) - y};
}

int64_t paddedPixels(int width, int height, int tile, int margin) {
    const int64_t columns = divisions(width, tile), rows = divisions(height, tile);
    return (width + columns * 2 * margin) * (height + rows * 2 * margin);
}

static double estimate(const PlanRequest& r, int w, int h) {
    return r.startupSeconds + r.secondsPerMegapixel * static_cast<double>(paddedPixels(w, h, r.tile, r.margin)) / 1e6;
}

Plan makePlan(const PlanRequest& r) {
    Plan p;
    const double pixels = static_cast<double>(r.width) * r.height;

    // Result size. The limit may reduce the enlargement, never below the original.
    double grow = r.scale;
    if (r.maxOutputPixels > 0 && pixels * grow * grow > static_cast<double>(r.maxOutputPixels)) {
        grow = std::max(1.0, std::sqrt(static_cast<double>(r.maxOutputPixels) / pixels));
        p.outputReduced = grow < r.scale;
    }
    p.outWidth = std::max(r.width, static_cast<int>(std::lround(r.width * grow)));
    p.outHeight = std::max(r.height, static_cast<int>(std::lround(r.height * grow)));

    p.fullSeconds = estimate(r, r.width, r.height);
    auto fits = [&](double f) {
        int w = std::max(1, static_cast<int>(std::lround(r.width * f)));
        int h = std::max(1, static_cast<int>(std::lround(r.height * f)));
        if (r.maxAiOutputPixels > 0 && static_cast<int64_t>(w) * h * kModelScale * kModelScale > r.maxAiOutputPixels) return false;
        return r.timeLimitSeconds <= 0 || estimate(r, w, h) <= r.timeLimitSeconds;
    };
    double factor = 1;
    if (!fits(1)) {
        double low = 0, high = 1;
        for (int i = 0; i < 40; ++i) {
            double middle = (low + high) / 2;
            (fits(middle) ? low : high) = middle;
        }
        // Below about 400 x 400 pixels the AI has too little to work with, so a
        // slow device takes longer than the limit instead of returning mush.
        const double smallest = std::min(1.0, std::sqrt(160000.0 / pixels));
        factor = std::max(low, smallest);
    }
    p.aiWidth = std::clamp(static_cast<int>(std::lround(r.width * factor)), 1, r.width);
    p.aiHeight = std::clamp(static_cast<int>(std::lround(r.height * factor)), 1, r.height);
    p.aiReduced = p.aiWidth < r.width || p.aiHeight < r.height;
    p.seconds = estimate(r, p.aiWidth, p.aiHeight);
    return p;
}

int tileForMemory(int64_t freeMegabytes) {
    if (freeMegabytes > 1900) return 180;
    if (freeMegabytes > 550) return 96;
    if (freeMegabytes > 190) return 56;
    return 32;
}

int smallerTile(int tile) {
    if (tile > 128) return 96;
    if (tile > 56) return 56;
    if (tile > 32) return 32;
    return 0;
}

}  // namespace sl
