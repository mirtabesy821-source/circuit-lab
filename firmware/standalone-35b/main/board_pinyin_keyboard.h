#pragma once
#include "lvgl.h"

/* A preedit spelling can be longer than the word that the form finally saves. */
enum { BOARD_PINYIN_PREEDIT_MAX = 24 };

/* The keyboard, textarea and returned candidate panel share a screen lifetime. */
lv_obj_t *board_pinyin_attach(lv_obj_t *keyboard, lv_obj_t *textarea);
