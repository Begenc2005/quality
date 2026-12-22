#include <windows.h>
#include <wrl.h>
#include <WebView2.h>
#include <string>
using namespace Microsoft::WRL;
static ComPtr<ICoreWebView2Controller> g_controller;
static LRESULT CALLBACK proc(HWND h, UINT m, WPARAM w, LPARAM l) {
    if (m == WM_SIZE && g_controller) { RECT r; GetClientRect(h, &r); g_controller->put_Bounds(r); }
    if (m == WM_DESTROY) PostQuitMessage(0);
    return DefWindowProcW(h, m, w, l);
}
int WINAPI wWinMain(HINSTANCE inst, HINSTANCE, PWSTR, int show) {
    (void)CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    WNDCLASSW wc{}; wc.lpfnWndProc = proc; wc.hInstance = inst; wc.lpszClassName = L"SafelightWindow";
    RegisterClassW(&wc);
    HWND hwnd = CreateWindowW(L"SafelightWindow", L"Safelight", WS_OVERLAPPEDWINDOW, CW_USEDEFAULT, CW_USEDEFAULT, 1280, 800, nullptr, nullptr, inst, nullptr);
    ShowWindow(hwnd, show);
    CreateCoreWebView2EnvironmentWithOptions(nullptr, nullptr, nullptr,
        Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>([hwnd](HRESULT, ICoreWebView2Environment* env) -> HRESULT {
            if (!env) return S_OK;
            return env->CreateCoreWebView2Controller(hwnd, Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>([hwnd](HRESULT, ICoreWebView2Controller* c) -> HRESULT {
                if (!c) return S_OK;
                g_controller = c; RECT r; GetClientRect(hwnd, &r); c->put_Bounds(r);
                ComPtr<ICoreWebView2> web; c->get_CoreWebView2(&web);
                return web->NavigateToString(L"<body style='background:#120A08;color:#FF9A3C'>Safelight");
            }).Get());
        }).Get());
    MSG msg; while (GetMessageW(&msg, nullptr, 0, 0)) { TranslateMessage(&msg); DispatchMessageW(&msg); }
    return 0;
}
