// Runs realesrgan-ncnn-vulkan.exe as a hidden child process.
#pragma once
#include <functional>
#include <mutex>
#include <string>
#include <vector>

#include "util.h"

class EngineProcess {
public:
    /// Starts the engine `program` in `folder` and calls `onLine` for every line it prints, on this
    /// thread, until it ends. `onIdle` is called a few times per second in between.
    /// Returns the exit code.
    DWORD run(const fs::path& program, const fs::path& folder, const std::vector<std::wstring>& arguments,
              const std::function<void(const std::string&)>& onLine, const std::function<void()>& onIdle);
    /// Ends the process at once. Safe from any thread.
    void stop();

private:
    std::mutex lock_;
    HANDLE job_ = nullptr;
    bool stopped_ = false;
};
