// The files that are packed inside Safelight.exe: the interface, the AI engine and its models.
#pragma once
#include <span>
#include <string_view>

#include "util.h"

namespace bundle {
/// A packed file by its name, such as "ui/index.html". Empty when there is none.
/// The interface is read straight from here and never written to the disk.
std::span<const char> find(std::wstring_view name);

/// The engine is a program of its own and Windows can only start it from a real file. This puts
/// it and the models into %LOCALAPPDATA%\Safelight\ai and repairs them when they are missing or
/// different. Quick when everything is in place. Safe from any thread.
fs::path unpackEngine();
}
