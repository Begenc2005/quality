# Tests of the shared core on Linux:
#   cmake -S core/tests -B build/core && cmake --build build/core && ctest --test-dir build/core
cmake_minimum_required(VERSION 3.22)
project(SafelightCoreTests CXX)
set(CMAKE_CXX_STANDARD 20)
if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release)
endif()
get_filename_component(REPO "${CMAKE_CURRENT_SOURCE_DIR}/../.." ABSOLUTE)
find_package(ZLIB REQUIRED)
find_package(Threads REQUIRED)
enable_testing()

add_library(core STATIC ../json.cpp ../plan.cpp ../pixels.cpp ../png_writer.cpp)
target_include_directories(core PUBLIC ..)
target_link_libraries(core PUBLIC ZLIB::ZLIB Threads::Threads)
target_compile_options(core PUBLIC -Wall -Wextra -Wshadow)

add_executable(core_test core_test.cpp)
target_link_libraries(core_test PRIVATE core)
add_test(NAME core COMMAND core_test ${CMAKE_BINARY_DIR})

set(ncnn_DIR ${REPO}/third_party/ncnn-20261020-ubuntu-2404/lib/cmake/ncnn)
if(EXISTS ${ncnn_DIR})
    find_package(ncnn REQUIRED)
    add_executable(engine_tool engine_tool.cpp ../upscaler.cpp)
    target_link_libraries(engine_tool PRIVATE core ncnn)
endif()
