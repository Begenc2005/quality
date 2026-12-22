// A very small JSON reader and writer for the message bridge and the history index.
#pragma once
#include <cstdint>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

namespace sl {

class Json {
public:
    using Array = std::vector<Json>;
    using Object = std::map<std::string, Json, std::less<>>;

    Json() : value_(nullptr) {}
    Json(std::nullptr_t) : value_(nullptr) {}
    Json(bool v) : value_(v) {}
    Json(int v) : value_(static_cast<double>(v)) {}
    Json(int64_t v) : value_(static_cast<double>(v)) {}
    Json(double v) : value_(v) {}
    Json(const char* v) : value_(std::string(v)) {}
    Json(std::string v) : value_(std::move(v)) {}
    Json(Array v) : value_(std::move(v)) {}
    Json(Object v) : value_(std::move(v)) {}

    static std::optional<Json> parse(std::string_view text);
    std::string dump() const;

    bool isNull() const { return std::holds_alternative<std::nullptr_t>(value_); }
    bool isObject() const { return std::holds_alternative<Object>(value_); }
    bool isArray() const { return std::holds_alternative<Array>(value_); }

    // Readers never throw: a missing or mistyped value gives the fallback.
    std::string str(std::string fallback = {}) const;
    double num(double fallback = 0) const;
    int integer(int fallback = 0) const { return static_cast<int>(num(fallback)); }
    bool boolean(bool fallback = false) const;
    const Array& array() const;
    const Object& object() const;
    const Json& operator[](std::string_view key) const;
    void set(std::string key, Json v);
    void push(Json v);

private:
    std::variant<std::nullptr_t, bool, double, std::string, Array, Object> value_;
    void write(std::string& out) const;
};

}  // namespace sl
