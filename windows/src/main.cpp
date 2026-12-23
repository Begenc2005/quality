// The Windows window: a WebView2 page, the files it may read, and the message bridge.
#include <windows.h>
#include <windowsx.h>
#include <commdlg.h>
#include <dwmapi.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <shobjidl.h>
#include <wrl.h>

#include <WebView2.h>
#include <WebView2EnvironmentOptions.h>

#include <algorithm>
#include <condition_variable>
#include <deque>
#include <functional>
#include <fstream>
#include <span>
#include <thread>

#include "../../core/json.h"
#include "bundle.h"
#include "developer.h"
#include "gpu.h"
#include "images.h"
#include "prints.h"
#include "sharing.h"
#include "util.h"

using namespace Microsoft::WRL;
using sl::Json;

namespace {

constexpr wchar_t kClass[] = L"SafelightWindow";
constexpr wchar_t kOrigin[] = L"https://safelight.example";
constexpr UINT kRunOnWindow = WM_APP + 1;
constexpr ULONG_PTR kOpenFiles = 0x5AFE;

/// Threads for work that would make the window stutter.
class Workers {
public:
    Workers() { for (int i = 0; i < 2; ++i) threads_.emplace_back([this] { loop(); }); }
    ~Workers() {
        { std::lock_guard guard(lock_); closing_ = true; }
        wake_.notify_all();
        for (auto& t : threads_) t.join();
    }
    void post(std::function<void()> task) {
        { std::lock_guard guard(lock_); tasks_.push_back(std::move(task)); }
        wake_.notify_one();
    }
private:
    void loop() {
        (void)CoInitializeEx(nullptr, COINIT_MULTITHREADED);
        for (;;) {
            std::function<void()> task;
            {
                std::unique_lock guard(lock_);
                wake_.wait(guard, [this] { return closing_ || !tasks_.empty(); });
                if (tasks_.empty()) break;
                task = std::move(tasks_.front());
                tasks_.pop_front();
            }
            task();
        }
        CoUninitialize();
    }
    std::mutex lock_;
    std::condition_variable wake_;
    std::deque<std::function<void()>> tasks_;
    bool closing_ = false;
    std::vector<std::thread> threads_;
};

struct Text {                              // a string that WebView2 gave us
    LPWSTR p = nullptr;
    ~Text() { CoTaskMemFree(p); }
    LPWSTR* operator&() { return &p; }
    std::wstring_view view() const { return p ? std::wstring_view(p) : std::wstring_view(); }
};

class App {
public:
    int run(HINSTANCE instance, int show);

private:
    static LRESULT CALLBACK windowProc(HWND, UINT, WPARAM, LPARAM);
    LRESULT message(UINT, WPARAM, LPARAM);
    void onWindow(std::function<void()> task) { PostMessageW(window_, kRunOnWindow, 0, reinterpret_cast<LPARAM>(new std::function<void()>(std::move(task)))); }

    void createPage();
    void setUpPage();
    void missingWebView();
    void serve(ICoreWebView2WebResourceRequestedEventArgs* args);
    ComPtr<ICoreWebView2WebResourceResponse> response(IStream* body, int status, const std::wstring& type);
    ComPtr<ICoreWebView2WebResourceResponse> response(const std::string& body, int status, const std::wstring& type);

    void send(const Json& message);
    void emit(const std::string& event, Json data) { onWindow([this, event, data = std::move(data)] { if (event == "received" && !ready_) early_.push_back(data); else send(Json::Object{{"event", event}, {"data", data}}); }); }
    void answer(int id, Json result, const std::string& error = {}) {
        onWindow([this, id, result = std::move(result), error] { send(error.empty() ? Json(Json::Object{{"id", id}, {"result", result}}) : Json(Json::Object{{"id", id}, {"error", error}})); });
    }
    void later(int id, std::function<Json()> task);
    void handle(const Json& message, std::vector<fs::path> files);

    std::vector<fs::path> chooseFiles();
    std::vector<fs::path> clipboardFiles();
    Json takeAll(const std::vector<fs::path>& files);
    void receive(const std::vector<fs::path>& files);
    Json region(const Json& p);
    void save(int id, const Json& p);
    void write(const std::string& print, const std::string& format, int quality, const fs::path& to);
    std::wstring title(const std::string& print);
    Json preferences();

    HWND window_ = nullptr;
    ComPtr<ICoreWebView2Environment> environment_;
    ComPtr<ICoreWebView2Controller> controller_;
    ComPtr<ICoreWebView2> page_;
    std::unique_ptr<Prints> prints_;
    std::unique_ptr<Workers> workers_;
    std::unique_ptr<Developer> developer_;
    bool ready_ = false;
    std::vector<Json> early_;
    std::vector<fs::path> opened_;
    std::mutex viewLock_;
    std::string viewKey_;
    Picture view_;                         // the print that is being looked at closely, decoded once
};

std::wstring contentType(const fs::path& file) {
    const std::wstring e = file.extension().wstring();
    if (e == L".html") return L"text/html; charset=utf-8";
    if (e == L".js") return L"text/javascript; charset=utf-8";
    if (e == L".css") return L"text/css; charset=utf-8";
    if (e == L".woff2") return L"font/woff2";
    if (e == L".jpg") return L"image/jpeg";
    if (e == L".png") return L"image/png";
    return L"text/plain; charset=utf-8";
}

// ---------------------------------------------------------------- window

int App::run(HINSTANCE instance, int show) {
    int count = 0;
    LPWSTR* arguments = CommandLineToArgvW(GetCommandLineW(), &count);
    std::error_code e;
    for (int i = 1; i < count; ++i) if (fs::is_regular_file(arguments[i], e)) opened_.push_back(fs::absolute(arguments[i], e));
    LocalFree(arguments);

    // One window is enough: a second start hands its photos to the first.
    HANDLE only = CreateMutexW(nullptr, FALSE, L"Local\\Safelight.OneWindow");
    if (GetLastError() == ERROR_ALREADY_EXISTS) {
        for (int i = 0; i < 40; ++i, Sleep(100)) {
            if (HWND first = FindWindowW(kClass, nullptr)) {
                std::wstring list;
                for (const auto& f : opened_) list += f.wstring() + L'\n';
                COPYDATASTRUCT data{kOpenFiles, static_cast<DWORD>(list.size() * sizeof(wchar_t)), list.data()};
                AllowSetForegroundWindow(ASFW_ANY);
                SendMessageTimeoutW(first, WM_COPYDATA, 0, reinterpret_cast<LPARAM>(&data), SMTO_ABORTIFHUNG, 3000, nullptr);
                break;
            }
        }
        CloseHandle(only);
        return 0;
    }

    WNDCLASSEXW wc{sizeof wc};
    wc.lpfnWndProc = windowProc;
    wc.hInstance = instance;
    wc.lpszClassName = kClass;
    wc.hIcon = LoadIconW(instance, MAKEINTRESOURCEW(1));
    wc.hIconSm = static_cast<HICON>(LoadImageW(instance, MAKEINTRESOURCEW(1), IMAGE_ICON, GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), 0));
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hbrBackground = CreateSolidBrush(RGB(0x12, 0x0A, 0x08));
    RegisterClassExW(&wc);

    const UINT dpi = GetDpiForSystem();
    RECT desk{};
    SystemParametersInfoW(SPI_GETWORKAREA, 0, &desk, 0);
    const int w = std::min<int>(MulDiv(1280, dpi, 96), desk.right - desk.left), h = std::min<int>(MulDiv(820, dpi, 96), desk.bottom - desk.top);
    window_ = CreateWindowExW(0, kClass, L"Safelight", WS_OVERLAPPEDWINDOW, desk.left + (desk.right - desk.left - w) / 2, desk.top + (desk.bottom - desk.top - h) / 2, w, h, nullptr, nullptr, instance, this);
    const BOOL dark = TRUE;
    const COLORREF caption = RGB(0x17, 0x18, 0x1A), text = RGB(0xF6, 0xF7, 0xF8);
    DwmSetWindowAttribute(window_, DWMWA_USE_IMMERSIVE_DARK_MODE, &dark, sizeof dark);
    DwmSetWindowAttribute(window_, DWMWA_CAPTION_COLOR, &caption, sizeof caption);     // Windows 11; ignored before
    DwmSetWindowAttribute(window_, DWMWA_TEXT_COLOR, &text, sizeof text);

    prints_ = std::make_unique<Prints>();
    workers_ = std::make_unique<Workers>();
    developer_ = std::make_unique<Developer>(*prints_, [this](const std::string& event, Json data) { emit(event, std::move(data)); });
    ShowWindow(window_, show);
    createPage();

    MSG m;
    while (GetMessageW(&m, nullptr, 0, 0) > 0) { TranslateMessage(&m); DispatchMessageW(&m); }
    developer_.reset();
    workers_.reset();
    CloseHandle(only);
    return static_cast<int>(m.wParam);
}

LRESULT CALLBACK App::windowProc(HWND window, UINT m, WPARAM w, LPARAM l) {
    if (m == WM_NCCREATE) {
        auto* app = static_cast<App*>(reinterpret_cast<CREATESTRUCTW*>(l)->lpCreateParams);
        app->window_ = window;
        SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(app));
    }
    auto* app = reinterpret_cast<App*>(GetWindowLongPtrW(window, GWLP_USERDATA));
    return app ? app->message(m, w, l) : DefWindowProcW(window, m, w, l);
}

LRESULT App::message(UINT m, WPARAM w, LPARAM l) {
    switch (m) {
        case kRunOnWindow: {
            std::unique_ptr<std::function<void()>> task(reinterpret_cast<std::function<void()>*>(l));
            (*task)();
            return 0;
        }
        case WM_SIZE:
            if (controller_) {
                RECT r;
                GetClientRect(window_, &r);
                controller_->put_Bounds(r);
                controller_->put_IsVisible(w != SIZE_MINIMIZED);
            }
            return 0;
        case WM_MOVE:
            if (controller_) controller_->NotifyParentWindowPositionChanged();
            return 0;
        case WM_SETFOCUS:
            if (controller_) controller_->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
            return 0;
        case WM_DPICHANGED: {
            const RECT* r = reinterpret_cast<RECT*>(l);
            SetWindowPos(window_, nullptr, r->left, r->top, r->right - r->left, r->bottom - r->top, SWP_NOZORDER | SWP_NOACTIVATE);
            return 0;
        }
        case WM_GETMINMAXINFO: {
            const UINT dpi = GetDpiForWindow(window_);
            reinterpret_cast<MINMAXINFO*>(l)->ptMinTrackSize = {MulDiv(420, dpi, 96), MulDiv(620, dpi, 96)};
            return 0;
        }
        case WM_COPYDATA: {
            const auto* data = reinterpret_cast<COPYDATASTRUCT*>(l);
            if (data->dwData != kOpenFiles) return FALSE;
            const std::wstring list(static_cast<const wchar_t*>(data->lpData), data->cbData / sizeof(wchar_t));
            std::vector<fs::path> files;
            for (size_t a = 0, b; (b = list.find(L'\n', a)) != std::wstring::npos; a = b + 1) files.emplace_back(list.substr(a, b - a));
            if (IsIconic(window_)) ShowWindow(window_, SW_RESTORE);
            SetForegroundWindow(window_);
            receive(files);
            return TRUE;
        }
        case WM_CLOSE:
            if (developer_ && developer_->busy() &&
                MessageBoxW(window_, L"A photo is still being developed. Close Safelight and stop it?", L"Safelight", MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON2) != IDYES) return 0;
            DestroyWindow(window_);
            return 0;
        case WM_DESTROY:
            if (controller_) controller_->Close();
            page_.Reset();
            controller_.Reset();
            PostQuitMessage(0);
            return 0;
        default: return DefWindowProcW(window_, m, w, l);
    }
}

// ---------------------------------------------------------------- page

void App::missingWebView() {
    if (MessageBoxW(window_, L"Safelight needs the Microsoft Edge WebView2 Runtime to draw its window. It is part of Windows 11, but it is missing on this PC.\n\n"
                             L"Open the Microsoft download page now? Install the \"Evergreen Bootstrapper\", then start Safelight again.",
                    L"Safelight", MB_YESNO | MB_ICONINFORMATION) == IDYES)
        ShellExecuteW(window_, L"open", L"https://developer.microsoft.com/microsoft-edge/webview2/#download", nullptr, nullptr, SW_SHOWNORMAL);
    DestroyWindow(window_);
}

void App::createPage() {
    Text version;
    if (FAILED(GetAvailableCoreWebView2BrowserVersionString(nullptr, &version)) || version.view().empty()) { logLine("no WebView2 Runtime"); missingWebView(); return; }
    logLine("WebView2 " + utf8(version.view()));
    auto options = Make<CoreWebView2EnvironmentOptions>();
    std::wstring arguments = L"--autoplay-policy=no-user-gesture-required --disable-features=msSmartScreenProtection,ElasticOverscroll";
    // The automatic tests connect to the page. WebView2 ignores its own variable for this when it runs as administrator.
    wchar_t extra[1024];
    const DWORD length = GetEnvironmentVariableW(L"SAFELIGHT_TEST_BROWSER_ARGUMENTS", extra, 1024);
    if (length > 0 && length < 1024) arguments += L" " + std::wstring(extra, length);
    options->put_AdditionalBrowserArguments(arguments.c_str());
    const fs::path data = dataFolder() / L"webview";
    const HRESULT hr = CreateCoreWebView2EnvironmentWithOptions(nullptr, data.c_str(), options.Get(),
        Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>([this](HRESULT result, ICoreWebView2Environment* environment) -> HRESULT {
            if (FAILED(result) || !environment) { logLine("webview environment failed " + std::to_string(result)); missingWebView(); return S_OK; }
            environment_ = environment;
            return environment->CreateCoreWebView2Controller(window_, Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>([this](HRESULT made, ICoreWebView2Controller* controller) -> HRESULT {
                if (FAILED(made) || !controller) { logLine("webview controller failed " + std::to_string(made)); missingWebView(); return S_OK; }
                controller_ = controller;
                controller_->get_CoreWebView2(&page_);
                setUpPage();
                return S_OK;
            }).Get());
        }).Get());
    if (FAILED(hr)) { logLine("webview failed " + std::to_string(hr)); missingWebView(); }
}

void App::setUpPage() {
    ComPtr<ICoreWebView2Controller2> second;
    if (SUCCEEDED(controller_.As(&second))) second->put_DefaultBackgroundColor({255, 0x17, 0x18, 0x1A});
    RECT r;
    GetClientRect(window_, &r);
    controller_->put_Bounds(r);

    ComPtr<ICoreWebView2Settings> settings;
    page_->get_Settings(&settings);
    settings->put_AreDefaultContextMenusEnabled(FALSE);
    settings->put_AreDevToolsEnabled(FALSE);
    settings->put_IsStatusBarEnabled(FALSE);
    settings->put_IsZoomControlEnabled(FALSE);
    settings->put_AreHostObjectsAllowed(FALSE);
    ComPtr<ICoreWebView2Settings3> s3;
    if (SUCCEEDED(settings.As(&s3))) s3->put_AreBrowserAcceleratorKeysEnabled(FALSE);
    ComPtr<ICoreWebView2Settings4> s4;
    if (SUCCEEDED(settings.As(&s4))) { s4->put_IsGeneralAutofillEnabled(FALSE); s4->put_IsPasswordAutosaveEnabled(FALSE); }
    ComPtr<ICoreWebView2Settings5> s5;
    if (SUCCEEDED(settings.As(&s5))) s5->put_IsPinchZoomEnabled(FALSE);
    ComPtr<ICoreWebView2Settings6> s6;
    if (SUCCEEDED(settings.As(&s6))) s6->put_IsSwipeNavigationEnabled(FALSE);
    ComPtr<ICoreWebView2Settings8> s8;
    if (SUCCEEDED(settings.As(&s8))) s8->put_IsReputationCheckingRequired(FALSE);   // nothing about the user's files leaves the PC

    EventRegistrationToken token;
    page_->AddWebResourceRequestedFilter((std::wstring(kOrigin) + L"/*").c_str(), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
    page_->add_WebResourceRequested(Callback<ICoreWebView2WebResourceRequestedEventHandler>([this](ICoreWebView2*, ICoreWebView2WebResourceRequestedEventArgs* args) -> HRESULT { serve(args); return S_OK; }).Get(), &token);
    page_->add_NavigationStarting(Callback<ICoreWebView2NavigationStartingEventHandler>([](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* args) -> HRESULT {
        Text uri;
        args->get_Uri(&uri);
        if (!uri.view().starts_with(std::wstring(kOrigin) + L"/")) args->put_Cancel(TRUE);
        return S_OK;
    }).Get(), &token);
    page_->add_NewWindowRequested(Callback<ICoreWebView2NewWindowRequestedEventHandler>([](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args) -> HRESULT { return args->put_Handled(TRUE); }).Get(), &token);
    page_->add_PermissionRequested(Callback<ICoreWebView2PermissionRequestedEventHandler>([](ICoreWebView2*, ICoreWebView2PermissionRequestedEventArgs* args) -> HRESULT {
        // The page is the app itself. Windows still asks for, and controls, camera access in its privacy settings.
        COREWEBVIEW2_PERMISSION_KIND kind;
        args->get_PermissionKind(&kind);
        return args->put_State(kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA ? COREWEBVIEW2_PERMISSION_STATE_ALLOW : COREWEBVIEW2_PERMISSION_STATE_DENY);
    }).Get(), &token);
    page_->add_ProcessFailed(Callback<ICoreWebView2ProcessFailedEventHandler>([this](ICoreWebView2*, ICoreWebView2ProcessFailedEventArgs* args) -> HRESULT {
        COREWEBVIEW2_PROCESS_FAILED_KIND kind;
        args->get_ProcessFailedKind(&kind);
        logLine("webview process failed, kind " + std::to_string(kind));
        ready_ = false;
        if (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED) onWindow([this] { controller_.Reset(); page_.Reset(); createPage(); });
        else if (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED) onWindow([this] { if (page_) page_->Reload(); });
        return S_OK;
    }).Get(), &token);
    page_->add_WebMessageReceived(Callback<ICoreWebView2WebMessageReceivedEventHandler>([this](ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs* args) -> HRESULT {
        Text text;
        if (FAILED(args->TryGetWebMessageAsString(&text))) return S_OK;
        auto message = Json::parse(utf8(text.view()));
        if (!message) return S_OK;
        std::vector<fs::path> files;
        ComPtr<ICoreWebView2WebMessageReceivedEventArgs2> more;
        ComPtr<ICoreWebView2ObjectCollectionView> objects;
        if (SUCCEEDED(args->QueryInterface(IID_PPV_ARGS(&more))) && SUCCEEDED(more->get_AdditionalObjects(&objects)) && objects) {
            UINT count = 0;
            objects->get_Count(&count);
            for (UINT i = 0; i < count; ++i) {
                ComPtr<IUnknown> item;
                ComPtr<ICoreWebView2File> file;
                Text path;
                if (SUCCEEDED(objects->GetValueAtIndex(i, &item)) && item && SUCCEEDED(item.As(&file)) && SUCCEEDED(file->get_Path(&path)) && !path.view().empty()) files.emplace_back(path.view());
            }
        }
        handle(*message, std::move(files));
        return S_OK;
    }).Get(), &token);
    page_->Navigate((std::wstring(kOrigin) + L"/").c_str());
    controller_->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
    if (!opened_.empty()) receive(opened_);
}

ComPtr<ICoreWebView2WebResourceResponse> App::response(IStream* body, int status, const std::wstring& type) {
    ComPtr<ICoreWebView2WebResourceResponse> r;
    environment_->CreateWebResourceResponse(body, status, status == 200 ? L"OK" : L"Not Found", (L"Content-Type: " + type + L"\r\nCache-Control: no-store").c_str(), &r);
    return r;
}
ComPtr<ICoreWebView2WebResourceResponse> App::response(const std::string& body, int status, const std::wstring& type) {
    ComPtr<IStream> stream;
    stream.Attach(SHCreateMemStream(reinterpret_cast<const BYTE*>(body.data()), static_cast<UINT>(body.size())));
    return response(stream.Get(), status, type);
}

/// Every address of the page comes here. Only the interface and the app's own picture folders can be read.
void App::serve(ICoreWebView2WebResourceRequestedEventArgs* args) {
    ComPtr<ICoreWebView2WebResourceRequest> request;
    args->get_Request(&request);
    Text uri, method;
    request->get_Uri(&uri);
    request->get_Method(&method);
    std::wstring path(uri.view().substr(std::wstring_view(kOrigin).size()));
    path = path.substr(0, path.find_first_of(L"?#"));

    if (method.view() == L"POST" && path == L"/upload") {
        // A photo from the webcam, or one dragged out of another program, as raw bytes.
        std::string title;
        ComPtr<ICoreWebView2HttpRequestHeaders> headers;
        Text given;
        if (SUCCEEDED(request->get_Headers(&headers)) && SUCCEEDED(headers->GetHeader(L"X-Name", &given))) {
            const std::string coded = utf8(given.view());
            for (size_t i = 0; i < coded.size(); ++i) {
                if (coded[i] == '%' && i + 2 < coded.size()) { title += static_cast<char>(std::strtol(coded.substr(i + 1, 2).c_str(), nullptr, 16)); i += 2; }
                else title += coded[i];
            }
        }
        ComPtr<IStream> body;
        ComPtr<ICoreWebView2Deferral> deferral;
        ComPtr<ICoreWebView2WebResourceRequestedEventArgs> keep = args;
        request->get_Content(&body);
        args->GetDeferral(&deferral);
        const fs::path file = prints_->bench / wide(newId("shot"));
        std::ofstream out(file, std::ios::binary);
        std::vector<char> chunk(1 << 20);
        ULONG got = 0;
        while (body && SUCCEEDED(body->Read(chunk.data(), static_cast<ULONG>(chunk.size()), &got)) && got) out.write(chunk.data(), got);
        out.close();
        workers_->post([this, file, keep, deferral, title] {
            std::string text;
            try {
                SYSTEMTIME t;
                GetLocalTime(&t);
                char name[64];
                sprintf_s(name, "Photo %04d-%02d-%02d %02d.%02d.%02d.jpg", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond);
                text = prints_->take(file, title.empty() ? name : title, true).json().dump();
            } catch (const Trouble& t) { text = Json(Json::Object{{"error", t.code}}).dump(); } catch (const std::exception&) { text = R"({"error":"camera_failed"})"; }
            onWindow([this, text, keep, deferral] { keep->put_Response(response(text, 200, L"application/json").Get()); deferral->Complete(); });
        });
        return;
    }

    if (!path.starts_with(L"/media/")) {
        const std::wstring name = path == L"/" ? L"index.html" : path.substr(1);
        const std::span<const char> data = bundle::find(L"ui/" + name);
        ComPtr<IStream> packed;
        packed.Attach(data.empty() ? nullptr : SHCreateMemStream(reinterpret_cast<const BYTE*>(data.data()), static_cast<UINT>(data.size())));
        args->put_Response((packed ? response(packed.Get(), 200, contentType(name)) : response("", 404, L"text/plain")).Get());
        return;
    }
    fs::path base, rest;
    if (path.starts_with(L"/media/bench/")) { base = prints_->bench; rest = path.substr(13); }
    else if (path.starts_with(L"/media/prints/")) { base = prints_->line; rest = path.substr(14); }
    bool allowed = !base.empty() && path.find(L'%') == std::wstring::npos && path.find(L'\\') == std::wstring::npos && path.find(L':') == std::wstring::npos;
    for (const auto& part : rest) if (part == L"..") allowed = false;
    ComPtr<IStream> stream;
    const fs::path file = base / rest;
    if (allowed && SUCCEEDED(SHCreateStreamOnFileEx(file.c_str(), STGM_READ | STGM_SHARE_DENY_NONE, FILE_ATTRIBUTE_NORMAL, FALSE, nullptr, &stream)))
        args->put_Response(response(stream.Get(), 200, contentType(file)).Get());
    else args->put_Response(response("", 404, L"text/plain").Get());
}

// ---------------------------------------------------------------- messages

void App::send(const Json& message) { if (page_) page_->PostWebMessageAsJson(wide(message.dump()).c_str()); }

void App::later(int id, std::function<Json()> task) {
    workers_->post([this, id, task = std::move(task)] {
        try { answer(id, task()); }
        catch (const Trouble& t) { answer(id, {}, t.code); }
        catch (const std::bad_alloc&) { answer(id, {}, "out_of_memory"); }
        catch (const std::exception& e) { logLine(e.what()); answer(id, {}, "engine_failed"); }
    });
}

Json App::preferences() {
    auto saved = Json::parse(readText(dataFolder() / L"choices.json"));
    return saved && saved->isObject() ? *saved : Json(Json::Object{});
}

void App::handle(const Json& m, std::vector<fs::path> files) {
    const int id = m["id"].integer();
    const std::string method = m["method"].str();
    const Json p = m["params"];
    const std::string item = p["id"].str();
    try {
        if (method == "deviceInfo") {
            later(id, [this] {
                const Gpu& gpu = queryGpu();
                return Json(Json::Object{{"platform", "windows"}, {"version", SAFELIGHT_VERSION}, {"gpu", gpu.available ? Json(gpu.name) : Json()}, {"nativeCamera", false}, {"hasCamera", true},
                    {"canShare", true}, {"canPaste", true}, {"safeArea", Json::Object{{"top", 0}, {"right", 0}, {"bottom", 0}, {"left", 0}}}, {"preferences", preferences()}, {"jobs", developer_->active()}});
            });
        } else if (method == "listHistory") {
            later(id, [this] { return Json(Json::Object{{"items", prints_->list()}}); });
            ready_ = true;
            for (auto& e : early_) emit("received", std::move(e));
            early_.clear();
        } else if (method == "pickImage") {
            const auto chosen = chooseFiles();
            later(id, [this, chosen] { return takeAll(chosen); });
        } else if (method == "dropImages") {
            later(id, [this, files] { return takeAll(files); });
        } else if (method == "pasteImage") {
            const auto found = clipboardFiles();
            if (found.empty()) throw Trouble("nothing_to_paste");
            later(id, [this, found] { return takeAll(found); });
        } else if (method == "discard") {
            later(id, [this, item] { prints_->discard(item); return Json(); });
        } else if (method == "estimate") {
            developer_->estimate(item, p["mode"].str(), p["scale"].integer(1), p["limit"].num(), [this, id](Json result, const std::string& error) { answer(id, std::move(result), error); });
        } else if (method == "enhance") {
            answer(id, Json::Object{{"job", developer_->add(item, p["mode"].str(), p["scale"].integer(1), p["limit"].num())}});
        } else if (method == "cancel") {
            developer_->cancel(p["job"].str());
            answer(id, {});
        } else if (method == "save") {
            save(id, p);
        } else if (method == "share") {
            const std::string format = p["format"].str("png");
            const int quality = std::clamp(p["quality"].integer(92), 1, 100);
            const std::wstring name = title(item);
            workers_->post([this, id, item, format, quality, name] {
                try {
                    std::error_code e;
                    const fs::path folder = prints_->bench / L"shared";
                    fs::remove_all(folder, e);
                    fs::create_directories(folder, e);
                    const fs::path file = folder / (name + L"." + wide(format));
                    write(item, format, quality, file);
                    onWindow([this, id, file, name] { shareFile(window_, file, name); answer(id, {}); });
                } catch (const Trouble& t) { answer(id, {}, t.code); } catch (const std::exception&) { answer(id, {}, "engine_failed"); }
            });
        } else if (method == "region") {
            later(id, [this, p] { return region(p); });
        } else if (method == "deleteHistory") {
            later(id, [this, item] { { std::lock_guard guard(viewLock_); viewKey_.clear(); view_ = {}; } prints_->remove(item); return Json(); });
        } else if (method == "restoreHistory") {
            later(id, [this, item] { return prints_->restore(item); });
        } else if (method == "setPreference") {
            Json all = preferences();
            all.set(p["key"].str(), p["value"]);
            writeText(dataFolder() / L"choices.json", all.dump());
            answer(id, {});
        } else if (method == "daylight") {
            const bool on = p["on"].boolean();
            const BOOL dark = !on;
            // The title bar takes the colour of the page. The darkroom sends none and gets its own two.
            auto colour = [](const std::string& hex, COLORREF other) {
                if (hex.size() != 7 || hex[0] != '#') return other;
                const long v = std::strtol(hex.c_str() + 1, nullptr, 16);
                return RGB((v >> 16) & 255, (v >> 8) & 255, v & 255);
            };
            const COLORREF caption = colour(p["caption"].str(), on ? RGB(0xF3, 0xEE, 0xE3) : RGB(0x12, 0x0A, 0x08));
            const COLORREF text = colour(p["text"].str(), on ? RGB(0x1C, 0x19, 0x17) : RGB(0xF7, 0xC7, 0x9B));
            DwmSetWindowAttribute(window_, DWMWA_USE_IMMERSIVE_DARK_MODE, &dark, sizeof dark);
            DwmSetWindowAttribute(window_, DWMWA_CAPTION_COLOR, &caption, sizeof caption);
            DwmSetWindowAttribute(window_, DWMWA_TEXT_COLOR, &text, sizeof text);
            answer(id, {});
        } else answer(id, {});              // haptic, leave and the native camera exist only on phones
    } catch (const Trouble& t) { answer(id, {}, t.code); } catch (const std::exception& e) { logLine(e.what()); answer(id, {}, "engine_failed"); }
}

// ---------------------------------------------------------------- photos in

std::vector<fs::path> App::chooseFiles() {
    std::vector<fs::path> out;
    ComPtr<IFileOpenDialog> dialog;
    if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&dialog)))) return out;
    const COMDLG_FILTERSPEC types[] = {{L"Pictures", L"*.jpg;*.jpeg;*.jfif;*.png;*.webp;*.bmp"}, {L"All files", L"*.*"}};
    dialog->SetFileTypes(2, types);
    dialog->SetTitle(L"Choose one or more photos");
    DWORD options = 0;
    dialog->GetOptions(&options);
    dialog->SetOptions(options | FOS_ALLOWMULTISELECT | FOS_FILEMUSTEXIST | FOS_FORCEFILESYSTEM);
    ComPtr<IShellItemArray> items;
    if (FAILED(dialog->Show(window_)) || FAILED(dialog->GetResults(&items))) return out;
    DWORD count = 0;
    items->GetCount(&count);
    for (DWORD i = 0; i < std::min<DWORD>(count, 60); ++i) {
        ComPtr<IShellItem> item;
        Text path;
        if (SUCCEEDED(items->GetItemAt(i, &item)) && SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &path))) out.emplace_back(path.view());
    }
    return out;
}

/// Files copied in Explorer, or a picture copied in any program.
std::vector<fs::path> App::clipboardFiles() {
    std::vector<fs::path> out;
    if (!OpenClipboard(window_)) return out;
    struct Close { ~Close() { CloseClipboard(); } } close;
    if (HANDLE drop = GetClipboardData(CF_HDROP)) {
        const UINT count = DragQueryFileW(static_cast<HDROP>(drop), UINT_MAX, nullptr, 0);
        for (UINT i = 0; i < std::min(count, 60u); ++i) {
            std::wstring path(DragQueryFileW(static_cast<HDROP>(drop), i, nullptr, 0) + 1, L'\0');
            path.resize(DragQueryFileW(static_cast<HDROP>(drop), i, path.data(), static_cast<UINT>(path.size())));
            out.emplace_back(path);
        }
        return out;
    }
    auto store = [&](const wchar_t* name, const std::vector<std::pair<const void*, size_t>>& parts) {
        std::error_code e;
        const fs::path folder = prints_->bench / wide(newId("paste"));
        fs::create_directories(folder, e);
        std::ofstream f(folder / name, std::ios::binary);
        for (auto [data, size] : parts) f.write(static_cast<const char*>(data), static_cast<std::streamsize>(size));
        out.push_back(folder / name);
    };
    // PNG first, because it keeps transparency.
    if (HANDLE png = GetClipboardData(RegisterClipboardFormatW(L"PNG"))) {
        if (const void* data = GlobalLock(png)) { store(L"Pasted picture.png", {{data, GlobalSize(png)}}); GlobalUnlock(png); return out; }
    }
    if (HANDLE dib = GetClipboardData(CF_DIB)) {
        if (const auto* info = static_cast<const BITMAPINFOHEADER*>(GlobalLock(dib))) {
            const size_t size = GlobalSize(dib);
            DWORD offset = info->biSize + (info->biClrUsed ? info->biClrUsed : info->biBitCount <= 8 ? 1u << info->biBitCount : 0u) * 4;
            if (info->biSize == sizeof(BITMAPINFOHEADER) && info->biCompression == BI_BITFIELDS) offset += 12;
            BITMAPFILEHEADER head{};
            head.bfType = 0x4D42;
            head.bfOffBits = sizeof head + offset;
            head.bfSize = static_cast<DWORD>(sizeof head + size);
            store(L"Pasted picture.bmp", {{&head, sizeof head}, {info, size}});
            GlobalUnlock(dib);
        }
    }
    return out;
}

Json App::takeAll(const std::vector<fs::path>& files) {
    Json::Array images, problems;
    for (const auto& f : files) {
        const std::string name = utf8(f.filename().wstring());
        try { images.push_back(prints_->take(f, name, false).json()); }
        catch (const Trouble& t) { problems.push_back(Json::Object{{"name", name}, {"code", t.code}}); }
        catch (const std::bad_alloc&) { problems.push_back(Json::Object{{"name", name}, {"code", "out_of_memory"}}); }
        catch (const std::exception& e) { logLine(e.what()); problems.push_back(Json::Object{{"name", name}, {"code", "damaged_file"}}); }
    }
    return Json::Object{{"images", images}, {"problems", problems}};
}
void App::receive(const std::vector<fs::path>& files) {
    if (files.empty()) return;
    if (ready_) emit("receiving", Json::Object{{"count", static_cast<int>(files.size())}});
    workers_->post([this, files] { emit("received", takeAll(files)); });
}

// ---------------------------------------------------------------- photos out

/// Real pixels for the part of a picture that is on the screen.
Json App::region(const Json& p) {
    const std::string id = p["id"].str(), which = p["which"].str();
    const fs::path file = prints_->folder(id) / (which == "before" ? L"original" : L"result.png");
    Picture part;
    {
        std::lock_guard guard(viewLock_);
        const std::string key = id + which;
        Picture other;
        const Picture* all = &view_;
        if (which == "before") { other = readPicture(file); all = &other; }
        else if (viewKey_ != key) { view_ = {}; view_ = readPicture(file); viewKey_ = key; }
        const int x = std::clamp(static_cast<int>(p["x"].num() * all->width), 0, all->width - 1), y = std::clamp(static_cast<int>(p["y"].num() * all->height), 0, all->height - 1);
        part = cutPicture(*all, x, y, std::clamp(static_cast<int>(p["w"].num() * all->width), 1, all->width - x), std::clamp(static_cast<int>(p["h"].num() * all->height), 1, all->height - y),
                          std::clamp(p["size"].integer(1024), 64, 4096));
    }
    const fs::path folder = prints_->bench / L"views";
    std::error_code e;
    fs::create_directories(folder, e);
    for (const auto& old : fs::directory_iterator(folder, e))
        if (fs::file_time_type::clock::now() - old.last_write_time(e) > std::chrono::seconds(30)) fs::remove(old.path(), e);
    const fs::path out = folder / (wide(newId("v")) + (part.alpha ? L".png" : L".jpg"));
    writePreview(out, part);
    return Json::Object{{"url", mediaUrl(out)}};
}

std::wstring App::title(const std::string& print) {
    std::wstring name = fs::path(wide(prints_->describe(print)["name"].str("Photo"))).stem().wstring();
    for (wchar_t& c : name) if (c < 32 || wcschr(L"\\/:*?\"<>|", c)) c = L'_';
    return name.substr(0, 120) + L" (Safelight)";
}

void App::write(const std::string& print, const std::string& format, int quality, const fs::path& to) {
    const fs::path result = prints_->folder(print) / L"result.png";
    // Written under another name first, so a full disk never leaves half a picture.
    fs::path fresh = to;
    fresh += L".part";
    std::error_code e;
    try {
        if (format == "png") { if (!CopyFileW(result.c_str(), fresh.c_str(), FALSE)) throw writeTrouble(GetLastError()); }
        else {
            const Picture p = readPicture(result);
            if (format == "webp") writeWebp(fresh, p, quality); else writeJpeg(fresh, p, quality);
        }
        if (!MoveFileExW(fresh.c_str(), to.c_str(), MOVEFILE_REPLACE_EXISTING)) throw writeTrouble(GetLastError());
    } catch (...) { fs::remove(fresh, e); throw; }
}

void App::save(int id, const Json& p) {
    const std::string item = p["id"].str(), format = p["format"].str("png");
    const int quality = std::clamp(p["quality"].integer(92), 1, 100);
    const fs::path origin = wide(prints_->describe(item)["origin"].str());
    ComPtr<IFileSaveDialog> dialog;
    if (FAILED(CoCreateInstance(CLSID_FileSaveDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&dialog)))) throw Trouble("cannot_write");
    const COMDLG_FILTERSPEC type = format == "jpg" ? COMDLG_FILTERSPEC{L"JPG picture", L"*.jpg"} : format == "webp" ? COMDLG_FILTERSPEC{L"WebP picture", L"*.webp"} : COMDLG_FILTERSPEC{L"PNG picture", L"*.png"};
    dialog->SetFileTypes(1, &type);
    dialog->SetDefaultExtension(wide(format).c_str());
    dialog->SetFileName((title(item) + L"." + wide(format)).c_str());
    ComPtr<IShellItem> pictures, chosen;
    if (SUCCEEDED(SHGetKnownFolderItem(FOLDERID_Pictures, KF_FLAG_DEFAULT, nullptr, IID_PPV_ARGS(&pictures)))) dialog->SetDefaultFolder(pictures.Get());
    DWORD options = 0;
    dialog->GetOptions(&options);
    dialog->SetOptions(options | FOS_OVERWRITEPROMPT | FOS_FORCEFILESYSTEM);
    Text path;
    if (FAILED(dialog->Show(window_)) || FAILED(dialog->GetResult(&chosen)) || FAILED(chosen->GetDisplayName(SIGDN_FILESYSPATH, &path))) { answer(id, Json::Object{{"saved", false}, {"where", ""}}); return; }
    fs::path to(path.view());
    later(id, [this, item, format, quality, to, origin]() mutable {
        // The photo that was opened is never replaced, even when the user picks its name.
        std::error_code e;
        for (int n = 2; !origin.empty() && fs::exists(to, e) && fs::equivalent(to, origin, e); ++n) to.replace_filename(to.stem().wstring() + L" " + std::to_wstring(n) + to.extension().wstring());
        write(item, format, quality, to);
        return Json(Json::Object{{"saved", true}, {"where", utf8((to.parent_path().filename() / to.filename()).wstring())}});
    });
}

}  // namespace

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int show) {
    // Libraries are only loaded from the system and never from the folder a photo
    // or the program itself lies in, which is often the downloads folder.
    SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (FAILED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE))) return 1;
    int code = 0;
    {
        App app;
        code = app.run(instance, show);
    }
    CoUninitialize();
    return code;
}
