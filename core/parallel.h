#pragma once
#include <algorithm>
#include <thread>
#include <vector>

namespace sl {

inline int workerCount() { return std::clamp(static_cast<int>(std::thread::hardware_concurrency()), 1, 8); }

// Calls body(begin, end) for slices of [begin, end) on several threads and waits for all of them.
template <class Body>
void parallelFor(int begin, int end, const Body& body) {
    const int count = end - begin;
    const int workers = std::min(workerCount(), std::max(1, count / 8));
    if (workers <= 1) {
        if (count > 0) body(begin, end);
        return;
    }
    std::vector<std::thread> threads;
    threads.reserve(static_cast<size_t>(workers));
    for (int i = 0; i < workers; ++i) {
        int from = begin + static_cast<int>(static_cast<long long>(count) * i / workers);
        int to = begin + static_cast<int>(static_cast<long long>(count) * (i + 1) / workers);
        threads.emplace_back([&body, from, to] { body(from, to); });
    }
    for (auto& t : threads) t.join();
}

}  // namespace sl
