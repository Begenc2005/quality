// Understands what realesrgan-ncnn-vulkan.exe prints.
#pragma once
#include <optional>
#include <string>
#include <string_view>

namespace sl {

struct ExeEvent {
    enum Kind { Percent, FileDone, OutOfMemory, NoGpu, ModelMissing, Other } kind = Other;
    double percent = 0;
    std::string file;  // the finished input file, for FileDone
};

// "11.11%" and "11,11%" are the same number: the separator depends on the Windows language.
inline std::optional<double> parsePercent(std::string_view line) {
    while (!line.empty() && (line.back() == ' ' || line.back() == '\r' || line.back() == '\n')) line.remove_suffix(1);
    while (!line.empty() && line.front() == ' ') line.remove_prefix(1);
    if (line.size() < 2 || line.back() != '%') return std::nullopt;
    line.remove_suffix(1);
    double value = 0, unit = 0;
    bool any = false;
    for (char c : line) {
        if (c >= '0' && c <= '9') {
            any = true;
            if (unit > 0) { value += (c - '0') * unit; unit /= 10; }
            else value = value * 10 + (c - '0');
        } else if ((c == '.' || c == ',') && unit == 0) unit = 0.1;
        else return std::nullopt;
    }
    if (!any || value > 100.001) return std::nullopt;
    return value;
}

inline ExeEvent parseExeLine(std::string_view line) {
    ExeEvent event;
    if (auto percent = parsePercent(line)) {
        event.kind = ExeEvent::Percent;
        event.percent = *percent;
        return event;
    }
    auto has = [&](std::string_view text) { return line.find(text) != std::string_view::npos; };
    if (has(" -> ") && has(" done")) {
        event.kind = ExeEvent::FileDone;
        event.file = std::string(line.substr(0, line.find(" -> ")));
    } else if (has("vkAllocateMemory failed") || has("vkQueueSubmit failed") || has("vkWaitForFences failed") || has("bad allocation")) {
        event.kind = ExeEvent::OutOfMemory;
    } else if (has("invalid gpu device") || has("vkCreateInstance failed") || has("vkEnumeratePhysicalDevices failed") || has("no vulkan device")) {
        event.kind = ExeEvent::NoGpu;
    } else if (has("fopen") && has("failed")) {
        event.kind = ExeEvent::ModelMissing;
    }
    return event;
}

}  // namespace sl
