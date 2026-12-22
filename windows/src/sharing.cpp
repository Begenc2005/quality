#include "sharing.h"

#include <shlobj.h>
#include <shobjidl_core.h>

#include <winrt/Windows.ApplicationModel.DataTransfer.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Storage.h>

using namespace winrt;
using namespace winrt::Windows::ApplicationModel::DataTransfer;

void showInExplorer(const fs::path& file) {
    PIDLIST_ABSOLUTE item = nullptr;
    if (SUCCEEDED(SHParseDisplayName(file.c_str(), nullptr, &item, 0, nullptr))) {
        SHOpenFolderAndSelectItems(item, 0, nullptr, 0);
        CoTaskMemFree(item);
    }
}

void shareFile(HWND window, const fs::path& file, const std::wstring& title) {
    try {
        static event_token token{};
        auto interop = get_activation_factory<DataTransferManager, IDataTransferManagerInterop>();
        DataTransferManager manager{nullptr};
        check_hresult(interop->GetForWindow(window, guid_of<DataTransferManager>(), put_abi(manager)));
        if (token) manager.DataRequested(token);
        token = manager.DataRequested([file, title](const DataTransferManager&, const DataRequestedEventArgs& args) -> fire_and_forget {
            const auto request = args.Request();
            const auto deferral = request.GetDeferral();
            const hstring path{file.wstring()}, name{title};
            try {
                request.Data().Properties().Title(name);
                const auto item = co_await winrt::Windows::Storage::StorageFile::GetFileFromPathAsync(path);
                request.Data().SetStorageItems(single_threaded_vector<winrt::Windows::Storage::IStorageItem>({item}));
            } catch (const hresult_error& e) { request.FailWithDisplayText(e.message()); }
            deferral.Complete();
        });
        check_hresult(interop->ShowShareUIForWindow(window));
    } catch (const hresult_error&) {
        showInExplorer(file);
    }
}
