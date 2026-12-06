#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "lvgl.h"
#include "board_pinyin_keyboard.h"
#include "network.h"

LV_FONT_DECLARE(board_font);

enum field { HOTSPOT, PASSWORD, API_KEY };
enum action { CANCEL, CONFIRM, BACK };
enum layer { LOWER, UPPER, SYMBOLS };

static struct {
    lv_obj_t *root, *heading, *input, *mask, *keys;
    void (*done)(void);
    enum field field;
    enum layer layer;
    bool pinyin;
    char ssid[33], secret[161];
    const char *map[72];
} form;

static const char *const lower[] = {
    "q","w","e","r","t","y","u","i","o","p","\n",
    "a","s","d","f","g","h","j","k","l","\n",
    "ABC","z","x","c","v","b","n","m","退格","\n",
    "123","-","_","空格",".",NULL
};
static const char *const upper[] = {
    "Q","W","E","R","T","Y","U","I","O","P","\n",
    "A","S","D","F","G","H","J","K","L","\n",
    "abc","Z","X","C","V","B","N","M","退格","\n",
    "123","-","_","空格",".",NULL
};
static const char *const symbols[] = {
    "1","2","3","4","5","6","7","8","9","0","退格","\n",
    "!","@","#","$","%","^","&","*","(",")","~","`","\n",
    "-","_","+","=","{","}","[","]","|","\\","/","\n",
    "abc",";",":","'","\"","<",">",",",".","?","空格",NULL
};

static void wipe(void *address, size_t size)
{
    volatile unsigned char *bytes = address;
    while (size--) *bytes++ = 0;
}

static void deleted(lv_event_t *event)
{
    if (lv_event_get_target(event) != form.root) return;
    wipe(form.ssid, sizeof(form.ssid));
    wipe(form.secret, sizeof(form.secret));
    // The button matrix still owns a reference to its key map during child teardown.
    form.root = NULL;
    form.done = NULL;
    form.pinyin = false;
    form.layer = LOWER;
}

static const char *instruction(void)
{
    if (form.field == HOTSPOT) return "输入 2.4 GHz 热点名称";
    if (form.field == PASSWORD) return "热点密码 · 开放热点可留空";
    return "输入 DeepSeek Key";
}

static void heading(const char *text, bool error)
{
    lv_label_set_text(form.heading, text);
    lv_obj_set_style_text_color(form.heading, lv_color_hex(error ? 0xb9313e : 0x0f1115), 0);
}

static void update_mask(void)
{
    char visible[26];
    size_t n = strlen(form.secret);
    size_t dots = n > 18 ? 18 : n;
    memset(visible, '*', dots);
    visible[dots] = 0;
    if (n) lv_label_set_text_fmt(form.mask, "%s  (%u)", visible, (unsigned)n);
    else lv_label_set_text(form.mask, form.field == PASSWORD ? "请输入密码" : "请输入密钥");
}

static void update_keys(void)
{
    const char *const *source = form.layer == LOWER ? lower : form.layer == UPPER ? upper : symbols;
    size_t i = 0;
    while (source[i]) {
        form.map[i] = source[i];
        ++i;
    }
    form.map[i++] = form.field == HOTSPOT ? "拼音" : "清空";
    form.map[i] = "";
    lv_btnmatrix_set_map(form.keys, form.map);
    lv_btnmatrix_set_btn_ctrl_all(form.keys, LV_BTNMATRIX_CTRL_CLICK_TRIG | LV_BTNMATRIX_CTRL_NO_REPEAT);
}

static void render(void);

static void press_key(lv_event_t *event)
{
    lv_obj_t *obj = lv_event_get_target(event);
    uint16_t button = lv_btnmatrix_get_selected_btn(obj);
    if (button == LV_BTNMATRIX_BTN_NONE) return;
    const char *key = lv_btnmatrix_get_btn_text(obj, button);
    heading(instruction(), false);
    if (!strcmp(key,"123") || !strcmp(key,"abc") || !strcmp(key,"ABC")) {
        form.layer = !strcmp(key,"123") ? SYMBOLS : !strcmp(key,"abc") ? LOWER : UPPER;
        update_keys();
        return;
    }
    if (!strcmp(key,"拼音")) {
        const char *name = lv_textarea_get_text(form.input);
        if (strlen(name) > 32) {heading("名称最长为 32 字节", true); return;}
        snprintf(form.ssid, sizeof(form.ssid), "%s", name);
        form.pinyin = true;
        render();
        return;
    }
    if (form.field == HOTSPOT) {
        if (!strcmp(key,"退格")) lv_textarea_del_char(form.input);
        else lv_textarea_add_text(form.input, !strcmp(key,"空格") ? " " : key);
        return;
    }
    size_t n = strlen(form.secret);
    if (!strcmp(key,"退格")) {
        if (n) form.secret[n-1] = 0;
    } else if (!strcmp(key,"清空")) wipe(form.secret, sizeof(form.secret));
    else {
        size_t limit = form.field == PASSWORD ? 63 : sizeof(form.secret)-1;
        if (n == limit) {heading("字符数已达上限", true); return;}
        form.secret[n] = !strcmp(key,"空格") ? ' ' : key[0];
        form.secret[n+1] = 0;
    }
    update_mask();
}

static void clicked(lv_event_t *event)
{
    enum action what = (enum action)(uintptr_t)lv_event_get_user_data(event);
    if (what == CANCEL) {form.done(); return;}
    if (what == BACK) {
        form.field = HOTSPOT;
        form.layer = LOWER;
        form.pinyin = false;
        wipe(form.secret, sizeof(form.secret));
        render();
        return;
    }
    if (form.field == HOTSPOT) {
        const char *name = lv_textarea_get_text(form.input);
        size_t n = strlen(name);
        if (!n || n > 32) {heading("热点名称须为 1 至 32 字节", true); return;}
        memcpy(form.ssid, name, n+1);
        form.field = PASSWORD;
        form.layer = LOWER;
        form.pinyin = false;
        render();
        return;
    }
    char error[128] = {0};
    bool saved = form.field == PASSWORD ? net_save_wifi(form.ssid, form.secret, error)
                                        : net_save_key(form.secret, error);
    if (saved) form.done();
    else heading(error, true);
}

static void button(int x, int y, int w, const char *title, enum action id, bool primary)
{
    lv_obj_t *btn = lv_btn_create(form.root);
    lv_obj_set_pos(btn,x,y); lv_obj_set_size(btn,w,44);
    lv_obj_set_style_pad_all(btn,0,0);
    lv_obj_set_style_radius(btn,8,0);
    lv_obj_set_style_bg_color(btn,lv_color_hex(primary ? 0x3964fe : 0xffffff),0);
    lv_obj_set_style_border_width(btn,primary ? 0 : 1,0);
    lv_obj_set_style_border_color(btn,lv_color_hex(0xe0e2e6),0);
    lv_obj_set_style_shadow_width(btn,0,0);
    lv_obj_t *text = lv_label_create(btn);
    lv_obj_set_style_text_font(text,&board_font,0);
    lv_obj_set_style_text_color(text,lv_color_hex(primary ? 0xffffff : 0x0f1115),0);
    lv_label_set_text(text,title); lv_obj_center(text);
    lv_obj_add_event_cb(btn,clicked,LV_EVENT_CLICKED,(void *)(uintptr_t)id);
}

static void return_to_latin(lv_event_t *event)
{
    (void)event;
    const char *name = lv_textarea_get_text(form.input);
    if (strlen(name)>32) {heading("名称最长为 32 字节",true);return;}
    snprintf(form.ssid,sizeof(form.ssid),"%s",name);
    form.pinyin=false;
    render();
}

static void render(void)
{
    lv_obj_clean(form.root);
    form.heading = lv_label_create(form.root);
    lv_obj_set_pos(form.heading,8,12); lv_obj_set_width(form.heading,299);
    lv_label_set_long_mode(form.heading,LV_LABEL_LONG_SCROLL_CIRCULAR);
    heading(instruction(),false);
    button(314,2,68,"取消",CANCEL,false);
    button(387,2,88,form.field==HOTSPOT ? "下一步" : "保存",CONFIRM,true);
    if (form.field==HOTSPOT) {
        form.input=lv_textarea_create(form.root);
        lv_textarea_set_one_line(form.input,true);
        lv_obj_set_pos(form.input,5,49);
        lv_obj_set_width(form.input,form.pinyin ? 376 : 470);
        lv_obj_set_height(form.input,44);
        lv_obj_set_style_pad_all(form.input,7,0);
        lv_obj_set_style_text_font(form.input,&board_font,0);
        lv_textarea_set_max_length(form.input,32 + (form.pinyin ? BOARD_PINYIN_PREEDIT_MAX : 0));
        lv_textarea_set_text(form.input,form.ssid);
        lv_textarea_set_placeholder_text(form.input,"热点名称");
    } else {
        form.mask=lv_label_create(form.root);
        lv_obj_set_pos(form.mask,9,59);
        lv_obj_set_width(form.mask,form.field==PASSWORD ? 359 : 463);
        update_mask();
        if(form.field==PASSWORD) button(373,49,102,"上一步",BACK,false);
    }
    if (form.pinyin) {
        lv_obj_t *latin=lv_btn_create(form.root);
        lv_obj_set_pos(latin,385,49); lv_obj_set_size(latin,90,44);
        lv_obj_t *label=lv_label_create(latin);
        lv_label_set_text(label,"英文"); lv_obj_center(label);
        lv_obj_add_event_cb(latin,return_to_latin,LV_EVENT_CLICKED,NULL);
        form.keys=lv_keyboard_create(form.root);
        lv_obj_set_pos(form.keys,1,133); lv_obj_set_size(form.keys,478,140);
        lv_obj_set_style_text_font(form.keys,&board_font,LV_PART_ITEMS);
        lv_obj_t *candidates=board_pinyin_attach(form.keys,form.input);
        lv_obj_set_pos(candidates,2,94);lv_obj_set_size(candidates,476,37);
        lv_obj_set_style_text_font(candidates,&board_font,LV_PART_ITEMS);
        lv_obj_set_style_pad_all(candidates,1,0);
    } else {
        form.keys=lv_btnmatrix_create(form.root);
        lv_obj_set_pos(form.keys,2,97); lv_obj_set_size(form.keys,476,175);
        lv_obj_set_style_pad_all(form.keys,2,0);
        lv_obj_set_style_pad_row(form.keys,3,0);
        lv_obj_set_style_pad_column(form.keys,2,0);
        lv_obj_set_style_text_font(form.keys,&board_font,LV_PART_ITEMS);
        update_keys();
        lv_obj_add_event_cb(form.keys,press_key,LV_EVENT_VALUE_CHANGED,NULL);
    }
}

void settings_entry(lv_obj_t *parent, bool key_mode, void (*done)(void))
{
    lv_obj_clean(parent);
    form.field = key_mode ? API_KEY : HOTSPOT;
    form.done=done;
    form.root=lv_obj_create(parent);
    lv_obj_remove_style_all(form.root);
    lv_obj_set_size(form.root,480,274);
    lv_obj_clear_flag(form.root,LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_text_font(form.root,&board_font,0);
    lv_obj_add_event_cb(form.root,deleted,LV_EVENT_DELETE,NULL);
    render();
}
