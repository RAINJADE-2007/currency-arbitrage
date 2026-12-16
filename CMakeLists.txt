cmake_minimum_required(VERSION 3.16)

# MinGW may fail even the compiler probe when the Windows TEMP path contains
# non-ASCII characters. Pass assembly through a pipe before project() probes GCC.
if(CMAKE_HOST_WIN32)
    set(_mingw_driver "g[+][+](-[0-9.]+)?([.]exe)?$")
    if(CMAKE_GENERATOR MATCHES "^MinGW" OR CMAKE_CXX_COMPILER MATCHES "${_mingw_driver}"
       OR "$ENV{CXX}" MATCHES "${_mingw_driver}")
        string(APPEND CMAKE_CXX_FLAGS_INIT " -pipe")
    endif()
    unset(_mingw_driver)
endif()
project(currency_arbitrage LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 11)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

add_library(arbitrage_core STATIC
    src/dag.cpp
    src/solver_common.cpp
    src/search.cpp
    src/graph.cpp
    src/detector.cpp
    src/cycle.cpp
    src/data_io.cpp
)
target_include_directories(arbitrage_core PUBLIC include)

add_executable(arbitrage src/main.cpp)
add_executable(arbitrage_web web/bridge.cpp)
target_link_libraries(arbitrage PRIVATE arbitrage_core)
target_link_libraries(arbitrage_web PRIVATE arbitrage_core)

include(CTest)
set(project_targets arbitrage_core arbitrage arbitrage_web)
if(BUILD_TESTING)
    add_executable(arbitrage_tests tests/core.cpp)
    target_link_libraries(arbitrage_tests PRIVATE arbitrage_core)
    list(APPEND project_targets arbitrage_tests)
    add_test(NAME core COMMAND arbitrage_tests)
endif()

foreach(target IN LISTS project_targets)
    if(MINGW AND NOT "${target}" STREQUAL "arbitrage_core")
        target_link_options(${target} PRIVATE -static $<$<CONFIG:Release>:-s> $<$<CONFIG:Release>:-Wl,--no-insert-timestamp>)
    endif()
    if(MSVC)
        target_compile_options(${target} PRIVATE /W4 /utf-8)
    else()
        target_compile_options(${target} PRIVATE -Wall -Wextra -Wpedantic)
    endif()
endforeach()
