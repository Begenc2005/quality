#include "pixels.h"

#include <algorithm>
#include <cmath>
#include <cstring>

#include "parallel.h"
#include "plan.h"

namespace sl {
namespace {

float lanczos3(float x) {
    x = std::fabs(x);
    if (x < 1e-5f) return 1.f;
    if (x >= 3.f) return 0.f;
    const float p = 3.14159265358979f * x;
    return 3.f * std::sin(p) * std::sin(p / 3.f) / (p * p);
}

/// Running average over `lines` lines of `length` pixels with three channels each.
void smear(std::vector<float>& data, int length, int lines, int step, int nextLine, int radius) {
    std::vector<float> line(static_cast<size_t>(length));
    for (int l = 0; l < lines; ++l)
        for (int c = 0; c < 3; ++c) {
            float* p = data.data() + static_cast<size_t>(l) * nextLine + c;
            for (int i = 0; i < length; ++i) line[static_cast<size_t>(i)] = p[static_cast<size_t>(i) * step];
            double sum = 0;
            for (int i = -radius; i <= radius; ++i) sum += line[static_cast<size_t>(std::clamp(i, 0, length - 1))];
            for (int i = 0; i < length; ++i) {
                p[static_cast<size_t>(i) * step] = static_cast<float>(sum / (2 * radius + 1));
                sum += line[static_cast<size_t>(std::clamp(i + radius + 1, 0, length - 1))] - line[static_cast<size_t>(std::clamp(i - radius, 0, length - 1))];
            }
        }
}

inline uint8_t toByte(float v) { return static_cast<uint8_t>(std::clamp(v + 0.5f, 0.f, 255.f)); }

template <int C, class T>
void horizontal(const T* row, int step, const int* start, const float* weight, int taps, int width, float* out) {
    for (int x = 0; x < width; ++x) {
        const T* p = row + static_cast<size_t>(start[x]) * step;
        const float* w = weight + static_cast<size_t>(x) * taps;
        float sum[C] = {};
        for (int t = 0; t < taps; ++t, p += step)
            for (int c = 0; c < C; ++c) sum[c] += w[t] * static_cast<float>(p[c]);
        for (int c = 0; c < C; ++c) *out++ = sum[c];
    }
}

}  // namespace

Scaler::Axis Scaler::makeAxis(int src, int dst) {
    Axis a;
    const double ratio = static_cast<double>(src) / dst;
    const double widen = std::max(1.0, ratio);
    const double reach = 3.0 * widen;
    a.taps = std::min(src, static_cast<int>(std::ceil(reach * 2)) + 1);
    a.start.resize(static_cast<size_t>(dst));
    a.weight.resize(static_cast<size_t>(dst) * a.taps);
    std::vector<float> raw(static_cast<size_t>(a.taps));
    for (int i = 0; i < dst; ++i) {
        const double center = (i + 0.5) * ratio - 0.5;
        const int natural = static_cast<int>(std::ceil(center - reach));
        const int first = std::clamp(natural, 0, src - a.taps);
        std::fill(raw.begin(), raw.end(), 0.f);
        float sum = 0;
        // Samples outside the image repeat the edge pixel, so add their weight to it.
        for (int k = natural; k <= static_cast<int>(std::floor(center + reach)); ++k) {
            const float w = lanczos3(static_cast<float>((k - center) / widen));
            const int at = std::clamp(std::clamp(k, 0, src - 1) - first, 0, a.taps - 1);
            raw[static_cast<size_t>(at)] += w;
            sum += w;
        }
        a.start[static_cast<size_t>(i)] = first;
        for (int t = 0; t < a.taps; ++t)
            a.weight[static_cast<size_t>(i) * a.taps + t] = raw[static_cast<size_t>(t)] / sum;
    }
    return a;
}

Scaler::Scaler(int srcW, int srcH, int dstW, int dstH)
    : srcW_(srcW), srcH_(srcH), dstW_(dstW), dstH_(dstH), x_(makeAxis(srcW, dstW)), y_(makeAxis(srcH, dstH)) {}

std::pair<int, int> Scaler::sourceRows(int y0, int y1) const {
    return {y_.start[static_cast<size_t>(y0)], y_.start[static_cast<size_t>(y1 - 1)] + y_.taps};
}

template <class T>
void Scaler::runImpl(const T* src, size_t stride, int step, int channels, int firstRow, int y0, int y1, float* out) const {
    const auto [from, to] = sourceRows(y0, y1);
    const size_t rowLength = static_cast<size_t>(dstW_) * channels;
    std::vector<float> rows(rowLength * static_cast<size_t>(to - from));
    parallelFor(from, to, [&](int a, int b) {
        for (int y = a; y < b; ++y) {
            const T* row = src + static_cast<size_t>(y - firstRow) * stride;
            float* target = rows.data() + rowLength * static_cast<size_t>(y - from);
            switch (channels) {
                case 1: horizontal<1>(row, step, x_.start.data(), x_.weight.data(), x_.taps, dstW_, target); break;
                case 3: horizontal<3>(row, step, x_.start.data(), x_.weight.data(), x_.taps, dstW_, target); break;
                default: horizontal<4>(row, step, x_.start.data(), x_.weight.data(), x_.taps, dstW_, target); break;
            }
        }
    });
    parallelFor(y0, y1, [&](int a, int b) {
        for (int y = a; y < b; ++y) {
            float* target = out + rowLength * static_cast<size_t>(y - y0);
            std::fill(target, target + rowLength, 0.f);
            const float* weight = y_.weight.data() + static_cast<size_t>(y) * y_.taps;
            const int first = y_.start[static_cast<size_t>(y)];
            for (int t = 0; t < y_.taps; ++t) {
                const float w = weight[t];
                if (w == 0.f) continue;
                const float* row = rows.data() + rowLength * static_cast<size_t>(first + t - from);
                for (size_t i = 0; i < rowLength; ++i) target[i] += w * row[i];
            }
        }
    });
}

void Scaler::run(const uint8_t* src, size_t stride, int step, int channels, int firstRow, int y0, int y1, float* out) const {
    runImpl(src, stride, step, channels, firstRow, y0, y1, out);
}

void Scaler::run(const float* src, int channels, int firstRow, int y0, int y1, float* out) const {
    runImpl(src, static_cast<size_t>(srcW_) * channels, channels, channels, firstRow, y0, y1, out);
}

std::vector<uint8_t> scaleImage(const uint8_t* src, size_t stride, int w, int h, int channels, int dstW, int dstH) {
    std::vector<uint8_t> out(static_cast<size_t>(dstW) * dstH * channels);
    const size_t length = static_cast<size_t>(dstW) * channels;
    if (w == dstW && h == dstH) {
        for (int y = 0; y < h; ++y) std::memcpy(out.data() + length * y, src + stride * y, length);
        return out;
    }
    Scaler scaler(w, h, dstW, dstH);
    std::vector<float> band(length * 64);
    for (int y = 0; y < dstH; y += 64) {
        const int end = std::min(dstH, y + 64);
        scaler.run(src, stride, channels, channels, 0, y, end, band.data());
        const size_t n = length * static_cast<size_t>(end - y);
        uint8_t* target = out.data() + length * static_cast<size_t>(y);
        for (size_t i = 0; i < n; ++i) target[i] = toByte(band[i]);
    }
    return out;
}

std::vector<uint8_t> makeAiInput(const uint8_t* rgba, size_t stride, int w, int h, bool hasAlpha, int aiW, int aiH) {
    const size_t count = static_cast<size_t>(aiW) * aiH;
    std::vector<uint8_t> out(count * 3);
    if (!hasAlpha) {
        Scaler scaler(w, h, aiW, aiH);
        const bool same = w == aiW && h == aiH;
        std::vector<float> band(static_cast<size_t>(aiW) * 3 * 64);
        for (int y = 0; y < aiH; y += 64) {
            const int end = std::min(aiH, y + 64);
            uint8_t* target = out.data() + static_cast<size_t>(y) * aiW * 3;
            if (same) {
                for (int row = y; row < end; ++row)
                    for (int x = 0; x < aiW; ++x, target += 3) std::memcpy(target, rgba + stride * row + static_cast<size_t>(x) * 4, 3);
                continue;
            }
            scaler.run(rgba, stride, 4, 3, 0, y, end, band.data());
            const size_t n = static_cast<size_t>(aiW) * 3 * static_cast<size_t>(end - y);
            for (size_t i = 0; i < n; ++i) target[i] = toByte(band[i]);
        }
        return out;
    }

    // Weight colours by their opacity while scaling.
    std::vector<float> color(count * 4);
    {
        Scaler scaler(w, h, aiW, aiH);
        for (int y = 0; y < aiH; y += 64) {
            const int end = std::min(aiH, y + 64);
            const auto [first, last] = scaler.sourceRows(y, end);
            std::vector<float> rows(static_cast<size_t>(w) * 4 * static_cast<size_t>(last - first));
            for (int row = first; row < last; ++row) {
                const uint8_t* p = rgba + stride * static_cast<size_t>(row);
                float* q = rows.data() + static_cast<size_t>(w) * 4 * static_cast<size_t>(row - first);
                for (int x = 0; x < w; ++x, p += 4, q += 4) {
                    const float a = p[3] / 255.f;
                    q[0] = p[0] * a; q[1] = p[1] * a; q[2] = p[2] * a; q[3] = a;
                }
            }
            scaler.run(rows.data(), 4, first, y, end, color.data() + static_cast<size_t>(y) * aiW * 4);
        }
    }
    std::vector<uint8_t> known(count);
    double mean[3] = {}, total = 0;
    for (size_t i = 0; i < count; ++i) {
        float* c = &color[i * 4];
        if (c[3] > 0.03f) {
            known[i] = 1;
            for (int k = 0; k < 3; ++k) {
                c[k] = std::clamp(c[k] / c[3], 0.f, 255.f);
                mean[k] += c[k];
            }
            total += 1;
        }
    }
    for (double& m : mean) m = total > 0 ? m / total : 255;
    // Spread edge colours outwards over the transparent area.
    std::vector<size_t> ring;
    for (int pass = 0; pass < 32; ++pass) {
        ring.clear();
        for (int y = 0; y < aiH; ++y)
            for (int x = 0; x < aiW; ++x) {
                const size_t i = static_cast<size_t>(y) * aiW + x;
                if (known[i]) continue;
                float sum[3] = {}, n = 0;
                for (int dy = -1; dy <= 1; ++dy)
                    for (int dx = -1; dx <= 1; ++dx) {
                        const int xx = x + dx, yy = y + dy;
                        if (xx < 0 || yy < 0 || xx >= aiW || yy >= aiH) continue;
                        const size_t j = static_cast<size_t>(yy) * aiW + xx;
                        if (known[j] != 1) continue;
                        for (int k = 0; k < 3; ++k) sum[k] += color[j * 4 + k];
                        n += 1;
                    }
                if (n > 0) {
                    for (int k = 0; k < 3; ++k) color[i * 4 + k] = sum[k] / n;
                    ring.push_back(i);
                }
            }
        if (ring.empty()) break;
        for (size_t i : ring) known[i] = 1;
    }
    for (size_t i = 0; i < count; ++i)
        for (int k = 0; k < 3; ++k) out[i * 3 + k] = toByte(known[i] ? color[i * 4 + k] : static_cast<float>(mean[k]));
    return out;
}

void blendTile(uint8_t* result, int aiW, int aiH, const TileRect& rect, const TileRect& area, const uint8_t* tile) {
    (void)aiH;
    constexpr int k = kModelScale;
    const int w = area.w * k, h = area.h * k;
    // Opacity along one axis: 0 at the outer edge of the shared strip, 1 at its inner edge.
    auto ramp = [](int size, int shared) {
        std::vector<int> r(static_cast<size_t>(size), 256);
        for (int i = 0; i < std::min(size, shared); ++i) r[static_cast<size_t>(i)] = (2 * i + 1) * 128 / shared;
        return r;
    };
    const auto fadeX = ramp(w, rect.x > area.x ? 2 * (rect.x - area.x) * k : 0);
    const auto fadeY = ramp(h, rect.y > area.y ? 2 * (rect.y - area.y) * k : 0);
    for (int y = 0; y < h; ++y) {
        uint8_t* q = result + (static_cast<size_t>(area.y * k + y) * aiW * k + static_cast<size_t>(area.x) * k) * 3;
        const uint8_t* p = tile + static_cast<size_t>(y) * w * 3;
        for (int x = 0; x < w; ++x, p += 3, q += 3) {
            const int f = fadeX[static_cast<size_t>(x)] * fadeY[static_cast<size_t>(y)] >> 8;
            for (int c = 0; c < 3; ++c) q[c] = static_cast<uint8_t>((q[c] * (256 - f) + p[c] * f + 128) >> 8);
        }
    }
}

Composer::Composer(const ComposeSetup& setup)
    : s_(setup),
      fromAi_(setup.aiW * kModelScale, setup.aiH * kModelScale, setup.outW, setup.outH),
      fromInput_(setup.aiW, setup.aiH, setup.outW, setup.outH),
      fromOriginal_(setup.srcW, setup.srcH, setup.outW, setup.outH) {
    s_.keepDetail = s_.keepDetail && !s_.hasAlpha;
    {
        Scaler down(s_.aiW * kModelScale, s_.aiH * kModelScale, s_.aiW, s_.aiH);
        aiLow_.resize(static_cast<size_t>(s_.aiW) * s_.aiH * 3);
        for (int y = 0; y < s_.aiH; y += 64) {
            const int end = std::min(s_.aiH, y + 64);
            down.run(s_.aiResult, static_cast<size_t>(s_.aiW) * kModelScale * 3, 3, 3, 0, y, end,
                     aiLow_.data() + static_cast<size_t>(y) * s_.aiW * 3);
        }
    }
    // The models make some areas a little brighter or more colourful. The difference to the
    // original, averaged over a wide area so that no noise comes back, is taken out again.
    drift_.resize(aiLow_.size());
    for (size_t i = 0; i < drift_.size(); ++i) drift_[i] = static_cast<float>(s_.aiInput[i]) - aiLow_[i];
    const int radius = std::clamp(std::min(s_.aiW, s_.aiH) / 14, 3, 24);
    for (int pass = 0; pass < 2; ++pass) {
        smear(drift_, s_.aiW, s_.aiH, 3, s_.aiW * 3, radius);        // along the rows
        smear(drift_, s_.aiH, s_.aiW, s_.aiW * 3, 3, radius);        // along the columns
    }
    if (!s_.keepDetail) aiLow_ = {};
}

void Composer::addDrift(int a, int b, std::vector<float>& ai) const {
    std::vector<float> shift(ai.size());
    const auto [first, last] = fromInput_.sourceRows(a, b);
    (void)last;
    fromInput_.run(drift_.data() + static_cast<size_t>(first) * s_.aiW * 3, 3, first, a, b, shift.data());
    for (size_t i = 0; i < ai.size(); ++i) ai[i] += shift[i];
}

namespace { constexpr int kReach = 3; }

std::pair<int, int> Composer::originalRows(int y0, int y1) const {
    if (!needsOriginal()) return {0, 0};
    return fromOriginal_.sourceRows(std::max(0, y0 - kReach), std::min(s_.outH, y1 + kReach));
}

void Composer::compose(int y0, int y1, const uint8_t* original, size_t stride, int firstRow, uint8_t* out) const {
    const int width = s_.outW;
    const size_t row = static_cast<size_t>(width) * 3;
    // A few extra rows around the band, so that bands join without a trace.
    const int a = s_.keepDetail ? std::max(0, y0 - kReach) : y0;
    const int b = s_.keepDetail ? std::min(s_.outH, y1 + kReach) : y1;
    const int rows = b - a;
    std::vector<float> ai(row * static_cast<size_t>(rows));
    fromAi_.run(s_.aiResult, static_cast<size_t>(s_.aiW) * kModelScale * 3, 3, 3, 0, a, b, ai.data());
    addDrift(a, b, ai);

    if (s_.hasAlpha) {
        std::vector<float> alpha(static_cast<size_t>(width) * static_cast<size_t>(rows));
        fromOriginal_.run(original + 3, stride, 4, 1, firstRow, y0, y1, alpha.data());
        const size_t n = alpha.size();
        for (size_t i = 0; i < n; ++i, out += 4) {
            out[0] = toByte(ai[i * 3]);
            out[1] = toByte(ai[i * 3 + 1]);
            out[2] = toByte(ai[i * 3 + 2]);
            out[3] = toByte(alpha[i]);
        }
        return;
    }
    if (!s_.keepDetail) {
        const size_t n = ai.size();
        for (size_t i = 0; i < n; ++i) out[i] = toByte(ai[i]);
        return;
    }

    // The AI saw a smaller copy. Where the original holds real structure finer than
    // that copy, use it; where the difference is only noise, keep the AI's version.
    std::vector<float> source(ai.size()), low(ai.size()), aiLow(ai.size());
    fromOriginal_.run(original, stride, 4, 3, firstRow, a, b, source.data());
    fromInput_.run(s_.aiInput, static_cast<size_t>(s_.aiW) * 3, 3, 3, 0, a, b, low.data());
    fromInput_.run(aiLow_.data(), 3, 0, a, b, aiLow.data());

    std::vector<float> energy(static_cast<size_t>(width) * static_cast<size_t>(rows));
    for (size_t i = 0; i < energy.size(); ++i) {
        const float r = source[i * 3] - low[i * 3], g = source[i * 3 + 1] - low[i * 3 + 1], bl = source[i * 3 + 2] - low[i * 3 + 2];
        energy[i] = std::fabs(0.299f * r + 0.587f * g + 0.114f * bl);
    }
    std::vector<float> across(energy.size());
    parallelFor(0, rows, [&](int from, int to) {
        for (int y = from; y < to; ++y) {
            const float* e = energy.data() + static_cast<size_t>(y) * width;
            float* t = across.data() + static_cast<size_t>(y) * width;
            for (int x = 0; x < width; ++x) {
                float sum = 0;
                for (int d = -kReach; d <= kReach; ++d) sum += e[std::clamp(x + d, 0, width - 1)];
                t[x] = sum;
            }
        }
    });
    parallelFor(y0, y1, [&](int from, int to) {
        for (int y = from; y < to; ++y) {
            const size_t base = static_cast<size_t>(y - a) * width;
            uint8_t* target = out + row * static_cast<size_t>(y - y0);
            for (int x = 0; x < width; ++x) {
                float sum = 0;
                for (int d = -kReach; d <= kReach; ++d) {
                    const int yy = std::clamp(y + d, a, b - 1) - a;
                    sum += across[static_cast<size_t>(yy) * width + x];
                }
                const float level = sum / ((2 * kReach + 1) * (2 * kReach + 1));
                float t = std::clamp((level - 3.f) / 7.f, 0.f, 1.f);
                t = t * t * (3 - 2 * t) * 0.9f;
                const size_t i = (base + x) * 3;
                for (int c = 0; c < 3; ++c) {
                    const float real = source[i + c] - low[i + c];
                    const float invented = ai[i + c] - aiLow[i + c];
                    *target++ = toByte(ai[i + c] + t * (real - invented));
                }
            }
        }
    });
}

}  // namespace sl
