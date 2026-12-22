#pragma once
#include <windows.h>

#include <exception>
#include <filesystem>
#include <string>
#include <string_view>

namespace fs = std::filesystem;

/// An error with a code that the interface can explain to the user.
struct Trouble : std::exception {
    std::string code;
    explicit Trouble(std::string c) : code(std::move(c)) {}
    const char* what() const noexcept override { return code.c_str(); }
};

std::string utf8(std::wstring_view text);
std::wstring wide(std::string_view text);

fs::path appFolder();                    // where Safelight.exe is
fs::path dataFolder();                   // %LOCALAPPDATA%\Safelight
std::string newId(const char* prefix);   // plain ASCII, unique
std::string readText(const fs::path& file);
void writeText(const fs::path& file, const std::string& text);
void logLine(const std::string& text);   // %LOCALAPPDATA%\Safelight\log.txt, kept small

/// Turns the last Windows error of a failed write into the right explanation.
Trouble writeTrouble(DWORD error);
inline double secondsSince(ULONGLONG start) { return static_cast<double>(GetTickCount64() - start) / 1000.0; }
int64_t physicalMemory();
