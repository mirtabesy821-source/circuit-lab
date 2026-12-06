#include "lvgl.h"
#include <stdint.h>
#include "native_fonts.h"

extern const uint8_t glyphs[] asm("_binary_board_glyphs_bin_start");
extern const uint8_t small_glyphs[] asm("_binary_ui_small_bin_start");
extern const uint8_t heading_glyphs[] asm("_binary_ui_heading_bin_start");

typedef struct {
    const uint8_t *data;
    uint8_t width, height, descent, bpp;
} raster_font_t;

static const raster_font_t body_face = {glyphs, 20, 22, 4, 2};
static const raster_font_t small_face = {small_glyphs, 16, 18, 4, 4};
static const raster_font_t heading_face = {heading_glyphs, 28, 30, 6, 4};

static unsigned glyph_count(const uint8_t *data)
{
    return data[0] | (unsigned)data[1] << 8;
}

static int glyph_index(const uint8_t *data, uint32_t code)
{
    const uint16_t *table = (const uint16_t *)(data + 4);
    int low = 0, high = glyph_count(data);
    while (low < high) {
        int mid = low + (high - low) / 2;
        if (table[mid] == code) return mid;
        if (table[mid] < code) low = mid + 1;
        else high = mid;
    }
    return -1;
}

static bool describe(const lv_font_t *font, lv_font_glyph_dsc_t *d, uint32_t code, uint32_t next)
{
    const raster_font_t *face = font->dsc;
    int i = glyph_index(face->data, code);
    if (i < 0) return false;
    d->adv_w = face->data[4 + glyph_count(face->data) * 2 + i];
    d->box_w = face->width;
    d->box_h = face->height;
    d->ofs_x = -1;
    d->ofs_y = -face->descent;
    d->bpp = face->bpp;
    d->is_placeholder = false;
    return true;
}

static const uint8_t *bitmap(const lv_font_t *font, uint32_t code)
{
    const raster_font_t *face = font->dsc;
    int i = glyph_index(face->data, code);
    return i < 0 ? NULL : face->data + 4 + glyph_count(face->data) * 3 +
        (size_t)i * face->width * face->height * face->bpp / 8;
}

const lv_font_t board_font = {
    .get_glyph_dsc = describe, .get_glyph_bitmap = bitmap,
    .line_height = 22, .base_line = 4, .fallback = LV_FONT_DEFAULT, .dsc = &body_face
};

const lv_font_t ui_small = {
    .get_glyph_dsc = describe, .get_glyph_bitmap = bitmap,
    .line_height = 18, .base_line = 4, .fallback = &board_font, .dsc = &small_face
};

const lv_font_t ui_heading = {
    .get_glyph_dsc = describe, .get_glyph_bitmap = bitmap,
    .line_height = 30, .base_line = 6, .fallback = &board_font, .dsc = &heading_face
};
