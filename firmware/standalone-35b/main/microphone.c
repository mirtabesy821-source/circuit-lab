#include <limits.h>
#include "board.h"
#include "driver/i2s_std.h"
#include "driver/i2c_master.h"
#include "esp_codec_dev.h"
#include "esp_codec_dev_defaults.h"
#include "esp_check.h"

static i2s_chan_handle_t receiver;
static esp_codec_dev_handle_t mic;
static bool recording;

void board_mic_init(i2c_master_bus_handle_t bus)
{
    // ESP32-S3-Touch-LCD-3.5B: MCLK 44, BCLK 13, LRCK 15, ADC data into GPIO14.
    i2s_chan_config_t channel = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
    ESP_ERROR_CHECK(i2s_new_channel(&channel, NULL, &receiver));
    i2s_std_config_t config = {
        .clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(16000),
        .slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_MONO),
        .gpio_cfg = {.mclk = GPIO_NUM_44, .bclk = GPIO_NUM_13, .ws = GPIO_NUM_15,
                     .dout = I2S_GPIO_UNUSED, .din = GPIO_NUM_14},
    };
    ESP_ERROR_CHECK(i2s_channel_init_std_mode(receiver, &config));
    audio_codec_i2s_cfg_t audio_bus = {.rx_handle = receiver};
    audio_codec_i2c_cfg_t ctrl_bus = {.addr = ES8311_CODEC_DEFAULT_ADDR, .bus_handle = bus};
    es8311_codec_cfg_t adc = {
        .ctrl_if = audio_codec_new_i2c_ctrl(&ctrl_bus),
        .codec_mode = ESP_CODEC_DEV_WORK_MODE_ADC, .pa_pin = GPIO_NUM_NC, .use_mclk = true,
    };
    ESP_ERROR_CHECK(adc.ctrl_if ? ESP_OK : ESP_ERR_NO_MEM);
    esp_codec_dev_cfg_t device = {
        .dev_type = ESP_CODEC_DEV_TYPE_IN,
        .codec_if = es8311_codec_new(&adc),
        .data_if = audio_codec_new_i2s_data(&audio_bus),
    };
    ESP_ERROR_CHECK(device.data_if && device.codec_if ? ESP_OK : ESP_ERR_INVALID_STATE);
    mic = esp_codec_dev_new(&device);
    ESP_ERROR_CHECK(mic ? ESP_OK : ESP_ERR_NO_MEM);
}

esp_err_t board_mic_begin(void)
{
    if (recording) return ESP_ERR_INVALID_STATE;
    esp_codec_dev_sample_info_t fmt = {.bits_per_sample = 16, .channel = 1, .sample_rate = 16000};
    esp_err_t err = esp_codec_dev_open(mic, &fmt);
    if (err == ESP_OK) err = esp_codec_dev_set_in_gain(mic, 36.0f);
    if (err != ESP_OK) {
        ESP_ERROR_CHECK(esp_codec_dev_close(mic));
        return err;
    }
    recording = true;
    return ESP_OK;
}

esp_err_t board_mic_read(int16_t *samples, size_t capacity, size_t *read_samples)
{
    if (!recording) return ESP_ERR_INVALID_STATE;
    if (!samples || !read_samples || !capacity || capacity > INT_MAX / sizeof(*samples)) return ESP_ERR_INVALID_ARG;
    size_t bytes = 0;
    esp_err_t err = i2s_channel_read(receiver, samples, capacity * sizeof(*samples), &bytes, 1000);
    *read_samples = bytes / sizeof(*samples);
    return err;
}

void board_mic_end(void)
{
    ESP_ERROR_CHECK(esp_codec_dev_close(mic));
    recording = false;
}
