file(TO_CMAKE_PATH "$ENV{WAVESHARE_FACTORY}/components/esp_bsp" bsp)
idf_component_register(
    SRCS board.cpp board_font.c board_inquiry.c board_photo.cpp board_pinyin_keyboard.c cloud.c cloud_circuit.c lab.c lab_circuit.c lab_proposal.c lab_workspaces.c main_ui.c microphone.c network.c settings_entry.c usb_setup.c
         "${bsp}/bsp_display.c" "${bsp}/bsp_axp2101.cpp" "${bsp}/bsp_i2c.c"
    INCLUDE_DIRS "." "${bsp}"
    PRIV_REQUIRES XPowersLib esp_lcd driver esp_timer esp_psram esp_http_client
                  esp_http_server esp_wifi esp_netif nvs_flash esp-tls mbedtls json esp_driver_usb_serial_jtag esp32-camera
    EMBED_FILES board_glyphs.bin ui_small.bin ui_heading.bin
)
