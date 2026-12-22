// Reading and writing pictures with the Windows Imaging Component, and WebP with libwebp.
#pragma once
#include <cstdint>
#include <vector>

#include "util.h"

struct Picture {
    int width = 0, height = 0;
    bool alpha = false;                  // some pixel really is transparent
    std::vector<uint8_t> rgba;           // upright, sRGB, straight alpha
    size_t stride() const { return static_cast<size_t>(width) * 4; }
};

struct PictureSize { int width = 0, height = 0; };   // upright

/// Size without decoding. Throws unsupported_file or damaged_file.
PictureSize probePicture(const fs::path& file);
/// Reads a picture. With `limit`, the longer side becomes at most that long and memory use stays small.
Picture readPicture(const fs::path& file, int limit = 0);
/// Part of a picture as it is, then scaled so that its longer side is at most `limit`.
Picture cutPicture(const Picture& from, int x, int y, int w, int h, int limit);
Picture shrinkPicture(const Picture& from, int limit);

void writeJpeg(const fs::path& file, const Picture& picture, int quality);     // white behind transparency
void writeWebp(const fs::path& file, const Picture& picture, int quality);
void writePngFile(const fs::path& file, const Picture& picture);
/// PNG with alpha, or JPG: whichever suits the picture. For previews.
void writePreview(const fs::path& file, const Picture& picture);
