#include "engine.h"

#include <algorithm>

namespace {
struct Handle {
    HANDLE h = nullptr;
    ~Handle() { close(); }
    void close() { if (h && h != INVALID_HANDLE_VALUE) CloseHandle(h); h = nullptr; }
};
std::wstring quoted(const std::wstring& a) {
    if (a.find_first_of(L" \t\"") == std::wstring::npos && !a.empty()) return a;
    std::wstring out = L"\"";
    size_t slashes = 0;
    for (wchar_t c : a) {
        if (c == L'\\') { ++slashes; continue; }
        out.append(c == L'"' ? slashes * 2 + 1 : slashes, L'\\');
        slashes = 0;
        out += c;
    }
    out.append(slashes * 2, L'\\');
    return out + L'"';
}
}  // namespace

fs::path EngineProcess::executable() { return appFolder() / L"engine" / L"realesrgan-ncnn-vulkan.exe"; }
fs::path EngineProcess::models() { return appFolder() / L"models"; }
bool EngineProcess::installed() {
    std::error_code e;
    if (!fs::exists(executable(), e)) return false;
    for (const wchar_t* name : {L"realesrgan-x4plus", L"realesrgan-x4plus-anime", L"realesr-animevideov3-x4"})
        for (const wchar_t* end : {L".param", L".bin"})
            if (!fs::exists(models() / (std::wstring(name) + end), e)) return false;
    return true;
}

DWORD EngineProcess::run(const fs::path& folder, const std::vector<std::wstring>& arguments,
                         const std::function<void(const std::string&)>& onLine, const std::function<void()>& onIdle) {
    SECURITY_ATTRIBUTES inherit{sizeof inherit, nullptr, TRUE};
    Handle readEnd, writeEnd, nothing;
    if (!CreatePipe(&readEnd.h, &writeEnd.h, &inherit, 1 << 16)) throw Trouble("engine_failed");
    SetHandleInformation(readEnd.h, HANDLE_FLAG_INHERIT, 0);
    nothing.h = CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &inherit, OPEN_EXISTING, 0, nullptr);

    std::wstring command = quoted(executable().wstring());
    for (const auto& a : arguments) command += L' ' + quoted(a);

    // Only these three handles are passed on, whatever else the app has open.
    HANDLE pass[] = {writeEnd.h, nothing.h};
    SIZE_T size = 0;
    InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
    std::vector<char> buffer(size);
    STARTUPINFOEXW start{};
    start.StartupInfo.cb = sizeof start;
    start.StartupInfo.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW;
    start.StartupInfo.wShowWindow = SW_HIDE;
    start.StartupInfo.hStdInput = nothing.h;
    start.StartupInfo.hStdOutput = writeEnd.h;             // progress may come on either of the two
    start.StartupInfo.hStdError = writeEnd.h;
    start.lpAttributeList = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(buffer.data());
    InitializeProcThreadAttributeList(start.lpAttributeList, 1, 0, &size);
    UpdateProcThreadAttribute(start.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, pass, sizeof pass, nullptr, nullptr);

    // The job object ends the engine together with the app, even if the app crashes.
    Handle job;
    job.h = CreateJobObjectW(nullptr, nullptr);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    SetInformationJobObject(job.h, JobObjectExtendedLimitInformation, &limits, sizeof limits);

    PROCESS_INFORMATION info{};
    const BOOL made = CreateProcessW(executable().c_str(), command.data(), nullptr, nullptr, TRUE,
        CREATE_NO_WINDOW | CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT | BELOW_NORMAL_PRIORITY_CLASS, nullptr, folder.c_str(), &start.StartupInfo, &info);
    const DWORD error = GetLastError();
    DeleteProcThreadAttributeList(start.lpAttributeList);
    if (!made) {
        logLine("engine did not start, error " + std::to_string(error));
        throw Trouble(error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND ? "engine_missing" : "engine_failed");
    }
    Handle process, thread;
    process.h = info.hProcess;
    thread.h = info.hThread;
    AssignProcessToJobObject(job.h, process.h);
    {
        std::lock_guard guard(lock_);
        if (stopped_) { TerminateJobObject(job.h, 1); throw Trouble("cancelled"); }
        job_ = job.h;
    }
    ResumeThread(thread.h);
    writeEnd.close();

    std::string line;
    char chunk[4096];
    bool ended = false;
    for (;;) {
        DWORD waiting = 0;
        if (!PeekNamedPipe(readEnd.h, nullptr, 0, nullptr, &waiting, nullptr)) break;
        if (waiting) {
            DWORD got = 0;
            if (!ReadFile(readEnd.h, chunk, std::min<DWORD>(waiting, sizeof chunk), &got, nullptr) || !got) break;
            for (DWORD i = 0; i < got; ++i) {
                if (chunk[i] == '\n' || chunk[i] == '\r') { if (!line.empty()) onLine(line); line.clear(); }
                else line += chunk[i];
            }
            continue;
        }
        if (ended) break;
        ended = WaitForSingleObject(process.h, 60) == WAIT_OBJECT_0;
        onIdle();
    }
    if (!line.empty()) onLine(line);
    WaitForSingleObject(process.h, 5000);
    DWORD code = 1;
    GetExitCodeProcess(process.h, &code);
    std::lock_guard guard(lock_);
    job_ = nullptr;
    if (stopped_) throw Trouble("cancelled");
    return code;
}

void EngineProcess::stop() {
    std::lock_guard guard(lock_);
    stopped_ = true;
    if (job_) TerminateJobObject(job_, 1);
}
