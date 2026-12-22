#include "png_writer.h"

#include <zlib.h>

#include <algorithm>
#include <cstdlib>
#include <cstring>
#include <thread>

#include "parallel.h"

namespace sl {
namespace {

void put32(uint8_t* p, uint32_t v) {
    p[0] = static_cast<uint8_t>(v >> 24);
    p[1] = static_cast<uint8_t>(v >> 16);
    p[2] = static_cast<uint8_t>(v >> 8);
    p[3] = static_cast<uint8_t>(v);
}

// Tries the filters that help photographs and keeps the one with the smallest sum.
void filterRow(const uint8_t* row, const uint8_t* up, size_t length, int bpp, uint8_t* out, std::vector<uint8_t>& scratch) {
    scratch.resize(length * 3);
    uint8_t* sub = scratch.data();
    uint8_t* upward = sub + length;
    uint8_t* paeth = upward + length;
    uint32_t sums[3] = {};
    for (size_t i = 0; i < length; ++i) {
        const int a = i >= static_cast<size_t>(bpp) ? row[i - bpp] : 0;
        const int b = up[i];
        const int c = i >= static_cast<size_t>(bpp) ? up[i - bpp] : 0;
        const int p = a + b - c;
        const int pa = std::abs(p - a), pb = std::abs(p - b), pc = std::abs(p - c);
        const int best = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        sub[i] = static_cast<uint8_t>(row[i] - a);
        upward[i] = static_cast<uint8_t>(row[i] - b);
        paeth[i] = static_cast<uint8_t>(row[i] - best);
        sums[0] += static_cast<uint32_t>(std::abs(static_cast<int8_t>(sub[i])));
        sums[1] += static_cast<uint32_t>(std::abs(static_cast<int8_t>(upward[i])));
        sums[2] += static_cast<uint32_t>(std::abs(static_cast<int8_t>(paeth[i])));
    }
    const int pick = static_cast<int>(std::min_element(sums, sums + 3) - sums);
    static const uint8_t types[3] = {1, 2, 4};
    out[0] = types[pick];
    std::memcpy(out + 1, scratch.data() + length * static_cast<size_t>(pick), length);
}

struct Block {
    std::vector<uint8_t> data;
    uint32_t adler = 1;
    size_t length = 0;
};

}  // namespace

PngWriter::PngWriter(std::FILE* file, int width, int height, int channels)
    : file_(file), width_(width), height_(height), channels_(channels), rowLength_(static_cast<size_t>(width) * channels) {
    if (!file_) { ok_ = false; return; }
    std::setvbuf(file_, nullptr, _IOFBF, 1 << 18);
    rowsPerBlock_ = std::max<size_t>(8, (size_t{1} << 19) / (rowLength_ + 1) + 1);
    previous_.assign(rowLength_, 0);
    static const uint8_t signature[8] = {0x89, 'P', 'N', 'G', '\r', '\n', 0x1A, '\n'};
    ok_ = std::fwrite(signature, 1, 8, file_) == 8;
    uint8_t header[13];
    put32(header, static_cast<uint32_t>(width));
    put32(header + 4, static_cast<uint32_t>(height));
    header[8] = 8;
    header[9] = channels == 4 ? 6 : channels == 3 ? 2 : 0;
    header[10] = header[11] = header[12] = 0;
    chunk("IHDR", header, sizeof header);
    const uint8_t intent = 0;
    chunk("sRGB", &intent, 1);
}

PngWriter::~PngWriter() {
    if (file_) std::fclose(file_);
}

void PngWriter::chunk(const char* type, const uint8_t* data, size_t size) {
    if (!ok_) return;
    uint8_t head[8];
    put32(head, static_cast<uint32_t>(size));
    std::memcpy(head + 4, type, 4);
    uLong crc = crc32(0, head + 4, 4);
    if (size) crc = crc32(crc, data, static_cast<uInt>(size));
    uint8_t tail[4];
    put32(tail, static_cast<uint32_t>(crc));
    ok_ = std::fwrite(head, 1, 8, file_) == 8 && (size == 0 || std::fwrite(data, 1, size, file_) == size) &&
          std::fwrite(tail, 1, 4, file_) == 4;
}

bool PngWriter::rows(const uint8_t* data, size_t stride, int count) {
    // Filter and compress in groups of blocks, one block per thread.
    const size_t group = rowsPerBlock_ * static_cast<size_t>(workerCount());
    std::vector<uint8_t> scratch;
    for (int y = 0; y < count && ok_; ++y) {
        const uint8_t* row = data + stride * static_cast<size_t>(y);
        if (pending_.empty()) pending_.resize(group * (rowLength_ + 1));
        filterRow(row, previous_.data(), rowLength_, channels_, pending_.data() + pendingRows_ * (rowLength_ + 1), scratch);
        std::memcpy(previous_.data(), row, rowLength_);
        ++pendingRows_;
        ++written_;
        if (pendingRows_ == group) flush(false);
    }
    return ok_;
}

void PngWriter::flush(bool last) {
    const size_t length = rowLength_ + 1;
    const size_t blocks = std::max<size_t>(1, (pendingRows_ + rowsPerBlock_ - 1) / rowsPerBlock_);
    std::vector<Block> out(blocks);
    auto compress = [&](size_t index) {
        const size_t firstRow = index * rowsPerBlock_;
        const size_t rowCount = std::min(rowsPerBlock_, pendingRows_ - std::min(pendingRows_, firstRow));
        Block& block = out[index];
        block.length = rowCount * length;
        uint8_t* source = pending_.empty() ? nullptr : pending_.data() + firstRow * length;
        z_stream z{};
        deflateInit2(&z, 3, Z_DEFLATED, -15, 8, Z_FILTERED);
        block.data.resize(deflateBound(&z, static_cast<uLong>(block.length)) + 64);
        z.next_in = source;
        z.avail_in = static_cast<uInt>(block.length);
        z.next_out = block.data.data();
        z.avail_out = static_cast<uInt>(block.data.size());
        deflate(&z, last && index + 1 == blocks ? Z_FINISH : Z_SYNC_FLUSH);
        block.data.resize(z.total_out);
        deflateEnd(&z);
        block.adler = static_cast<uint32_t>(adler32(1, source, static_cast<uInt>(block.length)));
    };
    std::vector<std::thread> threads;
    for (size_t i = 1; i < blocks; ++i) threads.emplace_back(compress, i);
    compress(0);
    for (auto& t : threads) t.join();

    for (size_t i = 0; i < blocks; ++i) {
        std::vector<uint8_t>& data = out[i].data;
        if (!headerDone_) {
            const uint8_t zlibHeader[2] = {0x78, 0x5E};
            data.insert(data.begin(), zlibHeader, zlibHeader + 2);
            headerDone_ = true;
        }
        if (out[i].length) adler_ = static_cast<uint32_t>(adler32_combine(adler_, out[i].adler, static_cast<z_off_t>(out[i].length)));
        if (last && i + 1 == blocks) {
            uint8_t tail[4];
            put32(tail, adler_);
            data.insert(data.end(), tail, tail + 4);
        }
        chunk("IDAT", data.data(), data.size());
    }
    pendingRows_ = 0;
}

bool PngWriter::finish() {
    if (!file_) return false;
    if (ok_) flush(true);
    chunk("IEND", nullptr, 0);
    ok_ = ok_ && written_ == height_ && std::fflush(file_) == 0;
    ok_ = std::fclose(file_) == 0 && ok_;
    file_ = nullptr;
    return ok_;
}

bool writePng(std::FILE* file, const uint8_t* data, size_t stride, int width, int height, int channels) {
    PngWriter png(file, width, height, channels);
    png.rows(data, stride, height);
    return png.finish();
}

}  // namespace sl
