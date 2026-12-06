#include <cmath>
#include <atomic>
#include <cstring>
#include <cstdint>
#include "board.h"
#include "bsp_axp2101.h"
#include "bsp_display.h"
#include "bsp_i2c.h"
#include "esp_heap_caps.h"
#include "esp_io_expander_tca9554.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "lvgl.h"
#include "nvs_flash.h"

extern "C" void app_ui_start(void);
extern "C" bool app_ui_lab_visible(void);
extern "C" void board_mic_init(i2c_master_bus_handle_t bus);

static constexpr int landscape_w = BOARD_UI_WIDTH, landscape_h = BOARD_UI_HEIGHT, strip_rows = 16;
static constexpr size_t frame_bytes = landscape_w * landscape_h * sizeof(lv_color_t);
static std::atomic<bool> capture_pending;
static SemaphoreHandle_t capture_lock, capture_done;
static uint8_t *capture_destination, *capture_in_flush;
static bool copied_frame;
static esp_lcd_panel_handle_t panel;
static SemaphoreHandle_t dma_done;
static lv_color_t *strip;
static i2c_master_dev_handle_t touch;
static esp_io_expander_handle_t expander;

extern "C" esp_err_t board_camera_set_awake(bool awake)
{
    // TCA9554 EXIO0 is active-high CAM_PWDN. EXIO1 independently resets the LCD.
    return esp_io_expander_set_level(expander, IO_EXPANDER_PIN_NUM_0, awake ? 0 : 1);
}

static bool IRAM_ATTR dma_complete(esp_lcd_panel_io_handle_t, esp_lcd_panel_io_event_data_t *, void *)
{
    BaseType_t woken = pdFALSE;
    xSemaphoreGiveFromISR(dma_done, &woken);
    return woken == pdTRUE;
}

static void flush(lv_disp_drv_t *display, const lv_area_t *area, lv_color_t *frame)
{
    // QSPI mode needs a full contiguous portrait frame, sent as RAMWR followed by RAMWRC.
    // Rotating 16 adjacent landscape pixels together keeps PSRAM reads sequential.
    for (int py = 0; py < landscape_w; py += strip_rows) {
        for (int px = 0; px < landscape_h; ++px) {
            const lv_color_t *source = &frame[(landscape_h - 1 - px) * landscape_w + py];
            for (int r = 0; r < strip_rows; ++r) strip[r * landscape_h + px] = source[r];
        }
        ESP_ERROR_CHECK(esp_lcd_panel_draw_bitmap(panel, 0, py, landscape_h, py + strip_rows, strip));
        ESP_ERROR_CHECK(xSemaphoreTake(dma_done, pdMS_TO_TICKS(1000)) ? ESP_OK : ESP_ERR_TIMEOUT);
    }
    if (capture_in_flush && area->x1 == 0 && area->y1 == 0 &&
        area->x2 == landscape_w - 1 && area->y2 == landscape_h - 1) {
        memcpy(capture_in_flush, frame, frame_bytes);
        copied_frame = true;
    }
    lv_disp_flush_ready(display);
}

extern "C" bool board_capture_lab_frame(uint8_t *pixels, size_t capacity)
{
    if (!pixels || capacity < frame_bytes) return false;
    xSemaphoreTake(capture_lock, portMAX_DELAY);
    xSemaphoreTake(capture_done, 0);
    capture_destination = pixels;
    copied_frame = false;
    capture_pending = true;
    xSemaphoreGive(capture_lock);
    const bool finished = xSemaphoreTake(capture_done, pdMS_TO_TICKS(2000)) == pdTRUE;
    xSemaphoreTake(capture_lock, portMAX_DELAY);
    capture_pending = false;
    capture_destination = nullptr;
    const bool ok = finished && copied_frame;
    xSemaphoreGive(capture_lock);
    return ok;
}

static void service_capture()
{
    if (!capture_pending.load()) return;
    xSemaphoreTake(capture_lock, portMAX_DELAY);
    if (capture_pending.exchange(false)) {
        // Only the LVGL owner can check the page and redraw it without an intervening navigation.
        if (app_ui_lab_visible()) {
            capture_in_flush = capture_destination;
            lv_obj_invalidate(lv_scr_act());
            lv_refr_now(nullptr);
            capture_in_flush = nullptr;
            copied_frame = copied_frame && app_ui_lab_visible();
        }
        xSemaphoreGive(capture_done);
    }
    xSemaphoreGive(capture_lock);
}

static void read_touch(lv_indev_drv_t *, lv_indev_data_t *data)
{
    uint8_t report[14];
    static const uint8_t request[] = {0xb5, 0xab, 0xa5, 0x5a, 0, 0, 0, sizeof(report), 0, 0, 0};
    ESP_ERROR_CHECK(i2c_master_transmit_receive(touch, request, sizeof(request), report, sizeof(report), 100));
    const int px = ((report[2] & 15) << 8) | report[3];
    const int py = ((report[4] & 15) << 8) | report[5];
    data->state = LV_INDEV_STATE_RELEASED;
    if (report[0] != 0xff && report[1] >= 1 && report[1] <= 2 && (report[2] >> 6) != 1
        && px < landscape_h && py < landscape_w) {
        data->state = LV_INDEV_STATE_PRESSED;
        data->point.x = py;
        data->point.y = landscape_h - 1 - px;
    }
}

static void start_display(i2c_master_bus_handle_t bus)
{
    ESP_ERROR_CHECK(esp_io_expander_new_i2c_tca9554(bus, ESP_IO_EXPANDER_I2C_TCA9554_ADDRESS_000, &expander));
    ESP_ERROR_CHECK(esp_io_expander_set_dir(expander, IO_EXPANDER_PIN_NUM_1, IO_EXPANDER_OUTPUT));
    ESP_ERROR_CHECK(esp_io_expander_set_level(expander, IO_EXPANDER_PIN_NUM_1, 0));
    vTaskDelay(pdMS_TO_TICKS(100));
    ESP_ERROR_CHECK(esp_io_expander_set_level(expander, IO_EXPANDER_PIN_NUM_1, 1));
    ESP_ERROR_CHECK(esp_io_expander_set_dir(expander, IO_EXPANDER_PIN_NUM_0, IO_EXPANDER_OUTPUT));
    ESP_ERROR_CHECK(board_camera_set_awake(false));
    vTaskDelay(pdMS_TO_TICKS(200));

    esp_lcd_panel_io_handle_t io;
    const auto bytes = landscape_h * strip_rows * sizeof(lv_color_t);
    bsp_display_init(&io, &panel, bytes);
    strip = static_cast<lv_color_t *>(heap_caps_malloc(bytes, MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL));
    const size_t num_pixels = landscape_w * landscape_h;
    auto frame = static_cast<lv_color_t *>(heap_caps_malloc(num_pixels * sizeof(lv_color_t), MALLOC_CAP_SPIRAM));
    dma_done = xSemaphoreCreateBinary();
    ESP_ERROR_CHECK(strip && frame && dma_done ? ESP_OK : ESP_ERR_NO_MEM);
    esp_lcd_panel_io_callbacks_t cb = {};
    cb.on_color_trans_done = dma_complete;
    ESP_ERROR_CHECK(esp_lcd_panel_io_register_event_callbacks(io, &cb, nullptr));
    i2c_device_config_t dev = {};
    dev.dev_addr_length = I2C_ADDR_BIT_LEN_7;
    dev.device_address = 0x3b;
    dev.scl_speed_hz = 400000;
    ESP_ERROR_CHECK(i2c_master_bus_add_device(bus, &dev, &touch));
    bsp_display_brightness_init();
    bsp_display_set_brightness(85);

    lv_init();
    static lv_disp_draw_buf_t draw;
    lv_disp_draw_buf_init(&draw, frame, nullptr, num_pixels);
    static lv_disp_drv_t display;
    lv_disp_drv_init(&display);
    display.hor_res = landscape_w;
    display.ver_res = landscape_h;
    display.full_refresh = 1;
    display.flush_cb = flush;
    display.draw_buf = &draw;
    ESP_ERROR_CHECK(lv_disp_drv_register(&display) ? ESP_OK : ESP_ERR_NO_MEM);
    static lv_indev_drv_t input;
    lv_indev_drv_init(&input);
    input.type = LV_INDEV_TYPE_POINTER;
    input.read_cb = read_touch;
    ESP_ERROR_CHECK(lv_indev_drv_register(&input) ? ESP_OK : ESP_ERR_NO_MEM);
    esp_timer_create_args_t tick = {};
    tick.callback = [](void *) { lv_tick_inc(5); };
    tick.name = "lv_tick";
    esp_timer_handle_t timer;
    ESP_ERROR_CHECK(esp_timer_create(&tick, &timer));
    ESP_ERROR_CHECK(esp_timer_start_periodic(timer, 5000));
}

static void check_microphone()
{
    int16_t block[256];
    size_t count;
    ESP_ERROR_CHECK(board_mic_begin());
    int low = INT16_MAX, high = INT16_MIN;
    double sum_squares = 0;
    size_t total = 0;
    for (int n = 0; n < 10; ++n) {
        ESP_ERROR_CHECK(board_mic_read(block, 256, &count));
        if (n < 2) continue;
        for (size_t i = 0; i < count; ++i) {
            const int v = block[i];
            low = v < low ? v : low;
            high = v > high ? v : high;
            sum_squares += double(v) * v;
        }
        total += count;
    }
    board_mic_end();
    ESP_ERROR_CHECK(total ? ESP_OK : ESP_ERR_INVALID_SIZE);
    ESP_LOGI("board", "ES8311 diagnostic mono 16000 Hz: %u samples min=%d max=%d rms=%d",
             unsigned(total), low, high, int(std::sqrt(sum_squares / total)));
}

extern "C" void app_main(void)
{
    ESP_ERROR_CHECK(nvs_flash_init());
    auto bus = bsp_i2c_init();
    ESP_ERROR_CHECK(bsp_axp2101_init(bus));
    start_display(bus);
    board_mic_init(bus);
    check_microphone();
    capture_lock = xSemaphoreCreateMutex();
    capture_done = xSemaphoreCreateBinary();
    ESP_ERROR_CHECK(capture_lock && capture_done ? ESP_OK : ESP_ERR_NO_MEM);
    app_ui_start();
    lv_refr_now(nullptr);
    ESP_LOGI("board", "Standalone UI ready 480x320, touch and LCD initialized");
    for (;;) {
        lv_timer_handler();
        service_capture();
        vTaskDelay(pdMS_TO_TICKS(10));
    }
}
