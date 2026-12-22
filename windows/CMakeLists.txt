cmake_minimum_required(VERSION 3.24)
cmake_policy(SET CMP0091 NEW)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
project(Safelight VERSION 1.0.0 LANGUAGES C CXX RC)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
get_filename_component(REPO "${CMAKE_CURRENT_SOURCE_DIR}/.." ABSOLUTE)
set(THIRD "${REPO}/third_party")

# zlib: only the compressor and its helpers are needed.
set(ZLIB_DIR "${THIRD}/zlib-1.3.2")
add_library(zlib_static STATIC
    ${ZLIB_DIR}/adler32.c ${ZLIB_DIR}/crc32.c ${ZLIB_DIR}/deflate.c ${ZLIB_DIR}/trees.c ${ZLIB_DIR}/zutil.c)
target_include_directories(zlib_static PUBLIC ${ZLIB_DIR})

# libwebp: library only, no command line tools.
foreach(option ANIM_UTILS CWEBP DWEBP GIF2WEBP IMG2WEBP VWEBP WEBPINFO LIBWEBPMUX WEBPMUX EXTRAS)
    set(WEBP_BUILD_${option} OFF CACHE BOOL "" FORCE)
endforeach()
add_subdirectory(${THIRD}/libwebp-1.6.0 ${CMAKE_BINARY_DIR}/libwebp EXCLUDE_FROM_ALL)

file(GLOB SOURCES CONFIGURE_DEPENDS src/*.cpp src/*.h)
add_executable(Safelight WIN32 ${SOURCES} res/app.rc res/app.manifest)
target_include_directories(Safelight PRIVATE src res ${THIRD}/webview2/build/native/include)
target_compile_definitions(Safelight PRIVATE UNICODE _UNICODE NOMINMAX WIN32_LEAN_AND_MEAN
    WINVER=0x0A00 _WIN32_WINNT=0x0A00 NTDDI_VERSION=0x0A00000B)
target_compile_options(Safelight PRIVATE /W4 /utf-8 /permissive- /EHsc)
target_link_libraries(Safelight PRIVATE
    zlib_static webp
    ${THIRD}/webview2/build/native/x64/WebView2LoaderStatic.lib
    windowscodecs shlwapi shell32 ole32 oleaut32 user32 gdi32 dwmapi dxgi version runtimeobject)
