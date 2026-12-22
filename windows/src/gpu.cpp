#include "gpu.h"

#include <windows.h>

#include <algorithm>
#include <cstring>
#include <memory>
#include <vector>

// The few parts of the Vulkan interface that are needed to ask for the device name
// and its memory. Using them directly avoids shipping the whole SDK.
namespace {
using Handle = void*;
struct AppInfo { int32_t type = 0; const void* next = nullptr; const char* app = "Safelight"; uint32_t appVersion = 1; const char* engine = nullptr; uint32_t engineVersion = 0; uint32_t api = 1u << 22; };
struct InstanceInfo { int32_t type = 1; const void* next = nullptr; uint32_t flags = 0; const AppInfo* app = nullptr; uint32_t layers = 0; const char* const* layerNames = nullptr; uint32_t extensions = 0; const char* const* extensionNames = nullptr; };
struct MemoryType { uint32_t flags, heap; };
struct MemoryHeap { uint64_t size; uint32_t flags; };
struct MemoryProperties { uint32_t typeCount; MemoryType types[32]; uint32_t heapCount; MemoryHeap heaps[16]; };
struct Properties { uint32_t api, driver, vendor, device, type; char name[256]; uint8_t rest[2048]; };
}  // namespace

const Gpu& queryGpu() {
    static const Gpu gpu = [] {
        Gpu g;
        HMODULE library = LoadLibraryW(L"vulkan-1.dll");
        if (!library) return g;
        g.loader = true;
        auto createInstance = reinterpret_cast<int32_t(WINAPI*)(const InstanceInfo*, const void*, Handle*)>(GetProcAddress(library, "vkCreateInstance"));
        auto enumerate = reinterpret_cast<int32_t(WINAPI*)(Handle, uint32_t*, Handle*)>(GetProcAddress(library, "vkEnumeratePhysicalDevices"));
        auto properties = reinterpret_cast<void(WINAPI*)(Handle, Properties*)>(GetProcAddress(library, "vkGetPhysicalDeviceProperties"));
        auto memory = reinterpret_cast<void(WINAPI*)(Handle, MemoryProperties*)>(GetProcAddress(library, "vkGetPhysicalDeviceMemoryProperties"));
        auto destroy = reinterpret_cast<void(WINAPI*)(Handle, const void*)>(GetProcAddress(library, "vkDestroyInstance"));
        if (!createInstance || !enumerate || !properties || !memory || !destroy) return g;
        AppInfo app;
        InstanceInfo info;
        info.app = &app;
        Handle instance = nullptr;
        if (createInstance(&info, nullptr, &instance) != 0) return g;
        uint32_t count = 0;
        enumerate(instance, &count, nullptr);
        std::vector<Handle> devices(count);
        if (count) enumerate(instance, &count, devices.data());
        // The same order of preference as the engine: discrete, integrated, virtual, processor.
        const auto rank = [](uint32_t type) { return type == 2 ? 0 : type == 1 ? 1 : type == 3 ? 2 : 3; };
        int best = 9;
        for (uint32_t i = 0; i < count; ++i) {
            auto p = std::make_unique<Properties>();
            std::memset(p.get(), 0, sizeof *p);
            properties(devices[i], p.get());
            if (rank(p->type) >= best) continue;
            best = rank(p->type);
            MemoryProperties m{};
            memory(devices[i], &m);
            uint64_t largest = 0;
            for (uint32_t h = 0; h < std::min(m.heapCount, 16u); ++h)
                if (m.heaps[h].flags & 1) largest = std::max(largest, m.heaps[h].size);
            g.available = true;
            g.name = std::string(p->name, strnlen(p->name, sizeof p->name));
            g.memoryMegabytes = static_cast<int64_t>(largest >> 20);
        }
        destroy(instance, nullptr);
        return g;
    }();
    return gpu;
}
