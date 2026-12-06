cmake_minimum_required(VERSION 3.16)
file(TO_CMAKE_PATH "$ENV{WAVESHARE_FACTORY}" factory)
if(NOT EXISTS "${factory}/components/esp_bsp/bsp_display.c")
    message(FATAL_ERROR "Set WAVESHARE_FACTORY to the ESP32-S3-Touch-LCD-3.5B 01_factory project")
endif()
set(EXTRA_COMPONENT_DIRS "${factory}/components/XPowersLib" "${factory}/components/esp32-camera")
set(COMPONENTS main)
set(IDF_TARGET esp32s3)
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(circuit_lab)

# Existing build directories can still enable LVGL's unused single-character IME.
# Its unpatched LVGL 8.4 source does not compile with the ESP-IDF 5.5 toolchain.
if(CONFIG_LV_USE_IME_PINYIN)
    idf_component_get_property(lvgl lvgl__lvgl COMPONENT_LIB)
    get_target_property(lvgl_sources ${lvgl} SOURCES)
    list(FILTER lvgl_sources EXCLUDE REGEX "lv_ime_pinyin[.]c$")
    set_property(TARGET ${lvgl} PROPERTY SOURCES "${lvgl_sources}")
endif()
