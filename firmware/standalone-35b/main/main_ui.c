#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "board.h"
#include "board_inquiry.h"
#include "board_photo.h"
#include "board_pinyin_keyboard.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "lvgl.h"
#include "network.h"
#include "lab_proposal.h"
#include "native_fonts.h"

void lab_show(lv_obj_t *parent);
void lab_tools(void);
bool lab_has_parts(void);
void lab_describe(char *out, size_t capacity);
void settings_entry(lv_obj_t *parent, bool key_mode, void (*done)(void));
void usb_setup_start(void);

typedef enum { LAB, CHAT, SETUP, PREVIEW, CATALOG, INQUIRY, PHOTO, HISTORY } page_t;
enum { INK = 0x0f1115, MUTED = 0x61666b, BLUE = 0x3964fe,
       LINE = 0xe0e2e6, SOFT = 0xf0f3ff, PAPER = 0xffffff };
enum { MAX_SAMPLES = 16000 * 10 };
static page_t page;
static lv_obj_t *body, *brand, *switcher, *menu, *text_area, *editor_hint, *draft_label, *status_label;
static lv_obj_t *conversation, *exchange, *mic_button, *setup_text, *setup_button;
static lv_obj_t *proposal_actions, *example_button;
static char draft[512], local_message[192], circuit_context[3072], submitted[512];
static net_snapshot_t net;
static uint32_t revision, reply_revision, submitted_at;
static uint32_t displayed_proposal;
static bool editing, settings_open;
static atomic_bool request_lesson;
static bool textbook_open;
static page_t textbook_from;
static LabCircuit textbook;
static unsigned textbook_id;
static unsigned inquiry_step;
static unsigned history_age;
static bool inquiry_available, inquiry_revealed;
static page_t inquiry_from;

enum { MIC_IDLE, MIC_RECORDING, MIC_FINISHED };
static atomic_int mic_state;
static atomic_bool stop_mic;
static bool discard_audio;
static int16_t *pcm;
static size_t samples;
static esp_err_t mic_result;
static int64_t recording_start;

bool app_ui_lab_visible(void)
{
    return (page==LAB || (page==PREVIEW && textbook_open)) && !menu && !editing && !settings_open;
}

void app_request_measurement_preview(void)
{
    atomic_store(&request_lesson,true);
}

static lv_obj_t *box(lv_obj_t *parent, int x, int y, int w, int h)
{
    lv_obj_t *obj = lv_obj_create(parent);
    lv_obj_remove_style_all(obj);
    lv_obj_set_pos(obj, x, y);
    lv_obj_set_size(obj, w, h);
    lv_obj_clear_flag(obj, LV_OBJ_FLAG_SCROLLABLE);
    return obj;
}

static lv_obj_t *label(lv_obj_t *parent, int x, int y, int width, const char *text)
{
    lv_obj_t *obj = lv_label_create(parent);
    lv_obj_set_pos(obj, x, y);
    lv_obj_set_width(obj, width);
    lv_label_set_text(obj, text);
    return obj;
}

static void surface(lv_obj_t *obj, uint32_t fill, uint32_t edge, int border, int radius)
{
    lv_obj_set_style_bg_opa(obj, LV_OPA_COVER, 0);
    lv_obj_set_style_bg_color(obj, lv_color_hex(fill), 0);
    lv_obj_set_style_radius(obj, radius, 0);
    lv_obj_set_style_border_width(obj, border, 0);
    lv_obj_set_style_border_color(obj, lv_color_hex(edge), 0);
}

static lv_obj_t *button(lv_obj_t *parent, int x, int y, int w, int h, const char *text,
                        uint32_t color, lv_event_cb_t action, uintptr_t value)
{
    lv_obj_t *btn = lv_btn_create(parent);
    lv_obj_set_pos(btn, x, y);
    lv_obj_set_size(btn, w, h);
    lv_obj_set_style_pad_all(btn, 0, 0);
    lv_obj_set_style_shadow_width(btn, 0, 0);
    surface(btn, color, LINE, color == PAPER, 8);
    lv_obj_set_style_text_color(btn, lv_color_hex(color == BLUE ? PAPER : INK), 0);
    lv_obj_set_style_text_font(btn, &ui_small, 0);
    lv_obj_t *title = lv_label_create(btn);
    lv_label_set_text(title, text);
    lv_obj_center(title);
    lv_obj_add_event_cb(btn, action, LV_EVENT_CLICKED, (void *)value);
    return btn;
}

static void draw_page(void);

typedef enum { MENU_ICON, DOWN_ICON, MIC_ICON, SEND_ICON } icon_t;

static void draw_icon(lv_event_t *event)
{
    lv_obj_t *obj = lv_event_get_target(event);
    icon_t icon = (icon_t)(uintptr_t)lv_event_get_user_data(event);
    lv_area_t bounds;
    lv_obj_get_coords(obj, &bounds);
    int x = (bounds.x1 + bounds.x2 + 1) / 2, y = (bounds.y1 + bounds.y2 + 1) / 2;
    lv_draw_ctx_t *ctx = lv_event_get_draw_ctx(event);
    lv_draw_line_dsc_t pen;
    lv_draw_line_dsc_init(&pen);
    pen.width = 2;
    pen.round_start = pen.round_end = 1;
    pen.color = lv_color_hex(icon == SEND_ICON ? PAPER : INK);
    /* Segments are in the web icon's own 16 px coordinate space. */
    static const int8_t hamburger[][4] = {{-7,-4,6,-4},{-7,4,0,4}};
    static const int8_t chevron[][4] = {{-4,-2,0,2},{0,2,4,-2}};
    static const int8_t arrow[][4] = {{0,-6,0,6},{-5,-1,0,-6},{0,-6,5,-1}};
    static const int8_t mic[][4] = {{-6,0,-6,2},{-6,2,-4,5},{-4,5,-1,6},
        {-1,6,1,6},{1,6,4,5},{4,5,6,2},{6,2,6,0},{0,6,0,8}};
    const int8_t (*segments)[4] = hamburger;
    int count = 2;
    if (icon == DOWN_ICON) segments = chevron;
    if (icon == SEND_ICON) { segments = arrow; count = 3; }
    if (icon == MIC_ICON) {
        lv_draw_rect_dsc_t d;
        lv_draw_rect_dsc_init(&d);
        bool recording = atomic_load(&mic_state) == MIC_RECORDING;
        d.radius = recording ? 2 : 3;
        d.bg_opa = recording ? LV_OPA_COVER : LV_OPA_TRANSP;
        d.bg_color = lv_color_hex(0xca3345);
        d.border_width = recording ? 0 : 2;
        d.border_color = pen.color;
        lv_area_t a = recording ? (lv_area_t){x-5,y-5,x+5,y+5}
                                : (lv_area_t){x-3,y-7,x+3,y+2};
        lv_draw_rect(ctx, &d, &a);
        if (recording) return;
        segments = mic; count = sizeof(mic)/sizeof(mic[0]);
    }
    for (int i = 0; i < count; ++i) {
        lv_point_t a = {x + segments[i][0], y + segments[i][1]};
        lv_point_t b = {x + segments[i][2], y + segments[i][3]};
        lv_draw_line(ctx, &pen, &a, &b);
    }
}

static void icon_on(lv_obj_t *parent, int x, int y, int w, int h, icon_t icon)
{
    lv_obj_t *obj = box(parent, x, y, w, h);
    lv_obj_clear_flag(obj, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(obj, draw_icon, LV_EVENT_DRAW_MAIN, (void *)(uintptr_t)icon);
}

static bool save_editor(void)
{
    const char *text = lv_textarea_get_text(text_area);
    if (strlen(text) >= sizeof(draft)) {
        lv_label_set_text(editor_hint, "问题太长，请删短后再保存");
        return false;
    }
    strcpy(draft, text);
    return true;
}

static bool navigate(page_t selected)
{
    if (editing && !save_editor()) return false;
    if (selected != CHAT && atomic_load(&mic_state) != MIC_IDLE) {
        discard_audio = true;
        atomic_store(&stop_mic, true);
    }
    editing = false;
    if (selected!=PREVIEW && selected!=INQUIRY) textbook_open=false;
    page = selected;
    draw_page();
    ESP_LOGI("ui", "page=%s", page == CHAT ? "chat" : page == LAB ? "circuit" :
             page == PREVIEW ? "preview" : page == CATALOG ? "catalog" :
             page == INQUIRY ? "inquiry" : page == PHOTO ? "photo" : page == HISTORY ? "history" : "network");
    return true;
}

static void choose_tab(lv_event_t *event)
{
    page_t selected=(page_t)(uintptr_t)lv_event_get_user_data(event);
    if (selected==INQUIRY && page!=INQUIRY) inquiry_from=page;
    if (selected==HISTORY) history_age=0;
    navigate(selected);
}

static void switch_view(lv_event_t *event)
{
    navigate(page == CHAT || page == PREVIEW ? LAB : CHAT);
}

static void show_tools(lv_event_t *event)
{
    if (page == LAB || navigate(LAB)) lab_tools();
}

static void close_menu(lv_event_t *event)
{
    if (menu) { lv_obj_del(menu); menu = NULL; }
}

static void show_menu(lv_event_t *event)
{
    if (menu) { close_menu(NULL); return; }
    menu = box(lv_scr_act(), 0, 0, 480, 320);
    lv_obj_add_flag(menu, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(menu, close_menu, LV_EVENT_CLICKED, NULL);
    unsigned rows=inquiry_available ? 6 : 5;
    lv_obj_t *panel = box(menu, 5, 44, 166, 8+43*rows);
    surface(panel, PAPER, LINE, 1, 12);
    lv_obj_set_style_shadow_width(panel, 12, 0);
    lv_obj_set_style_shadow_opa(panel, LV_OPA_20, 0);
    const char *names[] = {"电路画布", "AI 对话", "教材实验", "拍照识图", "联网设置", "实验指引"};
    const page_t pages[]={LAB,CHAT,CATALOG,PHOTO,SETUP,INQUIRY};
    for (unsigned i = 0; i < rows; ++i) {
        lv_obj_t *row = button(panel, 5, 4 + i * 43, 154, 42, names[i],
                               pages[i] == page ? SOFT : PAPER, choose_tab, pages[i]);
        lv_obj_set_style_border_width(row, 0, 0);
        lv_obj_align(lv_obj_get_child(row, 0), LV_ALIGN_LEFT_MID, 12, 0);
    }
}

static void close_editor(lv_event_t *event)
{
    if ((uintptr_t)lv_event_get_user_data(event) && !save_editor()) return;
    editing = false;
    draw_page();
}

static void open_editor(lv_event_t *event)
{
    editing = true;
    lv_obj_clean(body);
    text_area = lv_textarea_create(body);
    lv_obj_set_pos(text_area, 5, 4);
    lv_obj_set_size(text_area, 326, 51);
    editor_hint = label(body, 8, 56, 465, "");
    lv_textarea_set_max_length(text_area, sizeof(draft) - 1 + BOARD_PINYIN_PREEDIT_MAX);
    lv_obj_set_style_text_font(text_area, &board_font, 0);
    lv_textarea_set_text(text_area, draft);
    lv_textarea_set_placeholder_text(text_area, "输入全拼，点选字词");
    button(body, 336, 8, 66, 46, "取消", PAPER, close_editor, 0);
    button(body, 407, 8, 68, 46, "完成", BLUE, close_editor, 1);
    lv_obj_t *kb = lv_keyboard_create(body);
    lv_obj_set_size(kb, 478, 153);
    lv_obj_align(kb, LV_ALIGN_BOTTOM_MID, 0, 0);
    lv_obj_set_style_text_font(kb, &board_font, LV_PART_ITEMS);
    lv_obj_t *candidates = board_pinyin_attach(kb, text_area);
    lv_obj_set_size(candidates, 476, 40);
    lv_obj_set_style_text_font(candidates, &board_font, LV_PART_ITEMS);
    lv_obj_set_style_pad_all(candidates, 1, 0);
    lv_obj_align_to(candidates, kb, LV_ALIGN_OUT_TOP_MID, 0, -1);
}

static bool can_use_ai(void)
{
    net_poll(&net);
    const char *why = !net.online ? "请从左上角菜单打开「联网设置」，连接热点" :
                      !net.has_chat_key ? "先在配网页保存 DeepSeek Key" :
                      net.busy ? "正在处理上一条请求" : NULL;
    if (why) snprintf(local_message, sizeof(local_message), "%s", why);
    return why == NULL;
}

static void ask(lv_event_t *event)
{
    if (!draft[0]) {
        strcpy(local_message, "先输入问题，或点麦克风录音");
    } else if (atomic_load(&mic_state) == MIC_IDLE && (net_is_local_lesson(draft) || can_use_ai())) {
        lab_describe(circuit_context, sizeof(circuit_context));
        local_message[0] = 0;
        if (net_ask(draft, circuit_context)) {
            strcpy(submitted, draft);
            submitted_at = net.reply_revision;
        }
    }
}

static void capture(void *arg)
{
    samples = 0;
    mic_result = board_mic_begin();
    if (mic_result == ESP_OK) {
        while (samples < MAX_SAMPLES && !atomic_load(&stop_mic)) {
            size_t capacity = MAX_SAMPLES - samples;
            size_t got = 0;
            mic_result = board_mic_read(pcm + samples, capacity < 512 ? capacity : 512, &got);
            if (mic_result == ESP_OK && got == 0) mic_result = ESP_ERR_TIMEOUT;
            if (mic_result != ESP_OK) break;
            samples += got;
        }
        board_mic_end();
    }
    atomic_store(&mic_state, MIC_FINISHED);
    vTaskDelete(NULL);
}

static void voice(lv_event_t *event)
{
    if (atomic_load(&mic_state) == MIC_RECORDING) {
        atomic_store(&stop_mic, true);
        return;
    }
    if (atomic_load(&mic_state) != MIC_IDLE || !can_use_ai()) return;
    pcm = heap_caps_malloc(MAX_SAMPLES * sizeof(*pcm), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (!pcm) { strcpy(local_message, "录音内存不足"); return; }
    local_message[0] = 0;
    discard_audio = false;
    atomic_store(&stop_mic, false);
    atomic_store(&mic_state, MIC_RECORDING);
    recording_start = esp_timer_get_time();
    if (xTaskCreate(capture, "voice_input", 5120, NULL, 5, NULL) != pdPASS) {
        free(pcm);
        pcm = NULL;
        atomic_store(&mic_state, MIC_IDLE);
        strcpy(local_message, "无法启动录音任务");
    }
}

static void set_label(lv_obj_t *obj, const char *text)
{
    if (strcmp(lv_label_get_text(obj), text)) lv_label_set_text(obj, text);
}

static void show_when(lv_obj_t *obj, bool visible)
{
    if (visible == !lv_obj_has_flag(obj, LV_OBJ_FLAG_HIDDEN)) return;
    if (visible) lv_obj_clear_flag(obj, LV_OBJ_FLAG_HIDDEN);
    else lv_obj_add_flag(obj, LV_OBJ_FLAG_HIDDEN);
}

static void open_lesson(unsigned id)
{
    if (!net_load_lesson(id,&textbook,local_message)) { navigate(CHAT); return; }
    inquiry_step=0;
    inquiry_revealed=false;
    inquiry_available=true;
    textbook_id=id;
    textbook_from=page;
    textbook_open=true;
    navigate(PREVIEW);
}

static void choose_lesson(lv_event_t *event)
{
    open_lesson((unsigned)(uintptr_t)lv_event_get_user_data(event));
}

enum { INQUIRY_PREV, INQUIRY_REVEAL, INQUIRY_NEXT };

static void change_inquiry(lv_event_t *event)
{
    uintptr_t command=(uintptr_t)lv_event_get_user_data(event);
    if (command==INQUIRY_REVEAL) inquiry_revealed=!inquiry_revealed;
    else {
        if (command==INQUIRY_PREV && inquiry_step) --inquiry_step;
        if (command==INQUIRY_NEXT && inquiry_step+1<board_inquiry_count(textbook_id)) ++inquiry_step;
        inquiry_revealed=false;
    }
    draw_page();
}

static void draw_inquiry(void)
{
    unsigned count=board_inquiry_count(textbook_id);
    const board_inquiry_step_t *step=board_inquiry_step(textbook_id,inquiry_step);
    char caption[144];
    snprintf(caption,sizeof(caption),"%s  ·  %u / %u",net_lesson_title(textbook_id),inquiry_step+1,count);
    lv_obj_set_style_text_font(label(body,12,11,341,caption),&ui_small,0);
    button(body,357,2,111,39,inquiry_from==PREVIEW ? "返回预览" : "回到画布",
           PAPER,choose_tab,inquiry_from==PREVIEW ? PREVIEW : LAB);
    lv_obj_t *panel=box(body,12,47,456,165);
    lv_obj_add_flag(panel,LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_scroll_dir(panel,LV_DIR_VER);
    lv_obj_t *copy=label(panel,2,1,438,"");
    lv_obj_set_style_text_line_space(copy,4,0);
    if (!inquiry_revealed)
        lv_label_set_text_fmt(copy,"%s\n\n%s",step->action,step->prompt);
    else if (inquiry_step+1==count)
        lv_label_set_text_fmt(copy,"%s\n\n%s\n\n%s",step->prompt,step->observation,board_inquiry_conclusion(textbook_id));
    else
        lv_label_set_text_fmt(copy,"%s\n\n%s",step->prompt,step->observation);
    if (inquiry_step) button(body,12,222,107,43,"上一步",PAPER,change_inquiry,INQUIRY_PREV);
    button(body,142,222,196,43,inquiry_revealed ? "再看问题" : "查看预期现象",SOFT,change_inquiry,INQUIRY_REVEAL);
    if (inquiry_step+1<count) button(body,361,222,107,43,"下一步",PAPER,change_inquiry,INQUIRY_NEXT);
}

static bool proposal_current(void)
{
    net_poll(&net);
    if (net.has_proposal && !net.busy && net.reply_revision == displayed_proposal) return true;
    navigate(CHAT);
    return false;
}

static void preview_proposal(lv_event_t *event)
{
    if (proposal_current()) navigate(PREVIEW);
}

static void apply_proposal(lv_event_t *event)
{
    if (!textbook_open && !proposal_current()) return;
    if (!lab_apply_proposal(textbook_open ? &textbook : &net.proposal, local_message)) { navigate(CHAT); return; }
    strcpy(local_message, "已应用到画布，可从画布工具撤销");
    navigate(LAB);
}

static void refresh_chat(bool changed)
{
    bool offer=net.has_proposal && !net.busy && atomic_load(&mic_state)==MIC_IDLE;
    int height=offer ? 67 : 112;
    if (lv_obj_get_height(conversation)!=height) lv_obj_set_height(conversation,height);
    if (changed) {
        if (net.question[0] || net.answer[0]) {
            lv_obj_set_style_text_font(exchange, &board_font, 0);
            lv_label_set_text_fmt(exchange, net.has_proposal ? "%s\n%s" : "%s\n\n%s",
                                  net.question, net.answer);
        } else {
            lv_obj_set_style_text_font(exchange, &ui_small, 0);
            lv_label_set_text(exchange, "试着说“画一个开关控制灯泡的电路”，也可以问当前电路为什么这样工作。");
        }
        lv_coord_t scroll=0;
        if (offer && net.question[0]) {
            lv_point_t question_size;
            lv_txt_get_size(&question_size,net.question,&board_font,0,4,448,LV_TEXT_FLAG_NONE);
            scroll=question_size.y+4;
        }
        lv_obj_update_layout(conversation);
        lv_obj_scroll_to_y(conversation,scroll,LV_ANIM_OFF);
        displayed_proposal=net.reply_revision;
    }
    show_when(proposal_actions,offer);
    show_when(example_button,!draft[0] && !net.busy && atomic_load(&mic_state)==MIC_IDLE);
    set_label(draft_label, draft[0] ? draft : "输入问题，或点麦克风说话");
    lv_color_t draft_ink = lv_color_hex(draft[0] ? INK : MUTED);
    if (lv_obj_get_style_text_color(draft_label, LV_PART_MAIN).full != draft_ink.full)
        lv_obj_set_style_text_color(draft_label, draft_ink, 0);
    if (atomic_load(&mic_state) == MIC_RECORDING) {
        char msg[80];
        snprintf(msg, sizeof(msg), "录音 %d / 10 秒 · 再点一次结束",
                 (int)((esp_timer_get_time() - recording_start) / 1000000));
        set_label(status_label, msg);
    } else {
        bool quiet = !strcmp(net.status, "准备就绪") || !strcmp(net.status, "上次的回答") ||
                     !strcmp(net.status, "回答已保存");
        set_label(status_label, local_message[0] ? local_message :
                  quiet ? "" : net.status);
    }
    static bool was_recording;
    bool recording = atomic_load(&mic_state) == MIC_RECORDING;
    if (was_recording != recording) {
        lv_obj_invalidate(mic_button);
        was_recording = recording;
    }
}

static void toggle_setup(lv_event_t *event)
{
    net_set_provisioning(!net.provisioning);
}

static void open_setting(lv_event_t *event)
{
    settings_open = true;
    settings_entry(body, (uintptr_t)lv_event_get_user_data(event) != 0, draw_page);
}

static void refresh_setup(void)
{
    if (net.provisioning) {
        lv_label_set_text_fmt(setup_text,
            "%s\n手机 Wi-Fi 连接  %s\n连接密码  %s\n浏览器打开  http://%s\n保存后打开手机的 2.4 GHz 热点。",
            net.wifi, net.ap_ssid, net.ap_password, net.ap_ip);
    } else {
        lv_label_set_text_fmt(setup_text,
            "%s\n\nDeepSeek Key：%s\n\n打开配网，用手机填写热点和密钥。", net.wifi,
            net.has_chat_key ? "已保存" : "待填写");
    }
    set_label(lv_obj_get_child(setup_button, 0), net.provisioning ? "关闭配网" : "打开手机配网");
}

static void leave_photo(void) { local_message[0]=0; navigate(CHAT); }

static void history_page(lv_event_t *event)
{
    history_age=(unsigned)(uintptr_t)lv_event_get_user_data(event);
    draw_page();
}

static void draw_history(void)
{
    char *entry=heap_caps_malloc(4620,MALLOC_CAP_SPIRAM|MALLOC_CAP_8BIT);
    unsigned total=entry ? net_read_history(history_age,entry,4620) : 0;
    char header[96];
    snprintf(header,sizeof(header),"近期对话  %u / %u",total ? total-history_age : 0,total);
    lv_obj_set_style_text_font(label(body,12,10,254,header),&ui_small,0);
    button(body,342,2,124,39,"返回对话",PAPER,choose_tab,CHAT);
    lv_obj_t *panel=box(body,14,44,450,171);
    lv_obj_add_flag(panel,LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_scroll_dir(panel,LV_DIR_VER);
    lv_obj_set_style_text_line_space(label(panel,0,2,436,entry ? entry : "读取对话的内存不足"),4,0);
    free(entry);
    if(history_age+1<total) button(body,12,224,113,43,"上一轮",PAPER,history_page,history_age+1);
    if(history_age) button(body,355,224,113,43,"下一轮",PAPER,history_page,history_age-1);
}

static void draw_page(void)
{
    close_menu(NULL);
    settings_open = false;
    lv_obj_clean(body);
    set_label(brand, page==PREVIEW && textbook_open ? net_lesson_title(textbook_id) :
              page==CATALOG ? "教材实验" : page==INQUIRY ? "实验指引" : page==PHOTO ? "拍照识图" : page==HISTORY ? "近期对话" :
              page == SETUP ? "联网设置" : lab_has_parts() ? "自由搭建" : "循图问电");
    bool chatting=page==CHAT || page==PREVIEW;
    set_label(lv_obj_get_child(switcher, 0), chatting ? "电路画布" : "AI 对话");
    lv_obj_set_pos(switcher, chatting ? 295 : 306, 2);
    lv_obj_set_width(switcher, chatting ? 80 : 69);
    surface(switcher, chatting ? SOFT : PAPER, chatting ? 0xa5b5ff : 0xf1f2f3, 1, 8);
    lv_obj_set_style_text_color(switcher, lv_color_hex(chatting ? BLUE : INK), 0);
    net_poll(&net);
    revision = net.revision;
    reply_revision = net.reply_revision;
    if (page == LAB) {
        lab_show(body);
    } else if (page == SETUP) {
        setup_text = label(body, 16, 14, 448, "");
        lv_obj_set_style_text_line_space(setup_text, 6, 0);
        setup_button = button(body, 8, 218, 155, 46, "", BLUE, toggle_setup, 0);
        button(body, 169, 218, 147, 46, "板上填热点", PAPER, open_setting, 0);
        button(body, 322, 218, 150, 46, "板上填 Key", PAPER, open_setting, 1);
        refresh_setup();
    } else if (page == HISTORY) {
        draw_history();
    } else if (page == PHOTO) {
        lab_describe(circuit_context,sizeof(circuit_context));
        board_photo_show(body,circuit_context,leave_photo);
    } else if (page == INQUIRY) {
        draw_inquiry();
    } else if (page == CATALOG) {
        for (unsigned i=0;i<net_lesson_count();++i)
            button(body,8+234*(i%2),6+52*(i/2),228,45,net_lesson_title(i),PAPER,choose_lesson,i);
    } else if (page == PREVIEW && (textbook_open || net.has_proposal)) {
        displayed_proposal=net.reply_revision;
        const LabCircuit *model=textbook_open ? &textbook : &net.proposal;
        char summary[256];
        lab_proposal_summary(model,summary);
        char *detail=strchr(summary,'\n');
        if (textbook_open && detail) *detail=0;
        lv_obj_t *heading=label(body,12,textbook_open ? 10 : 1,textbook_open ? 330 : 456,summary);
        lv_obj_set_style_text_font(heading,&ui_small,0);
        if (textbook_open) button(body,357,1,111,34,"实验指引",SOFT,choose_tab,INQUIRY);
        lv_obj_t *graph=lab_preview_graph(body,8,37,464,185,model);
        lab_preview_modes(body,140,227,180,44,graph);
        page_t back=textbook_open ? textbook_from : CHAT;
        button(body,12,227,119,44,back==LAB ? "返回画布" : back==CATALOG ? "教材实验" : "返回对话",PAPER,choose_tab,back);
        button(body,330,227,138,44,"应用到画布",BLUE,apply_proposal,0);
    } else {
        page=CHAT;
        conversation = box(body, 11, 7, 458, 112);
        lv_obj_add_flag(conversation, LV_OBJ_FLAG_SCROLLABLE);
        lv_obj_set_scroll_dir(conversation, LV_DIR_VER);
        exchange = label(conversation, 1, 3, 448, "");
        lv_obj_set_style_text_line_space(exchange, 4, 0);
        proposal_actions=box(body,12,76,456,42);
        button(proposal_actions,0,0,120,42,"预览电路",PAPER,preview_proposal,0);
        button(proposal_actions,318,0,138,42,"应用到画布",BLUE,apply_proposal,0);
        status_label = label(body, 13, 121, 454, "");
        lv_obj_set_style_text_font(status_label, &ui_small, 0);
        lv_label_set_long_mode(status_label, LV_LABEL_LONG_SCROLL_CIRCULAR);
        lv_obj_set_style_text_color(status_label, lv_color_hex(MUTED), 0);
        lv_obj_t *composer = box(body, 6, 147, 468, 124);
        surface(composer, PAPER, LINE, 1, 24);
        lv_obj_set_style_shadow_width(composer, 4, 0);
        lv_obj_set_style_shadow_opa(composer, LV_OPA_10, 0);
        lv_obj_t *edit = button(composer, 12, 7, 438, 60, "", PAPER, open_editor, 0);
        lv_obj_set_style_border_width(edit, 0, 0);
        draft_label = lv_obj_get_child(edit, 0);
        lv_obj_set_width(draft_label, 422);
        lv_obj_set_style_text_font(draft_label, &board_font, 0);
        lv_obj_align(draft_label, LV_ALIGN_TOP_LEFT, 3, 5);
        lv_label_set_long_mode(draft_label, LV_LABEL_LONG_DOT);
        example_button=button(composer,10,72,100,39,"伏安法测阻",SOFT,choose_lesson,0);
        button(composer,117,72,88,39,"拍照识图",PAPER,choose_tab,PHOTO);
        button(composer,209,72,48,39,"记录",PAPER,choose_tab,HISTORY);
        lv_obj_set_style_text_color(example_button, lv_color_hex(BLUE), 0);
        lv_obj_t *model = label(composer, 261, 84, 120, "DeepSeek Flash");
        lv_obj_set_style_text_font(model, &ui_small, 0);
        lv_obj_set_style_text_color(model, lv_color_hex(MUTED), 0);
        mic_button = button(composer, 375, 70, 44, 44, "", PAPER, voice, 0);
        lv_obj_set_style_border_width(mic_button, 0, 0);
        icon_on(mic_button, 0, 0, 44, 44, MIC_ICON);
        lv_obj_t *send = button(composer, 425, 76, 34, 34, "", BLUE, ask, 0);
        lv_obj_set_style_radius(send, LV_RADIUS_CIRCLE, 0);
        lv_obj_set_ext_click_area(send, 5);
        icon_on(send, 0, 0, 34, 34, SEND_ICON);
        refresh_chat(true);
    }
}

static void tick(lv_timer_t *timer)
{
    if (atomic_exchange(&request_lesson,false) && page==LAB && app_ui_lab_visible())
        open_lesson(0);
    if (page == LAB) set_label(brand, lab_has_parts() ? "自由搭建" : "循图问电");
    if (atomic_load(&mic_state) == MIC_FINISHED) {
        if (!discard_audio) {
            if (mic_result != ESP_OK) snprintf(local_message, sizeof(local_message),
                "录音失败 %s", esp_err_to_name(mic_result));
            else if (samples < 3200) strcpy(local_message, "录音太短，请重新说一次");
            else { local_message[0] = 0; net_transcribe(pcm, samples); }
        }
        free(pcm);
        pcm = NULL;
        atomic_store(&mic_state, MIC_IDLE);
    }
    char input[sizeof(draft)];
    if (!editing && !settings_open && (net_take_transcript(input, sizeof(input)) ||
                     net_take_phone_question(input, sizeof(input)))) {
        snprintf(draft, sizeof(draft), "%s", input);
        strcpy(local_message, "可点文字修改，确认后发送");
        page = CHAT;
        textbook_open=false;
        draw_page();
    }
    net_poll(&net);
    bool changed = net.revision != revision;
    bool new_reply = net.reply_revision != reply_revision;
    revision = net.revision;
    reply_revision = net.reply_revision;
    if (submitted[0] && !net.busy) {
        if (net.reply_revision != submitted_at && !strcmp(draft, submitted)) draft[0] = 0;
        submitted[0] = 0;
    }
    if (page == SETUP && !settings_open && changed) refresh_setup();
    if (page == PREVIEW && !textbook_open && new_reply) navigate(CHAT);
    if (page == CHAT && !editing) refresh_chat(new_reply);
}

void app_ui_start(void)
{
    net_init();
    usb_setup_start();
    lv_obj_t *screen = lv_scr_act();
    lv_obj_clear_flag(screen, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_bg_color(screen, lv_color_hex(PAPER), 0);
    lv_obj_set_style_text_color(screen, lv_color_hex(INK), 0);
    lv_obj_set_style_text_font(screen, &board_font, 0);
    lv_obj_t *bar = box(screen, 0, 0, 480, 45);
    surface(bar, PAPER, 0xf0f0f1, 1, 0);
    lv_obj_set_style_border_side(bar, LV_BORDER_SIDE_BOTTOM, 0);
    lv_obj_t *hamburger = button(bar, 4, 0, 44, 44, "", PAPER, show_menu, 0);
    lv_obj_set_style_border_width(hamburger, 0, 0);
    icon_on(hamburger, 0, 0, 44, 44, MENU_ICON);
    brand = label(bar, 52, 13, 237, "循图问电");
    lv_obj_set_style_text_font(brand, &ui_small, 0);
    lv_label_set_long_mode(brand,LV_LABEL_LONG_DOT);
    switcher = button(bar, 306, 2, 69, 40, "AI 对话", PAPER, switch_view, 0);
    lv_obj_t *tools = button(bar, 379, 2, 97, 40, "画布工具", PAPER, show_tools, 0);
    lv_obj_set_style_border_color(tools, lv_color_hex(0xf1f2f3), 0);
    lv_obj_align(lv_obj_get_child(tools, 0), LV_ALIGN_LEFT_MID, 8, 0);
    icon_on(tools, 73, 0, 14, 38, DOWN_ICON);
    body = box(screen, 0, 45, 480, 275);
    draw_page();
    lv_timer_create(tick, 175, NULL);
}
