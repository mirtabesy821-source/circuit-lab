#pragma once
#include "lvgl.h"

#ifdef __cplusplus
extern "C" {
#endif
void board_photo_show(lv_obj_t *parent, const char *circuit, void (*back)(void));
const char *board_photo_identify(void);
#ifdef __cplusplus
}
#endif
