#include <stdbool.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "driver/usb_serial_jtag.h"
#include "esp_attr.h"
#include "esp_check.h"
#include "esp_heap_caps.h"
#include "esp_lcd_panel_io.h"
#include "esp_lcd_panel_ops.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "miniz.h"

#include "terminal_splash.h"

enum {
    PANEL_WIDTH = 320,
    PANEL_HEIGHT = 480,
    STRIP_HEIGHT = 16,
    STRIP_BYTES = PANEL_WIDTH * STRIP_HEIGHT * 2,
    FRAME_BYTES = PANEL_WIDTH * PANEL_HEIGHT * 2,
    MAX_PACKET = 308000,
};

extern bool board_touch(uint16_t *x, uint16_t *y);

static uint8_t *pixels;
static uint8_t *strip;
static tinfl_decompressor *decoder;
static SemaphoreHandle_t transfer_done;
static atomic_bool displaying_browser;

static bool IRAM_ATTR transferred(esp_lcd_panel_io_handle_t io,
                                  esp_lcd_panel_io_event_data_t *event,
                                  void *context)
{
    BaseType_t woken = pdFALSE;
    xSemaphoreGiveFromISR((SemaphoreHandle_t)context, &woken);
    return woken == pdTRUE;
}

static void flush_screen(esp_lcd_panel_handle_t panel)
{
    // In QSPI mode this AXS15231B uses RAMWR at row 0 and RAMWRC for subsequent strips.
    for (int y = 0; y < PANEL_HEIGHT; y += STRIP_HEIGHT) {
        memcpy(strip, pixels + y * PANEL_WIDTH * 2, STRIP_BYTES);
        ESP_ERROR_CHECK(esp_lcd_panel_draw_bitmap(panel, 0, y, PANEL_WIDTH,
                                                  y + STRIP_HEIGHT, strip));
        ESP_ERROR_CHECK(xSemaphoreTake(transfer_done, pdMS_TO_TICKS(1000)) == pdTRUE
                        ? ESP_OK : ESP_ERR_TIMEOUT);
    }
}

static bool decode_frame(const uint8_t *payload, size_t length)
{
    size_t consumed = length;
    size_t produced = FRAME_BYTES;
    tinfl_init(decoder);
    tinfl_status result = tinfl_decompress(decoder, payload, &consumed, pixels, pixels,
                                          &produced, TINFL_FLAG_PARSE_ZLIB_HEADER |
                                          TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF);
    return result == TINFL_STATUS_DONE && consumed == length && produced == FRAME_BYTES;
}

static void show_connection_screen(esp_lcd_panel_handle_t panel)
{
    atomic_store(&displaying_browser, false);
    ESP_ERROR_CHECK(decode_frame(terminal_splash, sizeof(terminal_splash))
                    ? ESP_OK : ESP_ERR_INVALID_CRC);
    flush_screen(panel);
}

static bool send_line(const char *message)
{
    size_t size = strlen(message);
    return usb_serial_jtag_write_bytes(message, size, pdMS_TO_TICKS(100)) == (int)size;
}

static void touch_task(void *argument)
{
    bool pressed = false;
    uint16_t last_x = 0, last_y = 0;
    while (true) {
        if (!atomic_load(&displaying_browser)) {
            pressed = false;
            vTaskDelay(pdMS_TO_TICKS(50));
            continue;
        }
        uint16_t x = last_x, y = last_y;
        bool down = board_touch(&x, &y);
        if (down != pressed || (down && (x != last_x || y != last_y))) {
            char line[32];
            char action = !down ? 'U' : (pressed ? 'M' : 'D');
            snprintf(line, sizeof(line), "TOUCH %c %u %u\n", action,
                     down ? x : last_x, down ? y : last_y);
            if (send_line(line)) {
                pressed = down;
                last_x = x;
                last_y = y;
            }
        }
        vTaskDelay(pdMS_TO_TICKS(20));
    }
}

static bool read_exact(uint8_t *dest, size_t count)
{
    while (count > 0) {
        int length = usb_serial_jtag_read_bytes(dest, count, pdMS_TO_TICKS(1500));
        if (length <= 0) return false;
        dest += length;
        count -= length;
    }
    return true;
}

static bool wait_for_header(TickType_t idle_timeout)
{
    const uint8_t magic[] = {'X', 'W', 'D', '1'};
    size_t matched = 0;
    while (matched < sizeof(magic)) {
        uint8_t byte;
        if (usb_serial_jtag_read_bytes(&byte, 1, idle_timeout) != 1) return false;
        matched = byte == magic[matched] ? matched + 1 : (byte == magic[0]);
    }
    return true;
}

void terminal_start(esp_lcd_panel_io_handle_t io, esp_lcd_panel_handle_t panel)
{
    pixels = heap_caps_malloc(FRAME_BYTES, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    uint8_t *payload = heap_caps_malloc(MAX_PACKET, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    strip = heap_caps_malloc(STRIP_BYTES, MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL);
    decoder = heap_caps_malloc(sizeof(*decoder), MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    transfer_done = xSemaphoreCreateBinary();
    ESP_ERROR_CHECK(pixels && payload && strip && decoder && transfer_done
                    ? ESP_OK : ESP_ERR_NO_MEM);

    esp_lcd_panel_io_callbacks_t callbacks = {.on_color_trans_done = transferred};
    ESP_ERROR_CHECK(esp_lcd_panel_io_register_event_callbacks(io, &callbacks, transfer_done));
    usb_serial_jtag_driver_config_t usb = {.tx_buffer_size = 2048, .rx_buffer_size = 16384};
    ESP_ERROR_CHECK(usb_serial_jtag_driver_install(&usb));
    show_connection_screen(panel);
    ESP_LOGI("terminal", "XWD1 ready, LCD %dx%d", PANEL_WIDTH, PANEL_HEIGHT);

    ESP_ERROR_CHECK(xTaskCreate(touch_task, "terminal_touch", 4096, NULL, 5, NULL)
                    == pdPASS ? ESP_OK : ESP_ERR_NO_MEM);
    for (;;) {
        // The host refreshes a still frame every five seconds while the session is alive.
        TickType_t timeout = atomic_load(&displaying_browser) ? pdMS_TO_TICKS(20000) : portMAX_DELAY;
        if (!wait_for_header(timeout)) {
            show_connection_screen(panel);
            continue;
        }
        uint8_t header[4];
        if (!read_exact(header, sizeof(header))) {
            send_line("ERR header timeout\n");
            continue;
        }
        uint32_t length = header[0] | ((uint32_t)header[1] << 8) |
                          ((uint32_t)header[2] << 16) | ((uint32_t)header[3] << 24);
        if (length == 0) {
            send_line("READY XWD1\n");
            continue;
        }
        if (length > MAX_PACKET) {
            send_line("ERR frame length\n");
            continue;
        }
        if (!read_exact(payload, length)) {
            send_line("ERR payload timeout\n");
            continue;
        }
        if (!decode_frame(payload, length)) {
            send_line("ERR invalid frame\n");
            continue;
        }
        flush_screen(panel);
        atomic_store(&displaying_browser, true);
        send_line("FRAME OK\n");
    }
}
