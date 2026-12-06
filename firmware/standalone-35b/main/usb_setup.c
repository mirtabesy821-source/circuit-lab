#include <stdbool.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include "board.h"
#include "board_photo.h"
#include "driver/usb_serial_jtag.h"
#include "driver/usb_serial_jtag_vfs.h"
#include "esp_check.h"
#include "esp_log.h"
#include "esp_heap_caps.h"
#include "esp_rom_crc.h"
#include "esp_timer.h"
#include "mbedtls/base64.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "lab_circuit.h"
#include "network.h"
#include "photo_fixture.inc"
#include "voice_fixture.h"

#define KEY_PREFIX "XWDKEY1 "
enum { KEY_LIMIT=160, LINE_LIMIT=sizeof(KEY_PREFIX)-1+KEY_LIMIT };
static const char *TAG="usb_setup";
static portMUX_TYPE probe_guard=portMUX_INITIALIZER_UNLOCKED;
enum { GEN, VA, PHOTO, ASR, REPORT_SIZE=240 };
static char probe_report[4][REPORT_SIZE]={"XWDGEN IDLE\n","XWDVA IDLE\n","XWDPHOTO IDLE\n","XWDASR IDLE\n"};
extern void app_request_measurement_preview(void);

typedef struct {
    char text[LINE_LIMIT+1];
    size_t length;
    bool dropping, bad_key, test_started;
} setup_input_t;

static void wipe(void *data,size_t length) {
    volatile uint8_t *p=data;
    while (length--) *p++=0;
}

static bool send_line(const char *line) {
    const size_t n=strlen(line);
    return usb_serial_jtag_write_bytes(line,n,pdMS_TO_TICKS(200))==(int)n;
}

static void store_probe_report(int mode,const char *line) {
    portENTER_CRITICAL(&probe_guard);
    strlcpy(probe_report[mode],line,REPORT_SIZE);
    portEXIT_CRITICAL(&probe_guard);
}

static void send_probe_report(int mode) {
    char line[REPORT_SIZE];
    portENTER_CRITICAL(&probe_guard);
    memcpy(line,probe_report[mode],sizeof(line));
    portEXIT_CRITICAL(&probe_guard);
    send_line(line);
}

static bool begin_probe(int mode,const char *running) {
    portENTER_CRITICAL(&probe_guard);
    bool available=strcmp(probe_report[mode],running)!=0;
    if (available) strcpy(probe_report[mode],running);
    portEXIT_CRITICAL(&probe_guard);
    return available;
}

static const char *probe_error_code(const char *error) {
    static const char *const allowed[]={"cloud","no_proposal","invalid_proposal","memory"};
    for (size_t i=0;i<sizeof(allowed)/sizeof(allowed[0]);++i)
        if (error && !strcmp(error,allowed[i])) return allowed[i];
    return "request_failed";
}

static void generation_finished(const LabCircuit *c,const char *error) {
    char line[REPORT_SIZE];
    if (!c) {
        snprintf(line,sizeof(line),"XWDGEN FAIL reason=%s\n",probe_error_code(error));
    } else {
        int cells=0, switches=0, lamps=0, parts=0, toggle=-1, bulb[2]={-1,-1};
        for (int i=0;i<LAB_PARTS;++i) {
            if (c->parts[i].kind!=EMPTY) ++parts;
            if (c->parts[i].kind==CELL) ++cells;
            if (c->parts[i].kind==SWITCH) { ++switches; toggle=i; }
            if (c->parts[i].kind==LAMP) {
                if (lamps<2) bulb[lamps]=i;
                ++lamps;
            }
        }
        bool expected=parts==4 && cells==1 && switches==1 && lamps==2;
        int closed=-1, opened=-1, without[2]={-1,-1};
        if (expected) {
            LabCircuit copy=*c;
            LabResult before=lab_solve(&copy);
            closed=before.lit;
            expected=copy.parts[toggle].closed && before.has_cell && !before.shorted && closed==2;
            copy.parts[toggle].closed=0;
            LabResult off=lab_solve(&copy);
            opened=off.lit;
            expected=expected && !off.shorted && opened==0;
            for (int n=0;n<2;++n) {
                copy=*c;
                // Removing the bulb leaves the wires on each socket contact in place.
                copy.parts[bulb[n]].kind=EMPTY;
                LabResult single=lab_solve(&copy);
                without[n]=single.lit;
                expected=expected && !single.shorted && single.current[bulb[1-n]] && without[n]==1;
            }
        }
        snprintf(line,sizeof(line),"XWDGEN %s parts=%d cells=%d switches=%d lamps=%d wires=%u closed=%d open=%d without1=%d without2=%d\n",
                 expected ? "PASS" : "FAIL",parts,cells,switches,lamps,(unsigned)c->wire_count,
                 closed,opened,without[0],without[1]);
    }
    store_probe_report(GEN,line);
}

static void measurement_finished(const LabCircuit *c,const char *error) {
    char line[REPORT_SIZE];
    const char *source=net_is_local_lesson("伏安法测量电阻") ? "lesson" : "cloud";
    if (!c) {
        snprintf(line,sizeof(line),"XWDVA FAIL src=%s reason=%s\n",source,probe_error_code(error));
        store_probe_report(VA,line);
        return;
    }
    int count[LAB_KIND_COUNT]={0}, index[LAB_KIND_COUNT]={0}, parts=0;
    for (int i=0;i<LAB_PARTS;++i) {
        int k=c->parts[i].kind;
        if (k!=EMPTY) { ++count[k]; index[k]=i; ++parts; }
    }
    if (parts!=6 || count[CELL]!=1 || count[SWITCH]!=1 || count[RESISTOR]!=1 ||
        count[AMMETER]!=1 || count[VOLTMETER]!=1 || count[RHEOSTAT]!=1) {
        snprintf(line,sizeof(line),"XWDVA FAIL src=%s reason=parts\n",source);
        store_probe_report(VA,line);
        return;
    }
    LabCircuit copy=*c;
    const int s=index[SWITCH],r=index[RESISTOR],a=index[AMMETER],v=index[VOLTMETER];
    float u[3],i_read[3],ratio[2]={0};
    int node[LAB_PINS];
    for (int p=0;p<LAB_PINS;++p) node[p]=p;
    for (int w=0;w<c->wire_count;++w) join_pins(node,c->wires[w].a,c->wires[w].b);
    int r0=pin_root(node,lab_pin(r,0)),r1=pin_root(node,lab_pin(r,1));
    int v0=pin_root(node,lab_pin(v,0)),v1=pin_root(node,lab_pin(v,1));
    bool ok=!c->parts[s].closed && r0!=r1 && ((r0==v0 && r1==v1) || (r0==v1 && r1==v0));
    for (int n=0;n<3;++n) {
        copy.parts[s].closed=n!=2;
        copy.slider[index[RHEOSTAT]]=n==0 ? 20 : 80;
        LabResult result=lab_solve(&copy);
        u[n]=fabsf(result.volts[v]);
        i_read[n]=fabsf(result.amps[a]);
        ok=ok && result.has_cell && !result.shorted && result.volts_known[v] && result.amps_known[a] &&
           result.volts_known[r] && result.amps_known[r] && fabsf(u[n]-fabsf(result.volts[r]))<0.002f &&
           fabsf(i_read[n]-fabsf(result.amps[r]))<0.0002f;
        if (n<2) {
            if (i_read[n]>0.0001f) ratio[n]=u[n]/i_read[n];
            ok=ok && fabsf(ratio[n]-10.0f)<0.02f;
        }
    }
    ok=ok && fabsf(i_read[0]-i_read[1])>0.001f && fabsf(u[0]-u[1])>0.01f &&
       u[2]<0.001f && i_read[2]<0.0001f;
    snprintf(line,sizeof(line),"XWDVA %s src=%s parts=%d wires=%u mV20=%ld mA20=%ld mOhm20=%ld mV80=%ld mA80=%ld mOhm80=%ld open_mV=%ld open_mA=%ld\n",
             ok ? "PASS" : "FAIL",source,parts,(unsigned)c->wire_count,
             lroundf(u[0]*1000),lroundf(i_read[0]*1000),lroundf(ratio[0]*1000),
             lroundf(u[1]*1000),lroundf(i_read[1]*1000),lroundf(ratio[1]*1000),
             lroundf(u[2]*1000),lroundf(i_read[2]*1000));
    store_probe_report(VA,line);
}

static void photo_finished(bool ok) {
    store_probe_report(PHOTO,ok ? "XWDPHOTO PASS\n" : "XWDPHOTO FAIL\n");
}

static void speech_finished(bool ok) {
    store_probe_report(ASR,ok ? "XWDASR PASS\n" : "XWDASR FAIL\n");
}

static void send_lab_screen(void) {
    const unsigned count=BOARD_UI_WIDTH*BOARD_UI_HEIGHT;
    uint8_t *pixels=heap_caps_malloc(count*2,MALLOC_CAP_SPIRAM|MALLOC_CAP_8BIT);
    if (!pixels) { send_line("\nXWDSCREEN NO_MEMORY\n"); return; }
    if (!board_capture_lab_frame(pixels,count*2)) {
        free(pixels);
        send_line("\nXWDSCREEN OPEN_LAB\n");
        return;
    }

    // Each complete record fits the 256-byte USB TX ring, independently of console logs.
    char line[200];
    snprintf(line,sizeof(line),"\nXWDSCREEN RGB565BE %u %u %08lx\n",BOARD_UI_WIDTH,BOARD_UI_HEIGHT,
             (unsigned long)esp_rom_crc32_le(0,pixels,count*2));
    bool ok=send_line(line);
    const int64_t deadline=esp_timer_get_time()+15000000;
    unsigned offset=0;
    while (ok && offset<count && esp_timer_get_time()<deadline) {
        uint8_t packed[120];
        unsigned first=offset, n=0;
        while (offset<count && n<sizeof(packed)) {
            const uint8_t high=pixels[offset*2], low=pixels[offset*2+1];
            unsigned run=1;
            while (run<255 && offset+run<count &&
                   pixels[(offset+run)*2]==high && pixels[(offset+run)*2+1]==low) ++run;
            packed[n++]=run; packed[n++]=high; packed[n++]=low;
            offset+=run;
        }
        size_t prefix=snprintf(line,sizeof(line),"XWDPX %u ",first), encoded;
        ESP_ERROR_CHECK(mbedtls_base64_encode((unsigned char *)line+prefix,sizeof(line)-prefix-2,
                                              &encoded,packed,n)==0 ? ESP_OK : ESP_ERR_INVALID_SIZE);
        line[prefix+encoded]='\n';
        line[prefix+encoded+1]=0;
        ok=send_line(line);
    }
    free(pixels);
    if (ok) send_line(offset==count ? "XWDSCREEN END\n" : "XWDSCREEN TIMEOUT\n");
}

static void finish_line(setup_input_t *input) {
    static net_snapshot_t status;
    if (input->dropping) {
        if (input->bad_key) ESP_LOGI(TAG,"XWDKEY ERR");
    } else if (!strncmp(input->text,KEY_PREFIX,sizeof(KEY_PREFIX)-1)) {
        char error[128]={0};
        bool saved=net_save_key(input->text+sizeof(KEY_PREFIX)-1,error);
        wipe(error,sizeof(error));
        if (saved) input->test_started=false;
        wipe(input->text,sizeof(input->text));
        ESP_LOGI(TAG,"XWDKEY %s",saved ? "OK" : "ERR");
    } else if (!strcmp(input->text,"XWDSCREEN1")) {
        send_lab_screen();
    } else if (!strcmp(input->text,"XWDOPENVA1")) {
        app_request_measurement_preview();
        send_line("XWDVA PREVIEW_REQUESTED\n");
    } else if (!strcmp(input->text,"XWDCAMERA1")) {
        char line[64];
        snprintf(line,sizeof(line),"XWDCAMERA %s\n",board_photo_identify());
        send_line(line);
    } else if (!strcmp(input->text,"XWDASRTEST1")) {
        if(begin_probe(ASR,"XWDASR RUNNING\n") &&
           !net_speech_probe(voice_fixture_pcm,VOICE_FIXTURE_SAMPLES,VOICE_FIXTURE_TEXT,speech_finished))
            store_probe_report(ASR,"XWDASR REJECTED\n");
        send_probe_report(ASR);
    } else if (!strcmp(input->text,"XWDASRSTATE1")) {
        send_probe_report(ASR);
    } else if (!strcmp(input->text,"XWDPHOTOTEST1")) {
        if (begin_probe(PHOTO,"XWDPHOTO RUNNING\n") &&
            !net_photo_probe(photo_fixture_jpeg,sizeof(photo_fixture_jpeg),photo_finished))
            store_probe_report(PHOTO,"XWDPHOTO REJECTED\n");
        send_probe_report(PHOTO);
    } else if (!strcmp(input->text,"XWDPHOTOSTATE1")) {
        send_probe_report(PHOTO);
    } else if (!strcmp(input->text,"XWDGENTEST1") || !strcmp(input->text,"XWDVATEST1")) {
        int mode=!strcmp(input->text,"XWDVATEST1") ? VA : GEN;
        if (begin_probe(mode,mode==VA ? "XWDVA RUNNING\n" : "XWDGEN RUNNING\n")) {
            bool accepted=mode==VA ? net_measurement_probe(measurement_finished) : net_generation_probe(generation_finished);
            if (!accepted) store_probe_report(mode,mode==VA ? "XWDVA REJECTED\n" : "XWDGEN REJECTED\n");
        }
        send_probe_report(mode);
    } else if (!strcmp(input->text,"XWDGENSTATE1") || !strcmp(input->text,"XWDVASTATE1")) {
        send_probe_report(!strcmp(input->text,"XWDVASTATE1") ? VA : GEN);
    } else if (!strcmp(input->text,"XWDSTATE1")) {
        net_poll(&status);
        ESP_LOGI(TAG,"XWDSTATE online=%d key=%d busy=%d reply_revision=%lu time_ok=%d",
                 status.online,status.has_chat_key,status.busy,(unsigned long)status.reply_revision,
                 time(NULL)>=1704067200);
        wipe(&status,sizeof(status));
    } else if (!strcmp(input->text,"XWDTEST1")) {
        if (input->test_started) ESP_LOGI(TAG,"XWDTEST ALREADY");
        else {
            input->test_started=net_ask("请简要说明伏安法测电阻的步骤。","USB 连通性测试，未提供画布。");
            ESP_LOGI(TAG,"XWDTEST %s",input->test_started ? "STARTED" : "ERR");
        }
    }
    wipe(input->text,sizeof(input->text));
    input->length=0;
    input->dropping=false;
    input->bad_key=false;
}

static void discard_line(setup_input_t *input) {
    input->bad_key=!strncmp(input->text,KEY_PREFIX,sizeof(KEY_PREFIX)-1);
    wipe(input->text,sizeof(input->text));
    input->length=0;
    input->dropping=true;
}

static void feed_byte(setup_input_t *input,uint8_t value) {
    if (value=='\n') finish_line(input);
    else if (!input->dropping) {
        if (input->length==LINE_LIMIT || value<32 || value>126) discard_line(input);
        else input->text[input->length++]=(char)value;
    }
}

static void receiver(void *unused) {
    setup_input_t input={0};
    uint8_t bytes[64];
    for (;;) {
        int n=usb_serial_jtag_read_bytes(bytes,sizeof(bytes),pdMS_TO_TICKS(2000));
        if (n==0 && input.length) discard_line(&input);
        for (int i=0;i<n;i++) {
            feed_byte(&input,bytes[i]);
            bytes[i]=0;
        }
        wipe(bytes,sizeof(bytes));
    }
}

void usb_setup_start(void) {
    if (!usb_serial_jtag_is_driver_installed()) {
        usb_serial_jtag_driver_config_t config=USB_SERIAL_JTAG_DRIVER_CONFIG_DEFAULT();
        ESP_ERROR_CHECK(usb_serial_jtag_driver_install(&config));
    }
    usb_serial_jtag_vfs_use_driver();
    ESP_ERROR_CHECK(xTaskCreate(receiver,"usb_setup",4096,NULL,3,NULL)==pdPASS ? ESP_OK : ESP_ERR_NO_MEM);
}
