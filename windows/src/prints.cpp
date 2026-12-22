#include "prints.h"

#include <algorithm>

using sl::Json;

namespace {
bool plain(const std::string& id) {
    return !id.empty() && id.size() < 64 && std::all_of(id.begin(), id.end(), [](char c) { return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9'); });
}
}  // namespace

std::string mediaUrl(const fs::path& file) {
    return "/media/" + utf8(file.parent_path().parent_path().filename().wstring()) + "/" + utf8(file.parent_path().filename().wstring()) + "/" + utf8(file.filename().wstring());
}

Json Source::json() const {
    return Json::Object{{"id", id}, {"name", name}, {"width", width}, {"height", height}, {"hasAlpha", alpha}, {"preview", mediaUrl(preview)}};
}

Prints::Prints() : bench(dataFolder() / L"bench"), line(dataFolder() / L"prints"), trash_(dataFolder() / L"trash") {
    std::error_code e;
    fs::remove_all(bench, e);
    fs::remove_all(trash_, e);
    for (const auto& f : {bench, line, trash_}) fs::create_directories(f, e);
    // A folder without its description was interrupted while it was written.
    for (const auto& entry : fs::directory_iterator(line, e))
        if (!fs::exists(entry.path() / L"print.json", e)) fs::remove_all(entry.path(), e);
}

Source Prints::take(const fs::path& from, const std::string& name, bool move) {
    Source s;
    s.id = newId("s");
    s.name = name;
    s.folder = bench / wide(s.id);
    s.file = s.folder / L"original";
    std::error_code e;
    fs::create_directories(s.folder, e);
    try {
        const BOOL done = move ? MoveFileExW(from.c_str(), s.file.c_str(), MOVEFILE_COPY_ALLOWED) : CopyFileW(from.c_str(), s.file.c_str(), TRUE);
        if (!done) {
            const DWORD error = GetLastError();
            if (error == ERROR_DISK_FULL || error == ERROR_HANDLE_DISK_FULL) throw Trouble("disk_full");
            throw Trouble("damaged_file");
        }
        SetFileAttributesW(s.file.c_str(), FILE_ATTRIBUTE_NORMAL);
        if (!move) s.origin = from;
        const PictureSize size = probePicture(s.file);
        s.width = size.width;
        s.height = size.height;
        const Picture small = readPicture(s.file, kPreview);
        s.alpha = small.alpha;
        s.preview = s.folder / (small.alpha ? L"preview.png" : L"preview.jpg");
        writePreview(s.preview, small);
    } catch (...) {
        fs::remove_all(s.folder, e);
        throw;
    }
    std::lock_guard guard(lock_);
    return sources_[s.id] = s;
}
Source Prints::source(const std::string& id) {
    std::lock_guard guard(lock_);
    auto it = sources_.find(id);
    if (it == sources_.end()) throw Trouble("gone");
    return it->second;
}
void Prints::discard(const std::string& id) {
    std::lock_guard guard(lock_);
    auto it = sources_.find(id);
    if (it == sources_.end()) return;
    std::error_code e;
    fs::remove_all(it->second.folder, e);
    sources_.erase(it);
}

fs::path Prints::folder(const std::string& id) {
    std::error_code e;
    const fs::path f = line / wide(id);
    if (!plain(id) || !fs::exists(f / L"print.json", e)) throw Trouble("gone");
    return f;
}
Json Prints::describe(const std::string& id) {
    const fs::path f = folder(id);
    auto json = Json::parse(readText(f / L"print.json"));
    if (!json || !json->isObject()) throw Trouble("gone");
    const wchar_t* end = (*json)["hasAlpha"].boolean() ? L".png" : L".jpg";
    for (const wchar_t* name : {L"before", L"after", L"thumb"}) json->set(utf8(name), mediaUrl(f / (std::wstring(name) + end)));
    return *json;
}
Json Prints::list() {
    Json::Array items;
    std::error_code e;
    for (const auto& entry : fs::directory_iterator(line, e)) try { items.push_back(describe(utf8(entry.path().filename().wstring()))); } catch (const Trouble&) {}
    std::sort(items.begin(), items.end(), [](const Json& a, const Json& b) { return a["created"].num() > b["created"].num(); });
    return items;
}
void Prints::remove(const std::string& id) {
    std::error_code e;
    fs::rename(folder(id), trash_ / wide(id), e);
    if (e) throw Trouble("cannot_write");
}
Json Prints::restore(const std::string& id) {
    std::error_code e;
    if (!plain(id)) throw Trouble("gone");
    fs::rename(trash_ / wide(id), line / wide(id), e);
    if (e) throw Trouble("gone");
    return describe(id);
}
void Prints::tidy() {
    const Json all = list();
    std::error_code e;
    for (size_t i = kLineLength; i < all.array().size(); ++i) fs::remove_all(folder(all.array()[i]["id"].str()), e);
}
