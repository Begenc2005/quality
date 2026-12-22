// Pixel work shared by both apps: high quality scaling, preparing the image for
// the AI, and joining the AI result with the original.
#pragma once
#include <cstddef>
#include <cstdint>
#include <utility>
#include <vector>

#include "plan.h"

namespace sl {

// Lanczos-3 scaling that works on a band of rows, so a very large image never
// has to be in memory as a whole.
class Scaler {
public:
    Scaler(int srcW, int srcH, int dstW, int dstH);

    // Source rows [first, last) needed to produce the output rows [y0, y1).
    std::pair<int, int> sourceRows(int y0, int y1) const;

    // `src` points at source row `firstRow`. `channels` bytes are read from every
    // pixel, pixels are `pixelStep` bytes apart. Writes floats in 0..255.
    void run(const uint8_t* src, size_t stride, int pixelStep, int channels, int firstRow,
             int y0, int y1, float* out) const;
    void run(const float* src, int channels, int firstRow, int y0, int y1, float* out) const;

    int dstW() const { return dstW_; }

private:
    struct Axis {
        int taps = 0;
        std::vector<int> start;
        std::vector<float> weight;
    };
    static Axis makeAxis(int src, int dst);
    template <class T>
    void runImpl(const T* src, size_t stride, int pixelStep, int channels, int firstRow, int y0, int y1, float* out) const;

    int srcW_, srcH_, dstW_, dstH_;
    Axis x_, y_;
};

// Scales an 8-bit image as a whole.
std::vector<uint8_t> scaleImage(const uint8_t* src, size_t stride, int w, int h, int channels, int dstW, int dstH);

// Makes the opaque RGB image that the AI reads. Colours hidden under transparent
// pixels are replaced by their neighbours, so they cannot leave dark outlines.
std::vector<uint8_t> makeAiInput(const uint8_t* rgba, size_t stride, int w, int h, bool hasAlpha, int aiW, int aiH);

// Puts a finished tile into the 4x result. `tile` holds the 4x pixels of `area`, which
// is `rect` grown by kTileBlend. Towards tiles on the left and above, which are already
// in place, it fades in, so that no edge can be seen where they meet.
void blendTile(uint8_t* result, int aiW, int aiH, const TileRect& rect, const TileRect& area, const uint8_t* tile);

struct ComposeSetup {
    const uint8_t* aiResult = nullptr;   // RGB, 4 * aiW by 4 * aiH
    const uint8_t* aiInput = nullptr;    // RGB, aiW by aiH
    int aiW = 0, aiH = 0;
    int srcW = 0, srcH = 0;              // original
    int outW = 0, outH = 0;
    bool hasAlpha = false;               // original has transparency
    bool keepDetail = false;             // the AI read a smaller copy: bring real detail back
};

// Builds the finished image band by band.
class Composer {
public:
    explicit Composer(const ComposeSetup& setup);

    int channels() const { return s_.hasAlpha ? 4 : 3; }
    bool needsOriginal() const { return s_.hasAlpha || s_.keepDetail; }
    // Original rows [first, last) needed for the output rows [y0, y1).
    std::pair<int, int> originalRows(int y0, int y1) const;
    // `original` is RGBA and points at row `firstRow`; it may be null when needsOriginal() is false.
    void compose(int y0, int y1, const uint8_t* original, size_t stride, int firstRow, uint8_t* out) const;

private:
    ComposeSetup s_;
    Scaler fromAi_, fromInput_, fromOriginal_;
    void addDrift(int a, int b, std::vector<float>& ai) const;

    std::vector<float> aiLow_;           // the AI result seen at the AI input size
    std::vector<float> drift_;           // how far the AI moved the colours of whole areas
};

}  // namespace sl
