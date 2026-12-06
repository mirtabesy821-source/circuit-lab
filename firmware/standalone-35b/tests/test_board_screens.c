/* Run with a 480x320 LVGL display, a synthetic pointer, and four memory-backed
 * fixture workspaces. The harness supplies only input, pixels and mock storage. */
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "lvgl.h"
#include "network.h"
#include "board_inquiry.h"

void screen_tap(int x,int y);
void screen_export(const char *name);
uint32_t screen_hash_area(int x,int y,int w,int h);
int fixture_bytes(void);
void fixture_fingerprint(void *out);

static lv_obj_t *control(lv_obj_t *obj,const char *text)
{
    if(lv_obj_has_flag(obj,LV_OBJ_FLAG_HIDDEN)) return NULL;
    if(lv_obj_check_type(obj,&lv_btn_class)) {
        lv_obj_t *label=lv_obj_get_child(obj,0);
        if(label && lv_obj_check_type(label,&lv_label_class) && !strcmp(lv_label_get_text(label),text))
            return obj;
    }
    for(int i=0;i<lv_obj_get_child_cnt(obj);i++) {
        lv_obj_t *found=control(lv_obj_get_child(obj,i),text);
        if(found) return found;
    }
    return NULL;
}

static void press(const char *title)
{
    lv_obj_t *button=control(lv_scr_act(),title);
    if(!button) {fprintf(stderr,"Missing screen control: %s\n",title);exit(3);}
    lv_area_t r;lv_obj_get_coords(button,&r);
    screen_tap((r.x1+r.x2)/2,(r.y1+r.y2)/2);
}

void test_board_screens(void)
{
    int bytes=fixture_bytes();
    unsigned char *before=malloc(bytes),*after=malloc(bytes);
    assert(before && after);fixture_fingerprint(before);
    press("画布工具");press("适合窗口");
    uint32_t physical=screen_hash_area(12,99,453,173);
    press("电路图");
    uint32_t schematic=screen_hash_area(12,99,453,173);assert(schematic!=physical);
    press("双图对照");assert(screen_hash_area(12,99,453,173)!=schematic);
    press("实物图");assert(screen_hash_area(12,99,453,173)==physical);

    press("画布工具");press("我的画布");
    assert(control(lv_scr_act(),"当前 · 画布 1") && control(lv_scr_act(),"画布 2") &&
           control(lv_scr_act(),"画布 3") && control(lv_scr_act(),"画布 4"));
    screen_export("workspaces");
    press("对比实验");press("画布 4");screen_export("comparison");
    uint32_t pair=screen_hash_area(10,80,450,130);
    press("放大对照");assert(pair!=screen_hash_area(10,80,450,130));
    press("并排查看");assert(pair==screen_hash_area(10,80,450,130));
    press("放大当前");press("返回我的画布");
    assert(control(lv_scr_act(),"当前 · 画布 1"));
    fixture_fingerprint(after);assert(!memcmp(before,after,bytes));
    press("画布 4");
    press("画布工具");press("我的画布");assert(control(lv_scr_act(),"当前 · 画布 4"));
    press("画布 1");

    screen_tap(25,22);press("教材实验");
    assert(net_lesson_count()>=10);
    for(unsigned lesson=0;lesson<net_lesson_count();lesson++) {
        press(net_lesson_title(lesson));
        assert(control(lv_scr_act(),"应用到画布"));
        uint32_t first=screen_hash_area(12,89,456,145);
        screen_tap(278,294);assert(first!=screen_hash_area(12,89,456,145));
        if(lesson==0) screen_export("measurement-schematic");
        if(lesson==9) screen_export("home-schematic");
        screen_tap(178,294);assert(first==screen_hash_area(12,89,456,145));
        if(lesson==0) screen_export("measurement-physical");
        if(lesson==9) screen_export("home-physical");
        press("实验指引");
        unsigned count=board_inquiry_count(lesson);assert(count>=3);
        for(unsigned i=0;i<count;i++) {
            press("查看预期现象");assert(control(lv_scr_act(),"再看问题"));
            if(lesson==9 && i+1==count) screen_export("home-inquiry");
            if(i+1<count) press("下一步");
        }
        press("上一步");press("返回预览");press("教材实验");
    }
    screen_tap(25,22);screen_tap(78,114);press("记录");
    press("上一轮");assert(!control(lv_scr_act(),"上一轮"));
    press("下一轮");assert(!control(lv_scr_act(),"下一轮"));
    press("返回对话");
    fixture_fingerprint(after);assert(!memcmp(before,after,bytes));free(before);free(after);
    puts("PASS four workspace tiles and switch/return, canvas physical/schematic/comparison, every lesson and every inquiry step, preview mode pixel differences, household lesson, all stored fixture bytes unchanged");
}
