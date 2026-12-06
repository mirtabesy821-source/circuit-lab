#include "board_pinyin_keyboard.h"
#include <stdlib.h>
#include <string.h>

typedef struct { const char *key, *words; } pinyin_entry_t;
static const pinyin_entry_t single_chars[] = {
#include "board_pinyin.inc"
};
#include "board_phrases.inc"

enum { SINGLE_SLOTS = 6, WORD_SLOTS = 3, WORD_BYTES = 4 * 3 };

typedef struct {
    lv_obj_t *textarea, *panel;
    char typed[BOARD_PINYIN_PREEDIT_MAX + 1];
    uint32_t start;
    const char *chars, *words;
    unsigned char_count, word_count, offset, slots;
    char labels[SINGLE_SLOTS][WORD_BYTES + 1];
    const char *map[SINGLE_SLOTS + 3];
} composition_t;

static const pinyin_entry_t *lower_bound(const pinyin_entry_t *rows, size_t count, const char *key)
{
    size_t lo = 0, hi = count;
    while (lo < hi) {
        size_t mid = lo + (hi - lo) / 2;
        if (strcmp(rows[mid].key, key) < 0) lo = mid + 1;
        else hi = mid;
    }
    return lo == count ? NULL : rows + lo;
}

static bool at_composition(const composition_t *c)
{
    size_t length = strlen(c->typed);
    if (!length || lv_textarea_get_cursor_pos(c->textarea) != c->start + length) return false;
    const char *text = lv_textarea_get_text(c->textarea);
    return !strncmp(text + _lv_txt_encoded_get_byte_id(text, c->start), c->typed, length);
}

static void clear_composition(composition_t *c)
{
    c->typed[0] = 0;
    lv_obj_add_flag(c->panel, LV_OBJ_FLAG_HIDDEN);
}

/* Keep the preferred single first when a spelling is both a syllable and a word. */
static void candidate_label(const composition_t *c, unsigned index, char *label)
{
    unsigned first_word = c->char_count ? 1 : 0;
    if (index >= c->char_count + c->word_count) {
        strcpy(label, " ");
    } else if (index >= first_word && index < first_word + c->word_count) {
        const char *word = c->words;
        for (unsigned i = first_word; i < index; ++i) word = strchr(word, ' ') + 1;
        size_t n = strcspn(word, " ");
        memcpy(label, word, n);
        label[n] = 0;
    } else {
        unsigned i = index == 0 ? 0 : index - c->word_count;
        memcpy(label, c->chars + 3 * i, 3);
        label[3] = 0;
    }
}

static void draw_candidates(composition_t *c)
{
    lv_btnmatrix_ctrl_t ctrl[SINGLE_SLOTS + 2];
    c->map[0] = "<";
    ctrl[0] = 1 | LV_BTNMATRIX_CTRL_NO_REPEAT;
    if (c->offset == 0) ctrl[0] |= LV_BTNMATRIX_CTRL_DISABLED;
    for (unsigned i = 0; i < c->slots; ++i) {
        candidate_label(c, c->offset + i, c->labels[i]);
        c->map[i + 1] = c->labels[i];
        ctrl[i + 1] = 3 | LV_BTNMATRIX_CTRL_NO_REPEAT;
        if (c->labels[i][0] == ' ') ctrl[i + 1] |= LV_BTNMATRIX_CTRL_DISABLED;
    }
    c->map[c->slots + 1] = ">";
    c->map[c->slots + 2] = "";
    ctrl[c->slots + 1] = 1 | LV_BTNMATRIX_CTRL_NO_REPEAT;
    if (c->offset + c->slots >= c->word_count + c->char_count)
        ctrl[c->slots + 1] |= LV_BTNMATRIX_CTRL_DISABLED;
    lv_btnmatrix_set_map(c->panel, c->map);
    lv_btnmatrix_set_ctrl_map(c->panel, ctrl);
    lv_obj_clear_flag(c->panel, LV_OBJ_FLAG_HIDDEN);
}

static void find_candidates(composition_t *c)
{
    const size_t phrase_rows = sizeof(board_phrases) / sizeof(board_phrases[0]);
    const pinyin_entry_t *word = lower_bound(board_phrases, phrase_rows, c->typed);
    c->words = word && !strcmp(word->key, c->typed) ? word->words : "";
    c->word_count = *c->words ? 1 : 0;
    for (const char *p = c->words; *p; ++p) if (*p == ' ') ++c->word_count;

    const size_t char_rows = sizeof(single_chars) / sizeof(single_chars[0]) - 1;
    const pinyin_entry_t *row = lower_bound(single_chars, char_rows, c->typed);
    c->chars = "";
    if (row && (!strcmp(row->key, c->typed) ||
                (!c->word_count && !strncmp(row->key, c->typed, strlen(c->typed))))) {
        c->chars = row->words;
    }
    c->char_count = strlen(c->chars) / 3;
    c->offset = 0;
    c->slots = c->word_count ? WORD_SLOTS : SINGLE_SLOTS;
    if (c->char_count || c->word_count) draw_candidates(c);
    else lv_obj_add_flag(c->panel, LV_OBJ_FLAG_HIDDEN);
}

static void choose_candidate(lv_event_t *e)
{
    composition_t *c = lv_event_get_user_data(e);
    if (!at_composition(c)) {
        clear_composition(c);
        return;
    }
    unsigned id = lv_btnmatrix_get_selected_btn(c->panel);
    if (id == 0 && c->offset >= c->slots) {
        c->offset -= c->slots;
        draw_candidates(c);
    } else if (id == c->slots + 1 && c->offset + c->slots < c->char_count + c->word_count) {
        c->offset += c->slots;
        draw_candidates(c);
    } else if (id >= 1 && id <= c->slots && c->labels[id - 1][0] != ' ') {
        for (size_t n = strlen(c->typed); n; --n) lv_textarea_del_char(c->textarea);
        lv_textarea_add_text(c->textarea, c->labels[id - 1]);
        clear_composition(c);
    }
}

static void keyboard_input(lv_event_t *e)
{
    composition_t *c = lv_event_get_user_data(e);
    lv_obj_t *kb = lv_event_get_target(e);
    unsigned id = lv_btnmatrix_get_selected_btn(kb);
    if (id == LV_BTNMATRIX_BTN_NONE) return;
    const char *key = lv_btnmatrix_get_btn_text(kb, id);
    if (!key) return;

    if (!at_composition(c)) clear_composition(c);
    size_t n = strlen(c->typed);
    if (key[0] >= 'a' && key[0] <= 'z' && !key[1]) {
        uint32_t pos = lv_textarea_get_cursor_pos(c->textarea);
        lv_keyboard_def_event_cb(e);
        if (lv_textarea_get_cursor_pos(c->textarea) != pos + 1) return;
        if (n == BOARD_PINYIN_PREEDIT_MAX) n = 0;
        if (n == 0) c->start = pos;
        c->typed[n] = key[0];
        c->typed[n + 1] = 0;
        find_candidates(c);
    } else if (n && !strcmp(key, LV_SYMBOL_BACKSPACE)) {
        lv_keyboard_def_event_cb(e);
        c->typed[n - 1] = 0;
        if (n > 1) find_candidates(c);
        else clear_composition(c);
    } else {
        clear_composition(c);
        lv_keyboard_def_event_cb(e);
    }
}

static void release_keyboard(lv_event_t *e)
{
    composition_t *c = lv_event_get_user_data(e);
    lv_obj_del(c->panel);
    free(c);
}

lv_obj_t *board_pinyin_attach(lv_obj_t *kb, lv_obj_t *textarea)
{
    composition_t *c = calloc(1, sizeof(*c));
    if (!c) abort();
    c->textarea = textarea;
    c->panel = lv_btnmatrix_create(lv_obj_get_parent(kb));
    lv_obj_clear_flag(c->panel, LV_OBJ_FLAG_CLICK_FOCUSABLE);
    lv_obj_add_flag(c->panel, LV_OBJ_FLAG_HIDDEN);
    lv_obj_add_event_cb(c->panel, choose_candidate, LV_EVENT_VALUE_CHANGED, c);
    lv_keyboard_set_textarea(kb, textarea);
    lv_obj_remove_event_cb(kb, lv_keyboard_def_event_cb);
    lv_obj_add_event_cb(kb, keyboard_input, LV_EVENT_VALUE_CHANGED, c);
    lv_obj_add_event_cb(kb, release_keyboard, LV_EVENT_DELETE, c);
    return c->panel;
}
