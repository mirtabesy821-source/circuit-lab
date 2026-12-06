file(TO_CMAKE_PATH "$ENV{WAVESHARE_FACTORY}/components/esp_bsp" bsp)
idf_component_register(
    SRCS "board.cpp" "terminal.c" "${bsp}/bsp_display.c"
         "${bsp}/bsp_axp2101.cpp" "${bsp}/bsp_i2c.c"
    INCLUDE_DIRS "." "${bsp}"
    PRIV_REQUIRES XPowersLib esp_lcd driver esp_timer esp_psram esp_driver_usb_serial_jtag
)
