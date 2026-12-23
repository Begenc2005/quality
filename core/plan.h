// Decides how much of an image goes to the AI, how large the result is, and how
// long it will take. Shared by both apps, so they always make the same choice.
#pragma once
#include <cstdint>
#include <vector>

namespace sl {

constexpr int kModelScale = 4;  // every model is run at 4x, then scaled down if needed
constexpr int kTilePad = 10;    // real neighbouring pixels the model sees around everything it produces
constexpr int kTileBlend = 6;   // each tile also covers this much of its neighbours, to fade into them

struct TileRect {
    int x = 0, y = 0, w = 0, h = 0;
};

struct PlanRequest {
    int width = 0, height = 0;           // upright original
    int scale = 1;                       // 1 = same size but cleaner, 2, 4
    int tile = 180;
    int margin = kTilePad + kTileBlend;  // extra pixels computed on each side of a tile
    double secondsPerMegapixel = 0;      // measured, per padded input megapixel
    double startupSeconds = 0;
    double timeLimitSeconds = 0;         // 0 = no limit
    int64_t maxAiOutputPixels = 0;       // memory budget for the 4x result
    int64_t maxOutputPixels = 0;         // budget for the finished image
};

struct Plan {
    int aiWidth = 0, aiHeight = 0;       // what the AI reads
    int outWidth = 0, outHeight = 0;     // what the user gets
    bool aiReduced = false;              // the AI reads a smaller copy
    bool outputReduced = false;          // smaller than asked for, never smaller than the original
    double seconds = 0;                  // estimate for this plan
    double fullSeconds = 0;              // estimate without a time limit, with what fits into memory
};

int64_t paddedPixels(int width, int height, int tile, int margin);
Plan makePlan(const PlanRequest& request);
// Even tiles in reading order, none larger than `tile`. There are no thin leftovers
// at the edges, because a thin tile gives the model too little to recognise.
std::vector<TileRect> makeTiles(int width, int height, int tile);
// The rectangle grown by `by` pixels on each side, inside a width x height image.
TileRect grow(const TileRect& rect, int by, int width, int height);

// Largest tile that is safe for the free graphics memory, for the x4plus models.
int tileForMemory(int64_t freeMegabytes);
// The next smaller tile to try after running out of memory, or 0 when there is none.
int smallerTile(int tile);

}  // namespace sl
