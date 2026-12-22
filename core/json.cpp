#include "json.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>

namespace sl {
namespace {

struct Parser {
    std::string_view s;
    size_t i = 0;
    int depth = 0;

    void space() {
        while (i < s.size() && (s[i] == ' ' || s[i] == '\t' || s[i] == '\n' || s[i] == '\r')) ++i;
    }
    bool eat(char c) {
        space();
        if (i < s.size() && s[i] == c) { ++i; return true; }
        return false;
    }
    bool word(std::string_view w) {
        if (s.substr(i, w.size()) != w) return false;
        i += w.size();
        return true;
    }
    static void utf8(std::string& out, uint32_t c) {
        if (c < 0x80) out += static_cast<char>(c);
        else if (c < 0x800) { out += static_cast<char>(0xC0 | (c >> 6)); out += static_cast<char>(0x80 | (c & 63)); }
        else if (c < 0x10000) {
            out += static_cast<char>(0xE0 | (c >> 12));
            out += static_cast<char>(0x80 | ((c >> 6) & 63));
            out += static_cast<char>(0x80 | (c & 63));
        } else {
            out += static_cast<char>(0xF0 | (c >> 18));
            out += static_cast<char>(0x80 | ((c >> 12) & 63));
            out += static_cast<char>(0x80 | ((c >> 6) & 63));
            out += static_cast<char>(0x80 | (c & 63));
        }
    }
    bool hex4(uint32_t& v) {
        if (i + 4 > s.size()) return false;
        v = 0;
        for (int k = 0; k < 4; ++k) {
            char c = s[i++];
            v <<= 4;
            if (c >= '0' && c <= '9') v |= static_cast<uint32_t>(c - '0');
            else if (c >= 'a' && c <= 'f') v |= static_cast<uint32_t>(c - 'a' + 10);
            else if (c >= 'A' && c <= 'F') v |= static_cast<uint32_t>(c - 'A' + 10);
            else return false;
        }
        return true;
    }
    std::optional<std::string> string() {
        if (!eat('"')) return std::nullopt;
        std::string out;
        while (i < s.size()) {
            char c = s[i++];
            if (c == '"') return out;
            if (c != '\\') { out += c; continue; }
            if (i >= s.size()) return std::nullopt;
            c = s[i++];
            switch (c) {
                case 'n': out += '\n'; break;
                case 't': out += '\t'; break;
                case 'r': out += '\r'; break;
                case 'b': out += '\b'; break;
                case 'f': out += '\f'; break;
                case 'u': {
                    uint32_t v = 0;
                    if (!hex4(v)) return std::nullopt;
                    if (v >= 0xD800 && v < 0xDC00 && word("\\u")) {
                        uint32_t low = 0;
                        if (!hex4(low)) return std::nullopt;
                        v = 0x10000 + ((v - 0xD800) << 10) + (low - 0xDC00);
                    }
                    utf8(out, v);
                    break;
                }
                default: out += c;
            }
        }
        return std::nullopt;
    }
    std::optional<Json> value() {
        if (++depth > 64) return std::nullopt;
        struct Leave { int& d; ~Leave() { --d; } } leave{depth};
        space();
        if (i >= s.size()) return std::nullopt;
        char c = s[i];
        if (c == '{') {
            ++i;
            Json::Object object;
            if (eat('}')) return Json(std::move(object));
            do {
                auto key = string();
                if (!key || !eat(':')) return std::nullopt;
                auto v = value();
                if (!v) return std::nullopt;
                object.insert_or_assign(std::move(*key), std::move(*v));
            } while (eat(','));
            if (!eat('}')) return std::nullopt;
            return Json(std::move(object));
        }
        if (c == '[') {
            ++i;
            Json::Array array;
            if (eat(']')) return Json(std::move(array));
            do {
                auto v = value();
                if (!v) return std::nullopt;
                array.push_back(std::move(*v));
            } while (eat(','));
            if (!eat(']')) return std::nullopt;
            return Json(std::move(array));
        }
        if (c == '"') {
            auto text = string();
            if (!text) return std::nullopt;
            return Json(std::move(*text));
        }
        if (word("true")) return Json(true);
        if (word("false")) return Json(false);
        if (word("null")) return Json();
        // Numbers are read by hand so that the system language can never change the decimal separator.
        bool negative = c == '-';
        if (negative) ++i;
        double number = 0;
        size_t digits = 0;
        auto digit = [&] { return i < s.size() && s[i] >= '0' && s[i] <= '9'; };
        while (digit()) { number = number * 10 + (s[i++] - '0'); ++digits; }
        if (!digits) return std::nullopt;
        if (i < s.size() && s[i] == '.') {
            ++i;
            double unit = 0.1;
            while (digit()) { number += (s[i++] - '0') * unit; unit *= 0.1; }
        }
        if (i < s.size() && (s[i] == 'e' || s[i] == 'E')) {
            ++i;
            bool down = i < s.size() && s[i] == '-';
            if (i < s.size() && (s[i] == '-' || s[i] == '+')) ++i;
            int power = 0;
            while (digit()) power = power * 10 + (s[i++] - '0');
            number *= std::pow(10.0, down ? -power : power);
        }
        return Json(negative ? -number : number);
    }
};

void quote(std::string& out, const std::string& text) {
    out += '"';
    for (unsigned char c : text) {
        switch (c) {
            case '"': out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\n': out += "\\n"; break;
            case '\r': out += "\\r"; break;
            case '\t': out += "\\t"; break;
            default:
                if (c < 0x20) {
                    char buffer[8];
                    std::snprintf(buffer, sizeof buffer, "\\u%04x", c);
                    out += buffer;
                } else out += static_cast<char>(c);
        }
    }
    out += '"';
}

std::string number(double v) {
    if (!std::isfinite(v)) return "null";
    if (v == std::floor(v) && std::fabs(v) < 9e15) return std::to_string(static_cast<long long>(v));
    char buffer[40];
    std::snprintf(buffer, sizeof buffer, "%.9g", v);
    for (char& c : buffer)
        if (c == ',') c = '.';
    return buffer;
}

}  // namespace

std::optional<Json> Json::parse(std::string_view text) {
    Parser p{text};
    auto v = p.value();
    p.space();
    if (!v || p.i != text.size()) return std::nullopt;
    return v;
}

void Json::write(std::string& out) const {
    if (isNull()) out += "null";
    else if (auto b = std::get_if<bool>(&value_)) out += *b ? "true" : "false";
    else if (auto n = std::get_if<double>(&value_)) out += number(*n);
    else if (auto t = std::get_if<std::string>(&value_)) quote(out, *t);
    else if (auto a = std::get_if<Array>(&value_)) {
        out += '[';
        for (size_t i = 0; i < a->size(); ++i) {
            if (i) out += ',';
            (*a)[i].write(out);
        }
        out += ']';
    } else {
        out += '{';
        bool first = true;
        for (auto& [key, v] : std::get<Object>(value_)) {
            if (!first) out += ',';
            first = false;
            quote(out, key);
            out += ':';
            v.write(out);
        }
        out += '}';
    }
}

std::string Json::dump() const {
    std::string out;
    write(out);
    return out;
}

std::string Json::str(std::string fallback) const {
    auto v = std::get_if<std::string>(&value_);
    return v ? *v : fallback;
}
double Json::num(double fallback) const {
    auto v = std::get_if<double>(&value_);
    return v ? *v : fallback;
}
bool Json::boolean(bool fallback) const {
    auto v = std::get_if<bool>(&value_);
    return v ? *v : fallback;
}
const Json::Array& Json::array() const {
    static const Array empty;
    auto v = std::get_if<Array>(&value_);
    return v ? *v : empty;
}
const Json::Object& Json::object() const {
    static const Object empty;
    auto v = std::get_if<Object>(&value_);
    return v ? *v : empty;
}
const Json& Json::operator[](std::string_view key) const {
    static const Json null;
    auto& o = object();
    auto it = o.find(key);
    return it == o.end() ? null : it->second;
}
void Json::set(std::string key, Json v) {
    if (!isObject()) value_ = Object{};
    std::get<Object>(value_).insert_or_assign(std::move(key), std::move(v));
}
void Json::push(Json v) {
    if (!isArray()) value_ = Array{};
    std::get<Array>(value_).push_back(std::move(v));
}

}  // namespace sl
