#include "bundle.h"

#include <algorithm>
#include <cstring>
#include <fstream>
#include <mutex>
#include <vector>

namespace {
struct Entry { std::wstring_view name; int id; };
constexpr Entry kFiles[] = {
#include "bundle_files.inc"
};

bool same(const fs::path& file, std::span<const char> data) {
    std::error_code e;
    if (fs::file_size(file, e) != data.size() || e) return false;
    std::ifstream in(file, std::ios::binary);
    std::vector<char> chunk(1 << 20);
    for (size_t at = 0; at < data.size();) {
        const size_t n = std::min(chunk.size(), data.size() - at);
        if (!in.read(chunk.data(), static_cast<std::streamsize>(n)) || std::memcmp(chunk.data(), data.data() + at, n) != 0) return false;
        at += n;
    }
    return true;
}

/// Written under another name first, so a crash or a full disk never leaves half an engine.
void put(const fs::path& file, std::span<const char> data) {
    fs::path fresh = file;
    fresh += L".part";
    DWORD error = 0;
    HANDLE out = CreateFileW(fresh.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (out == INVALID_HANDLE_VALUE) error = GetLastError();
    else {
        for (size_t at = 0; at < data.size() && !error;) {
            DWORD done = 0;
            const DWORD n = static_cast<DWORD>(std::min<size_t>(data.size() - at, 1 << 22));
            if (!WriteFile(out, data.data() + at, n, &done, nullptr) || done == 0) error = GetLastError() ? GetLastError() : ERROR_WRITE_FAULT;
            at += done;
        }
        CloseHandle(out);
        if (!error && !MoveFileExW(fresh.c_str(), file.c_str(), MOVEFILE_REPLACE_EXISTING)) error = GetLastError();
    }
    if (!error) return;
    DeleteFileW(fresh.c_str());
    logLine("could not unpack " + utf8(file.filename().wstring()) + ", error " + std::to_string(error));
    throw Trouble(error == ERROR_DISK_FULL || error == ERROR_HANDLE_DISK_FULL ? "disk_full" : "engine_missing");
}
}  // namespace

std::span<const char> bundle::find(std::wstring_view name) {
    for (const Entry& f : kFiles) {
        if (f.name != name) continue;
        const HRSRC where = FindResourceW(nullptr, MAKEINTRESOURCEW(f.id), RT_RCDATA);
        const HGLOBAL loaded = where ? LoadResource(nullptr, where) : nullptr;
        const void* data = loaded ? LockResource(loaded) : nullptr;
        if (data) return {static_cast<const char*>(data), SizeofResource(nullptr, where)};
    }
    return {};
}

fs::path bundle::unpackEngine() {
    static std::mutex lock;
    static bool checked = false;                          // every byte is compared once per start
    std::lock_guard guard(lock);
    const fs::path folder = dataFolder() / L"ai";
    int written = 0;
    for (const Entry& f : kFiles) {
        if (f.name.starts_with(L"ui/")) continue;
        const fs::path file = folder / fs::path(f.name).make_preferred();
        const std::span<const char> data = find(f.name);
        std::error_code e;
        if (checked ? fs::file_size(file, e) == data.size() && !e : same(file, data)) continue;
        fs::create_directories(file.parent_path(), e);
        put(file, data);
        ++written;
    }
    if (written) logLine("unpacked " + std::to_string(written) + " files of the AI engine");
    checked = true;
    return folder;
}
