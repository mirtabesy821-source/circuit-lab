#pragma once

#include <stddef.h>
#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

// One recorder owns begin/read/end. Reads return mono, signed 16-bit PCM at 16 kHz.
esp_err_t board_mic_begin(void);
esp_err_t board_mic_read(int16_t *samples, size_t capacity, size_t *read_samples);
void board_mic_end(void);

enum { BOARD_UI_WIDTH = 480, BOARD_UI_HEIGHT = 320 };
bool board_capture_lab_frame(uint8_t *pixels, size_t capacity);
esp_err_t board_camera_set_awake(bool awake);

#ifdef __cplusplus
}
#endif
