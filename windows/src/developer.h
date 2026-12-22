// The queue of photos and everything that happens to one photo on its way through the engine.
#pragma once
#include <atomic>
#include <condition_variable>
#include <deque>
#include <functional>
#include <memory>
#include <thread>

#include "../../core/plan.h"
#include "engine.h"
#include "prints.h"

class Developer {
public:
    using Emit = std::function<void(const std::string& event, sl::Json data)>;
    using Answer = std::function<void(sl::Json result, const std::string& error)>;

    Developer(Prints& prints, Emit emit);
    ~Developer();

    void estimate(const std::string& source, const std::string& mode, int scale, double limit, Answer answer);
    std::string add(const std::string& source, const std::string& mode, int scale, double limit);
    void cancel(const std::string& job);
    sl::Json active();
    bool busy();

private:
    struct Job {
        std::string id, mode;
        Source source;
        int scale = 1;
        double limit = 0;
        std::atomic<bool> cancelled{false};
        EngineProcess engine;
    };
    struct Speed { double perMegapixel = 0, startup = 0; };

    void loop();
    void post(std::function<void()> task);
    void run(const std::shared_ptr<Job>& job);
    sl::Json develop(Job& job);
    void measure(const std::string& mode, EngineProcess& engine);
    void launch(EngineProcess& engine, const fs::path& folder, const std::string& mode, int tile,
                const std::function<void(const fs::path&)>& onFile);
    sl::Plan plan(const Source& s, const std::string& mode, int scale, double limit) const;
    void remember(const std::string& mode, Speed speed);

    Prints& prints_;
    Emit emit_;
    int64_t memory_;
    int tile_;
    std::map<std::string, Speed> speeds_;

    std::mutex lock_;
    std::condition_variable wake_;
    std::deque<std::function<void()>> tasks_;
    std::vector<std::shared_ptr<Job>> jobs_;
    bool closing_ = false;
    std::thread thread_;
};
