cmake_minimum_required(VERSION 3.24)
cmake_policy(SET CMP0091 NEW)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
project(Safelight VERSION 1.0.2 LANGUAGES C CXX RC)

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

# Everything the app needs goes into the one Safelight.exe as resources: the interface, the engine
# and the models. bundle.rc packs the files, bundle_files.inc tells bundle.cpp their names.
if(NOT EXISTS "${REPO}/ui/dist/index.html")
    message(FATAL_ERROR "Build the interface first: npm ci && npm run build in ui/")
endif()
file(GLOB_RECURSE UI_FILES CONFIGURE_DEPENDS RELATIVE "${REPO}/ui/dist" "${REPO}/ui/dist/*")
set(BUNDLE_RC "")
set(BUNDLE_TABLE "")
set(BUNDLE_SOURCES "")
set(BUNDLE_ID 1000)
macro(bundle_file name source)
    if(NOT EXISTS "${source}")
        message(FATAL_ERROR "Missing file: ${source}. Run scripts/fetch_components.py first.")
    endif()
    math(EXPR BUNDLE_ID "${BUNDLE_ID} + 1")
    string(APPEND BUNDLE_RC "${BUNDLE_ID} RCDATA \"${source}\"\n")
    string(APPEND BUNDLE_TABLE "{L\"${name}\", ${BUNDLE_ID}},\n")
    list(APPEND BUNDLE_SOURCES "${source}")
endmacro()
foreach(file ${UI_FILES})
    bundle_file("ui/${file}" "${REPO}/ui/dist/${file}")
endforeach()
bundle_file("ui/THIRD_PARTY_LICENSES.md" "${REPO}/THIRD_PARTY_LICENSES.md")
foreach(file realesrgan-ncnn-vulkan.exe vcomp140.dll)
    bundle_file("engine/${file}" "${THIRD}/engine/${file}")
endforeach()
foreach(model realesrgan-x4plus realesrgan-x4plus-anime realesr-animevideov3-x4)
    bundle_file("models/${model}.param" "${REPO}/models/${model}.param")
    bundle_file("models/${model}.bin" "${REPO}/models/${model}.bin")
endforeach()
set(BUNDLE "${CMAKE_BINARY_DIR}/bundle")
file(CONFIGURE OUTPUT "${BUNDLE}/bundle.rc" CONTENT "${BUNDLE_RC}" @ONLY)
file(CONFIGURE OUTPUT "${BUNDLE}/bundle_files.inc" CONTENT "${BUNDLE_TABLE}" @ONLY)
set_source_files_properties("${BUNDLE}/bundle.rc" PROPERTIES OBJECT_DEPENDS "${BUNDLE_SOURCES}")

file(GLOB SOURCES CONFIGURE_DEPENDS src/*.cpp src/*.h)
set(CORE ${REPO}/core)
add_executable(Safelight WIN32 ${SOURCES} res/app.rc res/app.manifest "${BUNDLE}/bundle.rc"
    ${CORE}/json.cpp ${CORE}/plan.cpp ${CORE}/pixels.cpp ${CORE}/png_writer.cpp)
target_include_directories(Safelight PRIVATE res "${BUNDLE}" ${THIRD}/webview2/build/native/include)
target_compile_definitions(Safelight PRIVATE UNICODE _UNICODE NOMINMAX WIN32_LEAN_AND_MEAN
    WINVER=0x0A00 _WIN32_WINNT=0x0A00 NTDDI_VERSION=0x0A00000B SAFELIGHT_VERSION="${PROJECT_VERSION}")
target_compile_options(Safelight PRIVATE /W4 /utf-8 /permissive- /EHsc)
target_link_libraries(Safelight PRIVATE
    zlib_static webp
    ${THIRD}/webview2/build/native/x64/WebView2LoaderStatic.lib
    advapi32 windowscodecs shlwapi shell32 ole32 oleaut32 user32 gdi32 dwmapi dxgi version runtimeobject)
# The libraries of Windows are taken from System32 only, never from the folder of the program.
target_link_options(Safelight PRIVATE /DEPENDENTLOADFLAG:0x800)
