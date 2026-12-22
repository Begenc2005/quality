#pragma once
#include <cstdint>
#include <string>

struct Gpu {
    bool loader = false;                 // vulkan-1.dll is there
    bool available = false;              // and it knows at least one device
    std::string name;
    int64_t memoryMegabytes = 0;
};
/// Asks the Vulkan driver directly. The answer is kept.
const Gpu& queryGpu();
