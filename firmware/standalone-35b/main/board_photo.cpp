#include "board_photo.h"
#include "board.h"
#include "cloud.h"
#include "esp_camera.h"
#include "esp_heap_caps.h"
#include "esp_jpg_decode.h"
#include "driver/gpio.h"
#include "driver/i2c_master.h"
#include "driver/ledc.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "network.h"
#include <atomic>
#include <cstdlib>
#include <cstring>
#include <new>
extern "C" {
#include "native_fonts.h"
}

namespace {
constexpr int width=256, height=192;
std::atomic_bool camera_busy{false};

struct Shot {
    std::atomic_int refs{1};
    std::atomic_bool done{false};
    uint8_t *jpeg=nullptr,*pixels=nullptr;
    size_t length=0;
    const char *error=nullptr;
    ~Shot() { free(jpeg); free(pixels); }
};

struct Screen {
    char *circuit=nullptr;
    void (*back)()=nullptr;
    Shot *shot=nullptr;
    lv_obj_t *root=nullptr,*status=nullptr,*take=nullptr,*send=nullptr,*image=nullptr;
    lv_img_dsc_t descriptor{};
    lv_timer_t *timer=nullptr;
};

void release(Shot *s) {
    if (s && s->refs.fetch_sub(1)==1) delete s;
}

esp_err_t wake_camera() {
    esp_err_t err=board_camera_set_awake(false);
    if (err!=ESP_OK) return err;
    vTaskDelay(pdMS_TO_TICKS(10));
    err=board_camera_set_awake(true);
    if (err==ESP_OK) vTaskDelay(pdMS_TO_TICKS(20));
    return err;
}

size_t read_jpeg(void *arg,size_t index,uint8_t *out,size_t len) {
    auto *s=static_cast<Shot *>(arg);
    if (index>s->length) return 0;
    if (len>s->length-index) len=s->length-index;
    if (out) memcpy(out,s->jpeg+index,len);
    return len;
}

bool write_preview(void *arg,uint16_t x,uint16_t y,uint16_t w,uint16_t h,uint8_t *rgb) {
    auto *s=static_cast<Shot *>(arg);
    if (!rgb) {
        if (x==0 && y==0 && (w!=width || h!=height)) s->error="照片尺寸异常，请重拍";
        return s->error==nullptr;
    }
    if (x+w>width || y+h>height || s->error) return false;
    for (int row=0;row<h;++row) {
        uint8_t *dst=s->pixels+2*((y+row)*width+x);
        for (int col=0;col<w;++col,rgb+=3,dst+=2) {
            unsigned pixel=((rgb[0]&0xf8)<<8) | ((rgb[1]&0xfc)<<3) | (rgb[2]>>3);
            dst[0]=pixel>>8;dst[1]=pixel;
        }
    }
    return true;
}

void capture(void *arg) {
    auto *s=static_cast<Shot *>(arg);
    camera_config_t c{};
    // Waveshare 3.5B DVP connector. SCCB shares the existing touch/codec I2C bus.
    c.pin_d0=45;c.pin_d1=47;c.pin_d2=48;c.pin_d3=46;
    c.pin_d4=42;c.pin_d5=40;c.pin_d6=39;c.pin_d7=21;
    c.pin_xclk=38;c.pin_pclk=41;c.pin_vsync=17;c.pin_href=18;
    c.pin_sccb_sda=-1;c.pin_sccb_scl=-1;c.sccb_i2c_port=0;
    c.pin_pwdn=-1;c.pin_reset=-1;c.ledc_timer=LEDC_TIMER_1;c.ledc_channel=LEDC_CHANNEL_1;
    c.xclk_freq_hz=20000000;c.frame_size=FRAMESIZE_XGA;c.pixel_format=PIXFORMAT_JPEG;
    c.fb_count=1;c.fb_location=CAMERA_FB_IN_PSRAM;c.grab_mode=CAMERA_GRAB_WHEN_EMPTY;c.jpeg_quality=12;
    esp_err_t err=wake_camera();
    if (err==ESP_OK) err=esp_camera_init(&c);
    if (err!=ESP_OK) {
        s->error=err==ESP_ERR_NO_MEM ? "拍照内存不足" : "摄像头未就绪，请检查排线与模块";
    } else {
        sensor_t *sensor=esp_camera_sensor_get();
        if (!sensor || sensor->set_vflip(sensor,1)!=0) s->error="摄像头方向设置失败";
        camera_fb_t *frame=s->error ? nullptr : esp_camera_fb_get();
        if (!s->error && (!frame || frame->format!=PIXFORMAT_JPEG || frame->width!=1024 ||
                          frame->height!=768 || !frame->len))
            s->error="未取得有效照片，请重拍";
        if (!s->error && frame->len>CLOUD_PHOTO_MAX) s->error="照片过大，请靠近题目重拍";
        if (!s->error) {
            s->jpeg=static_cast<uint8_t *>(heap_caps_malloc(frame->len,MALLOC_CAP_SPIRAM|MALLOC_CAP_8BIT));
            if (!s->jpeg) s->error="照片内存不足";
            else {s->length=frame->len;memcpy(s->jpeg,frame->buf,s->length);}
        }
        if (frame) esp_camera_fb_return(frame);
        if (esp_camera_deinit()!=ESP_OK && !s->error) s->error="摄像头关闭失败";
    }
    if (board_camera_set_awake(false)!=ESP_OK) s->error="摄像头休眠失败";
    if (!s->error) {
        s->pixels=static_cast<uint8_t *>(heap_caps_malloc(width*height*2,MALLOC_CAP_SPIRAM|MALLOC_CAP_8BIT));
        if (!s->pixels) s->error="照片预览内存不足";
        else if (esp_jpg_decode(s->length,JPG_SCALE_4X,read_jpeg,write_preview,s)!=ESP_OK) s->error="照片解码失败";
    }
    camera_busy.store(false);
    s->done.store(true);
    release(s);
    vTaskDelete(nullptr);
}

void drop_photo(Screen *p) {
    if (p->image) {
        lv_img_cache_invalidate_src(&p->descriptor);
        lv_obj_del(p->image);
        p->image=nullptr;
    }
    release(p->shot);
    p->shot=nullptr;
    lv_obj_add_state(p->send,LV_STATE_DISABLED);
}

void observe(lv_timer_t *timer) {
    auto *p=static_cast<Screen *>(timer->user_data);
    Shot *s=p->shot;
    if (!s || !s->done.load()) return;
    lv_timer_pause(timer);
    lv_obj_clear_state(p->take,LV_STATE_DISABLED);
    if (s->error) {lv_label_set_text(p->status,s->error);drop_photo(p);return;}
    p->descriptor.header.cf=LV_IMG_CF_TRUE_COLOR;
    p->descriptor.header.w=width;p->descriptor.header.h=height;
    p->descriptor.data_size=width*height*2;p->descriptor.data=s->pixels;
    p->image=lv_img_create(p->root);
    lv_img_set_src(p->image,&p->descriptor);
    lv_obj_align(p->image,LV_ALIGN_CENTER,0,-7);
    lv_obj_clear_state(p->send,LV_STATE_DISABLED);
    lv_label_set_text(p->status,"确认画面清楚后，点发送识图");
}

void on_take(lv_event_t *event) {
    auto *p=static_cast<Screen *>(lv_event_get_user_data(event));
    if (camera_busy.exchange(true)) {lv_label_set_text(p->status,"上一张照片正在处理");return;}
    drop_photo(p);
    auto *s=new(std::nothrow) Shot;
    if (!s) {camera_busy=false;lv_label_set_text(p->status,"拍照内存不足");return;}
    s->refs=2;
    if (xTaskCreate(capture,"photo_capture",8192,s,4,nullptr)!=pdPASS) {
        delete s;camera_busy=false;lv_label_set_text(p->status,"无法启动拍照");return;
    }
    p->shot=s;
    lv_obj_add_state(p->take,LV_STATE_DISABLED);
    lv_label_set_text(p->status,"正在拍照");
    lv_timer_resume(p->timer);
}

void on_send(lv_event_t *event) {
    auto *p=static_cast<Screen *>(lv_event_get_user_data(event));
    if (net_ask_photo("请识别照片中的电路题或实物接线，逐条确认元件连接。连接能确定时生成可编辑电路，"
                      "看不清时请指出哪一段需要补拍。",p->circuit,
                      p->shot->jpeg,p->shot->length)) p->back();
    else lv_label_set_text(p->status,"尚未发送，请检查网络和密钥后重试");
}

lv_obj_t *button(Screen *p,const char *text,int x,lv_event_cb_t click) {
    lv_obj_t *b=lv_btn_create(p->root);
    lv_obj_set_size(b,132,40);lv_obj_align(b,LV_ALIGN_BOTTOM_MID,x,-4);
    lv_obj_set_style_bg_color(b,lv_color_hex(0x266455),0);
    lv_obj_t *l=lv_label_create(b);lv_label_set_text(l,text);
    lv_obj_set_style_text_font(l,&board_font,0);lv_obj_center(l);
    lv_obj_add_event_cb(b,click,LV_EVENT_CLICKED,p);
    return b;
}
}

extern "C" const char *board_photo_identify(void) {
    if (camera_busy.exchange(true)) return "BUSY";
    i2c_master_bus_handle_t bus=nullptr;
    ledc_timer_config_t timer{};
    timer.speed_mode=LEDC_LOW_SPEED_MODE;timer.duty_resolution=LEDC_TIMER_1_BIT;
    timer.timer_num=LEDC_TIMER_1;timer.freq_hz=10000000;timer.clk_cfg=LEDC_AUTO_CLK;
    ledc_channel_config_t clk{};
    clk.gpio_num=38;clk.speed_mode=LEDC_LOW_SPEED_MODE;clk.channel=LEDC_CHANNEL_1;
    clk.timer_sel=LEDC_TIMER_1;clk.duty=1;
    const char *answer="ERROR";
    if (i2c_master_get_bus_handle(I2C_NUM_0,&bus)==ESP_OK && ledc_timer_config(&timer)==ESP_OK &&
        ledc_channel_config(&clk)==ESP_OK) {
        // Only sensor ID registers are read. The LCD_CAM capture engine and DMA stay idle.
        const bool awake=wake_camera()==ESP_OK;
        answer=awake ? "NO_RESPONSE" : "ERROR";
        const int addresses[]={0x3c,0x30};
        for (int addr : addresses) {
            if (!awake) break;
            esp_err_t found=i2c_master_probe(bus,addr,100);
            if (found==ESP_ERR_NOT_FOUND) continue;
            if (found!=ESP_OK) {answer="ERROR";break;}
            i2c_device_config_t d{};d.dev_addr_length=I2C_ADDR_BIT_LEN_7;
            d.device_address=addr;d.scl_speed_hz=100000;
            i2c_master_dev_handle_t device=nullptr;
            if (i2c_master_bus_add_device(bus,&d,&device)!=ESP_OK) {answer="ERROR";break;}
            uint8_t reg[]={0x30,0x0a},id[2]={};
            esp_err_t e=i2c_master_transmit_receive(device,addr==0x3c ? reg : reg+1,addr==0x3c ? 2 : 1,id,2,100);
            answer=e!=ESP_OK ? "RESPONDING" : id[0]==0x56 && id[1]==0x40 ? "OV5640" :
                   id[0]==0x26 ? "OV2640" : "RESPONDING";
            if (i2c_master_bus_rm_device(device)!=ESP_OK) answer="ERROR";
            break;
        }
        if (board_camera_set_awake(false)!=ESP_OK) answer="ERROR";
        esp_err_t stopped=ledc_stop(LEDC_LOW_SPEED_MODE,LEDC_CHANNEL_1,0);
        esp_err_t paused=ledc_timer_pause(LEDC_LOW_SPEED_MODE,LEDC_TIMER_1);
        esp_err_t released=gpio_reset_pin(GPIO_NUM_38);
        if (stopped!=ESP_OK || paused!=ESP_OK || released!=ESP_OK) answer="ERROR";
    }
    camera_busy.store(false);
    return answer;
}

extern "C" void board_photo_show(lv_obj_t *parent,const char *circuit,void (*back)()) {
    auto *p=new(std::nothrow) Screen;
    if (!p || !(p->circuit=strdup(circuit))) {
        delete p;
        lv_obj_t *l=lv_label_create(parent);lv_obj_set_style_text_font(l,&board_font,0);
        lv_label_set_text(l,"拍照页内存不足");lv_obj_center(l);return;
    }
    p->back=back;p->root=lv_obj_create(parent);
    lv_obj_remove_style_all(p->root);lv_obj_set_size(p->root,lv_pct(100),lv_pct(100));
    lv_obj_clear_flag(p->root,LV_OBJ_FLAG_SCROLLABLE);
    p->status=lv_label_create(p->root);
    lv_label_set_text(p->status,"对准题目或实物接线后拍照");
    lv_obj_set_style_text_font(p->status,&board_font,0);lv_obj_align(p->status,LV_ALIGN_TOP_MID,0,4);
    button(p,"返回",-145,[](lv_event_t *e){static_cast<Screen *>(lv_event_get_user_data(e))->back();});
    p->take=button(p,"拍照",0,on_take);p->send=button(p,"发送识图",145,on_send);
    lv_obj_add_state(p->send,LV_STATE_DISABLED);
    p->timer=lv_timer_create(observe,100,p);lv_timer_pause(p->timer);
    lv_obj_add_event_cb(p->root,[](lv_event_t *e){
        auto *p=static_cast<Screen *>(lv_event_get_user_data(e));
        lv_timer_del(p->timer);
        if (p->image) lv_img_cache_invalidate_src(&p->descriptor);
        release(p->shot);free(p->circuit);delete p;
    },LV_EVENT_DELETE,p);
}
