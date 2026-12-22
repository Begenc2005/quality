#pragma once
#include "util.h"
/// Opens the Windows share window for a file. Falls back to showing the file in Explorer.
void shareFile(HWND window, const fs::path& file, const std::wstring& title);
void showInExplorer(const fs::path& file);
