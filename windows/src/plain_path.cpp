#include "plain_path.h"

#include <sddl.h>
#include <shlobj.h>
#include <winioctl.h>

#include <cstring>
#include <mutex>
#include <vector>

namespace {
constexpr wchar_t kPrefix[] = L"Safelight-link-";

/// The same question the engine's own library asks before it stops.
bool known(const std::wstring& text) {
    if (GetACP() == CP_UTF8) return true;
    BOOL replaced = FALSE;
    const int n = WideCharToMultiByte(CP_ACP, WC_NO_BEST_FIT_CHARS, text.c_str(), -1, nullptr, 0, nullptr, &replaced);
    return n > 0 && !replaced;
}

/// Turns an empty folder into a link to `target`. Needs no administrator.
bool pointTo(const fs::path& link, const std::wstring& target) {
    struct Head { DWORD tag; WORD length, reserved, realAt, realSize, shownAt, shownSize; };
    const std::wstring real = L"\\??\\" + target;
    const size_t realSize = real.size() * sizeof(wchar_t), shownSize = target.size() * sizeof(wchar_t), names = realSize + shownSize + 2 * sizeof(wchar_t);
    if (sizeof(Head) + names > MAXIMUM_REPARSE_DATA_BUFFER_SIZE) return false;
    std::vector<char> data(sizeof(Head) + names);
    const Head head{IO_REPARSE_TAG_MOUNT_POINT, static_cast<WORD>(names + 8), 0, 0, static_cast<WORD>(realSize),
                    static_cast<WORD>(realSize + sizeof(wchar_t)), static_cast<WORD>(shownSize)};
    std::memcpy(data.data(), &head, sizeof head);
    std::memcpy(data.data() + sizeof head, real.data(), realSize);
    std::memcpy(data.data() + sizeof head + realSize + sizeof(wchar_t), target.data(), shownSize);
    HANDLE h = CreateFileW(link.c_str(), GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    if (h == INVALID_HANDLE_VALUE) return false;
    DWORD got = 0;
    const BOOL done = DeviceIoControl(h, FSCTL_SET_REPARSE_POINT, data.data(), static_cast<DWORD>(data.size()), nullptr, 0, &got, nullptr);
    const DWORD error = GetLastError();
    CloseHandle(h);
    SetLastError(error);
    return done;
}

struct Link {
    fs::path path;
    Link() {
        PWSTR common = nullptr;
        if (FAILED(SHGetKnownFolderPath(FOLDERID_ProgramData, 0, nullptr, &common))) return;
        const fs::path parent = common;
        CoTaskMemFree(common);
        // Links that stayed behind after a crash. Only the link goes, never what it points to.
        std::error_code e;
        std::vector<fs::path> old;
        for (fs::directory_iterator it(parent, e), end; !e && it != end; it.increment(e)) {
            std::error_code unreadable;
            if (it->path().filename().wstring().starts_with(kPrefix) && fs::equivalent(it->path(), dataFolder(), unreadable)) old.push_back(it->path());
        }
        for (const auto& p : old) RemoveDirectoryW(p.c_str());

        // Only this user may touch the link: the shared folder would let others point it elsewhere.
        SECURITY_ATTRIBUTES mine{sizeof mine, nullptr, FALSE};
        if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(L"D:P(A;OICI;FA;;;OW)(A;OICI;FA;;;SY)", SDDL_REVISION_1, &mine.lpSecurityDescriptor, nullptr)) return;
        const fs::path made = parent / (kPrefix + wide(newId("")));
        const bool created = CreateDirectoryW(made.c_str(), &mine);
        if (created && pointTo(made, dataFolder().wstring())) path = made;
        else {
            logLine("could not make a plain name for the folder, error " + std::to_string(GetLastError()));
            if (created) RemoveDirectoryW(made.c_str());
        }
        LocalFree(mine.lpSecurityDescriptor);
    }
    ~Link() { if (!path.empty()) RemoveDirectoryW(path.c_str()); }
};
}  // namespace

fs::path plainPath(const fs::path& folder) {
    if (known(folder.wstring())) return folder;
    static const Link link;
    return link.path.empty() ? folder : link.path / folder.lexically_relative(dataFolder());
}
