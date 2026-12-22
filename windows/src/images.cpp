#include "images.h"

#include <wincodec.h>
#include <wrl/client.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <memory>

#include <webp/decode.h>
#include <webp/encode.h>

#include "../../core/pixels.h"
#include "../../core/png_writer.h"

using Microsoft::WRL::ComPtr;

namespace {

/// COM for the thread that calls in. Every worker thread may come here.
struct ComThread {
    ComThread() { ok = SUCCEEDED(CoInitializeEx(nullptr, COINIT_MULTITHREADED)); }
    ~ComThread() { if (ok) CoUninitialize(); }
    bool ok;
};
IWICImagingFactory* factory() {
    thread_local ComThread com;
    thread_local ComPtr<IWICImagingFactory> f;
    if (!f && FAILED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&f)))) throw Trouble("engine_failed");
    return f.Get();
}

struct Mapped {
    HANDLE file = INVALID_HANDLE_VALUE, map = nullptr;
    const uint8_t* data = nullptr;
    size_t size = 0;
    explicit Mapped(const fs::path& path) {
        file = CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, FILE_FLAG_SEQUENTIAL_SCAN, nullptr);
        LARGE_INTEGER n{};
        if (file == INVALID_HANDLE_VALUE || !GetFileSizeEx(file, &n) || n.QuadPart == 0) return;
        map = CreateFileMappingW(file, nullptr, PAGE_READONLY, 0, 0, nullptr);
        if (map) data = static_cast<const uint8_t*>(MapViewOfFile(map, FILE_MAP_READ, 0, 0, 0));
        if (data) size = static_cast<size_t>(n.QuadPart);
    }
    ~Mapped() {
        if (data) UnmapViewOfFile(data);
        if (map) CloseHandle(map);
        if (file != INVALID_HANDLE_VALUE) CloseHandle(file);
    }
    Mapped(const Mapped&) = delete;
    Mapped& operator=(const Mapped&) = delete;
};

enum class Kind { Unknown, Jpeg, Png, Webp, Bmp };
Kind kindOf(const Mapped& m) {
    auto starts = [&](const char* s, size_t n, size_t at = 0) { return m.size >= at + n && !std::memcmp(m.data + at, s, n); };
    if (starts("\xFF\xD8\xFF", 3)) return Kind::Jpeg;
    if (starts("\x89PNG\r\n\x1A\n", 8)) return Kind::Png;
    if (starts("RIFF", 4) && starts("WEBP", 4, 8)) return Kind::Webp;
    if (starts("BM", 2)) return Kind::Bmp;
    return Kind::Unknown;
}

/// Windows shows a cut-off JPG as a picture with a grey end. Walk through its markers to find out.
bool jpegIsComplete(const Mapped& m) {
    size_t i = 2;
    while (i + 4 <= m.size) {
        if (m.data[i] != 0xFF) { ++i; continue; }
        const uint8_t marker = m.data[i + 1];
        if (marker == 0xFF) { ++i; continue; }
        if (marker == 0xD9) return true;
        if (marker == 0x00 || (marker >= 0xD0 && marker <= 0xD8) || marker == 0x01) { i += 2; continue; }
        i += 2 + (static_cast<size_t>(m.data[i + 2]) << 8 | m.data[i + 3]);
        if (marker == 0xDA) while (i + 1 < m.size && !(m.data[i] == 0xFF && m.data[i + 1] != 0 && !(m.data[i + 1] >= 0xD0 && m.data[i + 1] <= 0xD7))) ++i;
    }
    return i + 1 < m.size && m.data[i] == 0xFF && m.data[i + 1] == 0xD9;
}

int orientationOf(IWICBitmapFrameDecode* frame) {
    ComPtr<IWICMetadataQueryReader> reader;
    if (FAILED(frame->GetMetadataQueryReader(&reader))) return 1;
    PROPVARIANT value;
    PropVariantInit(&value);
    int out = 1;
    if (SUCCEEDED(reader->GetMetadataByName(L"System.Photo.Orientation", &value)) && value.vt == VT_UI2) out = value.uiVal;
    PropVariantClear(&value);
    return out >= 1 && out <= 8 ? out : 1;
}

/// Colours of phones and cameras (Display P3, Adobe RGB) are turned into sRGB.
ComPtr<IWICBitmapSource> toSrgb(IWICBitmapFrameDecode* frame, IWICBitmapSource* source) {
    UINT count = 0;
    if (FAILED(frame->GetColorContexts(0, nullptr, &count)) || count == 0) return source;
    std::vector<ComPtr<IWICColorContext>> contexts(count);
    std::vector<IWICColorContext*> raw(count);
    for (UINT i = 0; i < count; ++i) {
        if (FAILED(factory()->CreateColorContext(&contexts[i]))) return source;
        raw[i] = contexts[i].Get();
    }
    if (FAILED(frame->GetColorContexts(count, raw.data(), &count))) return source;
    IWICColorContext* own = nullptr;
    for (UINT i = 0; i < count; ++i) {
        WICColorContextType type = WICColorContextUninitialized;
        if (FAILED(raw[i]->GetType(&type))) continue;
        UINT exif = 1;
        if (type == WICColorContextProfile) { own = raw[i]; break; }
        if (type == WICColorContextExifColorSpace && SUCCEEDED(raw[i]->GetExifColorSpace(&exif)) && exif == 2) own = raw[i];
    }
    if (!own) return source;
    ComPtr<IWICColorContext> srgb;
    ComPtr<IWICColorTransform> transform;
    if (FAILED(factory()->CreateColorContext(&srgb)) || FAILED(srgb->InitializeFromExifColorSpace(1)) ||
        FAILED(factory()->CreateColorTransformer(&transform)) ||
        FAILED(transform->Initialize(source, own, srgb.Get(), GUID_WICPixelFormat32bppBGRA))) return source;
    return transform;
}

void findAlpha(Picture& p) {
    p.alpha = false;
    const size_t n = static_cast<size_t>(p.width) * p.height;
    for (size_t i = 0; i < n; ++i)
        if (p.rgba[i * 4 + 3] < 250) { p.alpha = true; return; }
    for (size_t i = 0; i < n; ++i) p.rgba[i * 4 + 3] = 255;
}

PictureSize fitted(int w, int h, int limit) {
    if (limit <= 0 || std::max(w, h) <= limit) return {w, h};
    const double f = static_cast<double>(limit) / std::max(w, h);
    return {std::max(1, static_cast<int>(std::lround(w * f))), std::max(1, static_cast<int>(std::lround(h * f)))};
}

Picture readWebp(const Mapped& m, int limit) {
    WebPBitstreamFeatures features;
    if (WebPGetFeatures(m.data, m.size, &features) != VP8_STATUS_OK) throw Trouble("damaged_file");
    if (features.has_animation) throw Trouble("unsupported_file");
    WebPDecoderConfig config;
    if (!WebPInitDecoderConfig(&config)) throw Trouble("engine_failed");
    const PictureSize size = fitted(features.width, features.height, limit);
    Picture p;
    p.width = size.width;
    p.height = size.height;
    p.rgba.resize(p.stride() * p.height);
    config.options.use_threads = 1;
    if (size.width != features.width) { config.options.use_scaling = 1; config.options.scaled_width = size.width; config.options.scaled_height = size.height; }
    config.output.colorspace = MODE_RGBA;
    config.output.is_external_memory = 1;
    config.output.u.RGBA.rgba = p.rgba.data();
    config.output.u.RGBA.stride = static_cast<int>(p.stride());
    config.output.u.RGBA.size = p.rgba.size();
    if (WebPDecode(m.data, m.size, &config) != VP8_STATUS_OK) throw Trouble("damaged_file");
    findAlpha(p);
    return p;
}

ComPtr<IWICBitmapFrameDecode> openFrame(const fs::path& file) {
    ComPtr<IWICBitmapDecoder> decoder;
    ComPtr<IWICBitmapFrameDecode> frame;
    if (FAILED(factory()->CreateDecoderFromFilename(file.c_str(), nullptr, GENERIC_READ, WICDecodeMetadataCacheOnDemand, &decoder)) ||
        FAILED(decoder->GetFrame(0, &frame))) throw Trouble("damaged_file");
    return frame;
}

FILE* openForWriting(const fs::path& file) {
    FILE* f = nullptr;
    if (_wfopen_s(&f, file.c_str(), L"wb") != 0 || !f) throw writeTrouble(GetLastError());
    return f;
}
Trouble writeTroubleOf(HRESULT hr) {
    return writeTrouble(HRESULT_FACILITY(hr) == FACILITY_WIN32 ? static_cast<DWORD>(HRESULT_CODE(hr)) : (hr == STG_E_MEDIUMFULL ? ERROR_DISK_FULL : 0u));
}

}  // namespace

PictureSize probePicture(const fs::path& file) {
    const Mapped m(file);
    const Kind kind = kindOf(m);
    if (kind == Kind::Unknown) throw Trouble("unsupported_file");
    if (kind == Kind::Webp) {
        int w = 0, h = 0;
        if (!WebPGetInfo(m.data, m.size, &w, &h)) throw Trouble("damaged_file");
        return {w, h};
    }
    if (kind == Kind::Jpeg && !jpegIsComplete(m)) throw Trouble("damaged_file");
    auto frame = openFrame(file);
    UINT w = 0, h = 0;
    if (FAILED(frame->GetSize(&w, &h)) || !w || !h) throw Trouble("damaged_file");
    if (orientationOf(frame.Get()) >= 5) std::swap(w, h);
    return {static_cast<int>(w), static_cast<int>(h)};
}

Picture readPicture(const fs::path& file, int limit) {
    try {
        const Mapped m(file);
        const Kind kind = kindOf(m);
        if (kind == Kind::Unknown) throw Trouble("unsupported_file");
        if (kind == Kind::Webp) return readWebp(m, limit);

        auto frame = openFrame(file);
        const int turn = orientationOf(frame.Get());
        UINT rw = 0, rh = 0;
        if (FAILED(frame->GetSize(&rw, &rh)) || !rw || !rh) throw Trouble("damaged_file");
        const PictureSize raw = fitted(static_cast<int>(rw), static_cast<int>(rh), limit);

        ComPtr<IWICBitmapSource> source = frame;
        if (raw.width != static_cast<int>(rw) || raw.height != static_cast<int>(rh)) {
            // The JPG decoder does most of this reduction itself, which saves time and memory.
            ComPtr<IWICBitmapScaler> scaler;
            if (FAILED(factory()->CreateBitmapScaler(&scaler)) ||
                FAILED(scaler->Initialize(source.Get(), static_cast<UINT>(raw.width), static_cast<UINT>(raw.height), WICBitmapInterpolationModeFant))) throw Trouble("damaged_file");
            source = scaler;
        }
        ComPtr<IWICFormatConverter> converter;
        if (FAILED(factory()->CreateFormatConverter(&converter)) ||
            FAILED(converter->Initialize(source.Get(), GUID_WICPixelFormat32bppBGRA, WICBitmapDitherTypeNone, nullptr, 0, WICBitmapPaletteTypeCustom))) throw Trouble("damaged_file");
        source = toSrgb(frame.Get(), converter.Get());

        Picture p;
        const bool sideways = turn >= 5;
        p.width = sideways ? raw.height : raw.width;
        p.height = sideways ? raw.width : raw.height;
        p.rgba.resize(p.stride() * p.height);
        // Band by band straight into the upright picture: one copy in memory, also for turned photos.
        constexpr int kBand = 64;
        std::vector<uint8_t> band(static_cast<size_t>(raw.width) * 4 * kBand);
        const int W = raw.width, H = raw.height;
        for (int y = 0; y < H; y += kBand) {
            const WICRect area{0, y, W, std::min(kBand, H - y)};
            if (FAILED(source->CopyPixels(&area, static_cast<UINT>(W * 4), static_cast<UINT>(band.size()), band.data()))) throw Trouble("damaged_file");
            for (int r = 0; r < area.Height; ++r) {
                const uint8_t* q = band.data() + static_cast<size_t>(r) * W * 4;
                const int v = y + r;
                // Start and step of this stored row inside the upright picture.
                ptrdiff_t x0 = 0, y0 = 0, dx = 0, dy = 0;
                switch (turn) {
                    case 2: x0 = W - 1; y0 = v; dx = -1; break;
                    case 3: x0 = W - 1; y0 = H - 1 - v; dx = -1; break;
                    case 4: x0 = 0; y0 = H - 1 - v; dx = 1; break;
                    case 5: x0 = v; y0 = 0; dy = 1; break;
                    case 6: x0 = H - 1 - v; y0 = 0; dy = 1; break;
                    case 7: x0 = H - 1 - v; y0 = W - 1; dy = -1; break;
                    case 8: x0 = v; y0 = W - 1; dy = -1; break;
                    default: x0 = 0; y0 = v; dx = 1; break;
                }
                uint8_t* t = p.rgba.data() + (y0 * p.width + x0) * 4;
                const ptrdiff_t step = (dy * p.width + dx) * 4;
                for (int x = 0; x < W; ++x, q += 4, t += step) { t[0] = q[2]; t[1] = q[1]; t[2] = q[0]; t[3] = q[3]; }
            }
        }
        if (kind == Kind::Png) findAlpha(p);
        else for (size_t i = 3; i < p.rgba.size(); i += 4) p.rgba[i] = 255;
        return p;
    } catch (const std::bad_alloc&) {
        throw Trouble("out_of_memory");
    }
}

Picture shrinkPicture(const Picture& from, int limit) {
    const PictureSize size = fitted(from.width, from.height, limit);
    if (size.width == from.width && size.height == from.height) return from;
    Picture p;
    p.width = size.width;
    p.height = size.height;
    p.alpha = from.alpha;
    p.rgba = sl::scaleImage(from.rgba.data(), from.stride(), from.width, from.height, 4, size.width, size.height);
    return p;
}

Picture cutPicture(const Picture& from, int x, int y, int w, int h, int limit) {
    Picture part;
    part.width = w;
    part.height = h;
    part.alpha = from.alpha;
    part.rgba.resize(part.stride() * h);
    for (int r = 0; r < h; ++r)
        std::memcpy(part.rgba.data() + part.stride() * r, from.rgba.data() + from.stride() * (y + r) + static_cast<size_t>(x) * 4, part.stride());
    return shrinkPicture(part, limit);
}

void writePngFile(const fs::path& file, const Picture& p) {
    if (p.alpha) {
        if (!sl::writePng(openForWriting(file), p.rgba.data(), p.stride(), p.width, p.height, 4)) throw writeTrouble(ERROR_DISK_FULL);
        return;
    }
    sl::PngWriter png(openForWriting(file), p.width, p.height, 3);
    std::vector<uint8_t> row(static_cast<size_t>(p.width) * 3);
    for (int y = 0; y < p.height; ++y) {
        const uint8_t* q = p.rgba.data() + p.stride() * y;
        for (int x = 0; x < p.width; ++x) std::memcpy(&row[static_cast<size_t>(x) * 3], q + static_cast<size_t>(x) * 4, 3);
        png.rows(row.data(), row.size(), 1);
    }
    if (!png.finish()) throw writeTrouble(ERROR_DISK_FULL);
}

void writeJpeg(const fs::path& file, const Picture& p, int quality) {
    if (std::max(p.width, p.height) > 65500) throw Trouble("cannot_write");
    ComPtr<IWICStream> stream;
    ComPtr<IWICBitmapEncoder> encoder;
    ComPtr<IWICBitmapFrameEncode> frame;
    ComPtr<IPropertyBag2> options;
    HRESULT hr = factory()->CreateStream(&stream);
    if (SUCCEEDED(hr)) hr = stream->InitializeFromFilename(file.c_str(), GENERIC_WRITE);
    if (SUCCEEDED(hr)) hr = factory()->CreateEncoder(GUID_ContainerFormatJpeg, nullptr, &encoder);
    if (SUCCEEDED(hr)) hr = encoder->Initialize(stream.Get(), WICBitmapEncoderNoCache);
    if (SUCCEEDED(hr)) hr = encoder->CreateNewFrame(&frame, &options);
    if (SUCCEEDED(hr)) {
        PROPBAG2 names[2]{};
        wchar_t qualityName[] = L"ImageQuality", samplingName[] = L"JpegYCrCbSubsampling";
        names[0].pstrName = qualityName;
        names[1].pstrName = samplingName;
        VARIANT values[2];
        VariantInit(&values[0]);
        VariantInit(&values[1]);
        values[0].vt = VT_R4;
        values[0].fltVal = static_cast<float>(quality) / 100.f;
        values[1].vt = VT_UI1;
        values[1].bVal = static_cast<BYTE>(quality >= 88 ? WICJpegYCrCbSubsampling444 : WICJpegYCrCbSubsampling420);
        options->Write(2, names, values);
        hr = frame->Initialize(options.Get());
    }
    if (SUCCEEDED(hr)) hr = frame->SetSize(static_cast<UINT>(p.width), static_cast<UINT>(p.height));
    WICPixelFormatGUID format = GUID_WICPixelFormat24bppBGR;
    if (SUCCEEDED(hr)) hr = frame->SetPixelFormat(&format);
    const UINT stride = static_cast<UINT>((p.width * 3 + 3) & ~3);
    constexpr int kBand = 64;
    std::vector<uint8_t> band(static_cast<size_t>(stride) * kBand);
    for (int y = 0; y < p.height && SUCCEEDED(hr); y += kBand) {
        const int rows = std::min(kBand, p.height - y);
        for (int r = 0; r < rows; ++r) {
            const uint8_t* q = p.rgba.data() + p.stride() * (y + r);
            uint8_t* t = band.data() + static_cast<size_t>(stride) * r;
            for (int x = 0; x < p.width; ++x, q += 4, t += 3) {
                const int a = q[3];
                t[0] = static_cast<uint8_t>((q[2] * a + 255 * (255 - a) + 127) / 255);
                t[1] = static_cast<uint8_t>((q[1] * a + 255 * (255 - a) + 127) / 255);
                t[2] = static_cast<uint8_t>((q[0] * a + 255 * (255 - a) + 127) / 255);
            }
        }
        hr = frame->WritePixels(static_cast<UINT>(rows), stride, stride * static_cast<UINT>(rows), band.data());
    }
    if (SUCCEEDED(hr)) hr = frame->Commit();
    if (SUCCEEDED(hr)) hr = encoder->Commit();
    if (FAILED(hr)) throw writeTroubleOf(hr);
}

void writeWebp(const fs::path& file, const Picture& p, int quality) {
    if (std::max(p.width, p.height) > WEBP_MAX_DIMENSION) throw Trouble("too_large_webp");
    WebPConfig config;
    WebPPicture picture;
    if (!WebPConfigInit(&config) || !WebPPictureInit(&picture)) throw Trouble("engine_failed");
    config.quality = static_cast<float>(quality);
    config.method = 4;
    config.thread_level = 1;
    config.use_sharp_yuv = 1;
    picture.width = p.width;
    picture.height = p.height;
    struct Free { WebPPicture* p; ~Free() { WebPPictureFree(p); } } release{&picture};
    if (!(p.alpha ? WebPPictureImportRGBA : WebPPictureImportRGBX)(&picture, p.rgba.data(), static_cast<int>(p.stride()))) throw Trouble("out_of_memory");
    std::unique_ptr<FILE, int (*)(FILE*)> out(openForWriting(file), fclose);
    picture.custom_ptr = out.get();
    picture.writer = [](const uint8_t* data, size_t size, const WebPPicture* pic) -> int { return std::fwrite(data, 1, size, static_cast<FILE*>(pic->custom_ptr)) == size; };
    if (!WebPEncode(&config, &picture)) throw Trouble(picture.error_code == VP8_ENC_ERROR_BAD_WRITE ? "disk_full" : "out_of_memory");
    if (std::fflush(out.get()) != 0) throw Trouble("disk_full");
}

void writePreview(const fs::path& file, const Picture& p) {
    if (p.alpha) writePngFile(file, p);
    else writeJpeg(file, p, 92);
}
