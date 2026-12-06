#include "bsp_axp2101.h"
#include "bsp_display.h"
#include "bsp_i2c.h"
#include "esp_io_expander_tca9554.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

extern "C" void terminal_start(esp_lcd_panel_io_handle_t io, esp_lcd_panel_handle_t panel);

static constexpr unsigned width = 320;
static constexpr unsigned height = 480;
static i2c_master_dev_handle_t touch;

extern "C" bool board_touch(uint16_t *x, uint16_t *y)
{
    // AXS15231B reports up to two 6-byte contacts after its 2-byte header.
    uint8_t reply[14];
    static const uint8_t read_points[] = {0xb5, 0xab, 0xa5, 0x5a, 0, 0, 0, sizeof(reply), 0, 0, 0};
    ESP_ERROR_CHECK(i2c_master_transmit_receive(touch, read_points, sizeof(read_points),
                                                reply, sizeof(reply), 100));
    if (reply[0] == 0xff || reply[1] == 0 || reply[1] > 2 || (reply[2] >> 6) == 1) {
        return false;
    }
    *x = ((reply[2] & 0x0f) << 8) | reply[3];
    *y = ((reply[4] & 0x0f) << 8) | reply[5];
    return *x < width && *y < height;
}

extern "C" void app_main(void)
{
    auto bus = bsp_i2c_init();
    ESP_ERROR_CHECK(bsp_axp2101_init(bus));
    esp_io_expander_handle_t expander;
    ESP_ERROR_CHECK(esp_io_expander_new_i2c_tca9554(bus, ESP_IO_EXPANDER_I2C_TCA9554_ADDRESS_000, &expander));
    ESP_ERROR_CHECK(esp_io_expander_set_dir(expander, IO_EXPANDER_PIN_NUM_1, IO_EXPANDER_OUTPUT));
    ESP_ERROR_CHECK(esp_io_expander_set_level(expander, IO_EXPANDER_PIN_NUM_1, 0));
    vTaskDelay(pdMS_TO_TICKS(100));
    ESP_ERROR_CHECK(esp_io_expander_set_level(expander, IO_EXPANDER_PIN_NUM_1, 1));
    vTaskDelay(pdMS_TO_TICKS(200));

    esp_lcd_panel_io_handle_t io;
    esp_lcd_panel_handle_t panel;
    bsp_display_init(&io, &panel, width * 16 * sizeof(uint16_t));
    i2c_device_config_t cfg = {};
    cfg.dev_addr_length = I2C_ADDR_BIT_LEN_7;
    cfg.device_address = 0x3b;
    cfg.scl_speed_hz = 400000;
    ESP_ERROR_CHECK(i2c_master_bus_add_device(bus, &cfg, &touch));
    bsp_display_brightness_init();
    bsp_display_set_brightness(100);
    terminal_start(io, panel);
}
