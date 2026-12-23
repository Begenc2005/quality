#include "util.h"

#include <shlobj.h>

#include <atomic>
#include <chrono>
#include <fstream>
#include <iterator>
#include <mutex>

std::string utf8(std::wstring_view text) {
    if (text.empty()) return {};
    const int n = WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), nullptr, 0, nullptr, nullptr);
    std::string out(static_cast<size_t>(n), '\0');
    WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), out.data(), n, nullptr, nullptr);
    return out;
}
std::wstring wide(std::string_view text) {
    if (text.empty()) return {};
    const int n = MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), nullptr, 0);
    std::wstring out(static_cast<size_t>(n), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), out.data(), n);
    return out;
}

fs::path dataFolder() {
    static const fs::path folder = [] {
        PWSTR path = nullptr;
        fs::path base;
        // The automatic tests use a folder with letters of several alphabets, like many user names.
        wchar_t test[1024];
        const DWORD length = GetEnvironmentVariableW(L"SAFELIGHT_TEST_DATA_FOLDER", test, 1024);
        if (length > 0 && length < 1024) base = test;
        else if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, KF_FLAG_CREATE, nullptr, &path))) base = path;
        else base = fs::temp_directory_path();
        CoTaskMemFree(path);
        base /= L"Safelight";
        std::error_code ignored;
        fs::create_directories(base, ignored);
        return base;
    }();
    return folder;
}

std::string newId(const char* prefix) {
    static std::atomic<unsigned> counter{0};
    const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
    static const char digits[] = "0123456789abcdefghijklmnopqrstuvwxyz";
    std::string time;
    for (long long v = ms; v > 0; v /= 36) time.insert(time.begin(), digits[v % 36]);
    return prefix + time + "n" + std::to_string(++counter);
}

std::string readText(const fs::path& file) {
    std::ifstream f(file, std::ios::binary);
    return {std::istreambuf_iterator<char>(f), {}};
}
void writeText(const fs::path& file, const std::string& text) {
    // Written beside the old file and then swapped in, so a crash cannot leave half a file.
    fs::path fresh = file;
    fresh += L".new";
    {
        std::ofstream f(fresh, std::ios::binary | std::ios::trunc);
        f << text;
        f.flush();
        if (!f) throw writeTrouble(GetLastError());
    }
    if (!MoveFileExW(fresh.c_str(), file.c_str(), MOVEFILE_REPLACE_EXISTING)) throw writeTrouble(GetLastError());
}

void logLine(const std::string& text) {
    static std::mutex lock;
    std::lock_guard guard(lock);
    const fs::path file = dataFolder() / L"log.txt";
    std::error_code ignored;
    if (fs::exists(file, ignored) && fs::file_size(file, ignored) > 400'000) fs::rename(file, dataFolder() / L"log-old.txt", ignored);
    SYSTEMTIME t;
    GetLocalTime(&t);
    char stamp[40];
    sprintf_s(stamp, "%04d-%02d-%02d %02d:%02d:%02d  ", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond);
    std::ofstream(file, std::ios::binary | std::ios::app) << stamp << text << "\r\n";
}

Trouble writeTrouble(DWORD error) {
    return Trouble(error == ERROR_DISK_FULL || error == ERROR_HANDLE_DISK_FULL ? "disk_full" : "cannot_write");
}

int64_t physicalMemory() {
    MEMORYSTATUSEX m{};
    m.dwLength = sizeof m;
    GlobalMemoryStatusEx(&m);
    return static_cast<int64_t>(m.ullTotalPhys);
}
