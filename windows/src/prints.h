// Photos on the bench and finished prints on the drying line, as files.
#pragma once
#include <map>
#include <mutex>

#include "../../core/json.h"
#include "images.h"

struct Source {
    std::string id, name;
    fs::path folder, file, preview;      // `file` is the app's own copy; the user's file is never written to
    fs::path origin;                     // where it came from, may be empty
    int width = 0, height = 0;
    bool alpha = false;
    sl::Json json() const;
};

class Prints {
public:
    static constexpr int kPreview = 2048;
    static constexpr size_t kLineLength = 60;

    Prints();
    fs::path bench, line;

    Source take(const fs::path& from, const std::string& name, bool move);
    Source source(const std::string& id);
    void discard(const std::string& id);

    fs::path folder(const std::string& id);
    sl::Json describe(const std::string& id);
    sl::Json list();
    void remove(const std::string& id);
    sl::Json restore(const std::string& id);
    void tidy();

private:
    fs::path trash_;
    std::mutex lock_;
    std::map<std::string, Source> sources_;
};

std::string mediaUrl(const fs::path& file);
