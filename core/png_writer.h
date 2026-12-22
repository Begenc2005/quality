// Writes a PNG row by row, compressing on several threads, so that a result of
// any size can be saved without holding it in memory.
#pragma once
#include <cstdint>
#include <cstdio>
#include <vector>

namespace sl {

class PngWriter {
public:
    // Takes ownership of `file`, which must be open for binary writing (may be null).
    PngWriter(std::FILE* file, int width, int height, int channels);
    ~PngWriter();
    PngWriter(const PngWriter&) = delete;
    PngWriter& operator=(const PngWriter&) = delete;

    bool rows(const uint8_t* data, size_t stride, int count);
    // Must be called once at the end. False means that the disk is full or the file cannot be written.
    bool finish();

private:
    void chunk(const char* type, const uint8_t* data, size_t size);
    void flush(bool last);

    std::FILE* file_;
    int width_, height_, channels_;
    size_t rowLength_;
    size_t rowsPerBlock_;
    std::vector<uint8_t> pending_;       // filtered rows, each with its filter byte
    std::vector<uint8_t> previous_;
    size_t pendingRows_ = 0;
    int written_ = 0;
    uint32_t adler_ = 1;
    bool headerDone_ = false;
    bool ok_ = true;
};

bool writePng(std::FILE* file, const uint8_t* data, size_t stride, int width, int height, int channels);

}  // namespace sl
