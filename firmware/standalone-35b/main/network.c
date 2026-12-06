#include "network.h"
#include "cloud.h"
#include "cloud_circuit.h"
#include "lab_proposal.h"
#include "portal_page.h"
#include <stdio.h>
#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include "cJSON.h"
#include "esp_event.h"
#include "esp_heap_caps.h"
#include "esp_http_server.h"
#include "esp_mac.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_netif_sntp.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "lwip/inet.h"
#include "lwip/sockets.h"
#include "nvs.h"

#define PORTAL_IP "192.168.71.1"
typedef struct { char ssid[33], password[64], key[161]; } credentials_t;
typedef struct {
    cloud_turn_t turn;
    LabCircuit proposal;
} saved_reply_t;
typedef struct {
    char key[161], question[512], circuit[8192];
    int16_t *pcm;
    size_t samples;
    uint8_t *jpeg;
    size_t image_length;
    saved_reply_t reply;
    net_probe_done_t probe_done;
    void (*media_done)(bool ok);
    bool has_prior_proposal, local_lesson;
} job_t;
static SemaphoreHandle_t guard;
static nvs_handle_t nvs;
static net_snapshot_t state;
static credentials_t credentials;
enum { RECENT_TURNS=4 };
static cloud_turn_t *recent;
static unsigned recent_count;
static char phone_question[512], transcript[512];
static bool want_portal, apply_wifi;
static int64_t next_connect;
static esp_netif_t *ap_netif;
static const char *TAG="circuit_portal";
static char portal_uri[]="http://" PORTAL_IP "/";
static httpd_handle_t server;
static void lock(void) { xSemaphoreTake(guard,portMAX_DELAY); }
static void unlock(void) { xSemaphoreGive(guard); }
static void set_status(const char *status) {
    strlcpy(state.status,status,sizeof(state.status));
    state.revision++;
}
static void read_blob(const char *name,void *buffer,size_t capacity) {
    size_t length=capacity;
    esp_err_t e=nvs_get_blob(nvs,name,buffer,&length);
    if (e == ESP_ERR_NVS_NOT_FOUND) return;
    ESP_ERROR_CHECK(e);
    ESP_ERROR_CHECK(length == capacity ? ESP_OK : ESP_ERR_INVALID_SIZE);
}
static esp_err_t save_blob(const char *name,const void *buffer,size_t length) {
    esp_err_t err=nvs_set_blob(nvs,name,buffer,length);
    return err == ESP_OK ? nvs_commit(nvs) : err;
}
void net_poll(net_snapshot_t *out) { lock(); *out=state; unlock(); }
void net_set_provisioning(bool enabled) { lock(); want_portal=enabled; unlock(); }
static bool take_text(char *source,char *out,size_t capacity) {
    lock();
    bool ready=source[0] && strlen(source)<capacity;
    if (ready) { strcpy(out,source); source[0]=0; }
    unlock();
    return ready;
}
bool net_take_phone_question(char *out,size_t capacity) {return take_text(phone_question,out,capacity);}
bool net_take_transcript(char *out,size_t capacity) {return take_text(transcript,out,capacity);}

static void cloud_worker(void *arg) {
    job_t *job=arg;
    char error[192]="";
    char *result=heap_caps_calloc(1,4096,MALLOC_CAP_SPIRAM|MALLOC_CAP_8BIT);
    char *graph_json=job->pcm ? NULL : heap_caps_calloc(1,CLOUD_CIRCUIT_CAP,MALLOC_CAP_SPIRAM|MALLOC_CAP_8BIT);
    bool ok=false, has_proposal=false;
    const char *probe_error="cloud";
    if (!result || (!job->pcm && !graph_json)) {
        strcpy(error,"内存不足，请重试");
        probe_error="memory";
    }
    else if (job->pcm) ok=cloud_transcribe(job->key,job->pcm,job->samples,result,sizeof(transcript),error);
    else {
        if (job->has_prior_proposal) {
            strlcat(job->circuit,"\n上轮候选方案（可能尚未应用）：",sizeof(job->circuit));
            size_t used=strlen(job->circuit);
            lab_describe_model(&job->reply.proposal,job->circuit+used,sizeof(job->circuit)-used);
        }
        if (job->local_lesson) {
            ok=cloud_local_lesson(job->question,result,4096,graph_json);
            if (!ok) strcpy(error,"未能打开教材实验");
        } else {
            // Only one worker is admitted at a time. History is immutable until this reply completes.
            size_t count=(job->probe_done || job->media_done) ? 0 : recent_count;
            ok=cloud_chat_history(job->key,recent,count,job->question,job->circuit,job->jpeg,job->image_length,
                                  result,4096,graph_json,error);
        }
        if (ok && graph_json[0]) {
            ok=lab_parse_proposal(graph_json,&job->reply.proposal,error);
            has_proposal=ok;
            probe_error="invalid_proposal";
        } else if (ok) probe_error="no_proposal";
    }
    free(graph_json);
    lock();
    if (job->probe_done || job->media_done) {
        state.revision++;
    } else if (ok && job->pcm) {
        strlcpy(transcript,result,sizeof(transcript));
        set_status("转写完成，可编辑后发送");
    } else if (ok) {
        strcpy(state.question,job->question);
        strcpy(state.answer,result);
        state.reply_revision++;
        state.has_proposal=has_proposal;
        state.proposal=job->reply.proposal;
        strcpy(job->reply.turn.question,job->question);
        strcpy(job->reply.turn.answer,result);
        if (recent_count==RECENT_TURNS) {
            memmove(recent,recent+1,(RECENT_TURNS-1)*sizeof(*recent));
            --recent_count;
        }
        recent[recent_count++]=job->reply.turn;
        size_t length=has_proposal ? sizeof(job->reply) : sizeof(cloud_turn_t);
        esp_err_t e=save_blob("last_turn",&job->reply,length);
        set_status(e == ESP_OK ? "回答已保存" : "收到回答，保存失败");
    } else set_status(error);
    state.busy=false;
    unlock();
    if (job->probe_done)
        job->probe_done(has_proposal ? &job->reply.proposal : NULL, has_proposal ? NULL : probe_error);
    if (job->media_done && job->pcm) job->media_done(ok && strstr(result,job->question)!=NULL);
    else if (job->media_done) {
        const char *number=ok ? result+strspn(result," \t\r\n") : "";
        job->media_done(!strncmp(number,"47",2) && number[2+strspn(number+2," \t\r\n")]==0);
    }
    free(job->pcm); free(job->jpeg); free(result); memset(job->key,0,sizeof(job->key)); free(job);
    vTaskDelete(NULL);
}
static bool submit(const char *question,const char *circuit,const int16_t *pcm,size_t samples,
                   const uint8_t *jpeg,size_t length,net_probe_done_t probe_done,void (*media_done)(bool)) {
    bool probe=probe_done || media_done;
    bool local=!pcm && !jpeg && question && net_is_local_lesson(question);
    lock();
    const char *error=NULL;
    if (state.busy) error="请等待当前请求完成";
    else if (!local && !state.online) error="请先连接可上网的热点";
    else if (!local && !credentials.key[0]) error="请打开配网，填写 DeepSeek Key";
    else if (!local && time(NULL)<1704067200) error="正在同步网络时间，请稍后重试";
    else if (pcm && (!samples || samples>160000)) error="请录制 10 秒以内的声音";
    else if (jpeg && (!length || length>CLOUD_PHOTO_MAX)) error="照片超过 256 KB 或数据为空";
    else if (!pcm && (!question || !question[0] || strlen(question)>=512)) error="问题为空或过长";
    else if (!pcm && (!circuit || strlen(circuit)>=4096)) error="电路描述过长";
    job_t *job=NULL;
    if (!error) {
        job=heap_caps_calloc(1,sizeof(*job),MALLOC_CAP_SPIRAM|MALLOC_CAP_8BIT);
        if (!job) error="问答内存不足";
        else if (pcm) {
            if (media_done) strlcpy(job->question,question,sizeof(job->question));
            job->pcm=heap_caps_malloc(samples*sizeof(*pcm),MALLOC_CAP_SPIRAM|MALLOC_CAP_8BIT);
            if (!job->pcm) error="录音内存不足";
            else { memcpy(job->pcm,pcm,samples*sizeof(*pcm)); job->samples=samples; }
        } else {
            strcpy(job->question,question); strcpy(job->circuit,circuit);
            if (jpeg) {
                job->jpeg=heap_caps_malloc(length,MALLOC_CAP_SPIRAM|MALLOC_CAP_8BIT);
                if (!job->jpeg) error="照片内存不足";
                else {memcpy(job->jpeg,jpeg,length);job->image_length=length;}
            }
            job->probe_done=probe_done;
            if (!probe) {
                job->has_prior_proposal=state.has_proposal;
                if (state.has_proposal) job->reply.proposal=state.proposal;
            }
        }
    }
    if (!error) {
        job->media_done=media_done;
        job->local_lesson=local;
        if (!local) strcpy(job->key,credentials.key);
        if (xTaskCreate(cloud_worker,"circuit_cloud",12288,job,4,NULL) != pdPASS)
            error="无法启动网络任务";
    }
    if (error) {
        if (!probe) set_status(error);
        if (job) { free(job->pcm);free(job->jpeg);free(job); }
    } else {
        state.busy=true;
        if (probe) state.revision++;
        else set_status(pcm ? "正在识别语音" : jpeg ? "正在识别电路照片" : local ? "正在打开教材实验" : "正在向 DeepSeek 提问");
    }
    unlock();
    return error==NULL;
}
bool net_ask(const char *question,const char *circuit) { return submit(question,circuit,NULL,0,NULL,0,NULL,NULL); }
bool net_ask_photo(const char *question,const char *circuit,const uint8_t *jpeg,size_t length) {
    return jpeg && submit(question,circuit,NULL,0,jpeg,length,NULL,NULL);
}
bool net_photo_probe(const uint8_t *jpeg,size_t bytes,void (*done)(bool)) {
    return jpeg && done && submit("只回复图片中电阻标注的整数，不用单位或解释。","当前画布为空。",NULL,0,jpeg,bytes,NULL,done);
}
bool net_speech_probe(const int8_t *audio,size_t samples,const char *expected,void (*done)(bool)) {
    if (!audio || !samples || samples>160000 || !expected || !*expected || !done) return false;
    int16_t *pcm=heap_caps_malloc(samples*sizeof(*pcm),MALLOC_CAP_SPIRAM|MALLOC_CAP_8BIT);
    if (!pcm) return false;
    for(size_t i=0;i<samples;++i) pcm[i]=(int16_t)(audio[i]*256);
    bool accepted=submit(expected,NULL,pcm,samples,NULL,0,NULL,done);
    free(pcm);
    return accepted;
}
bool net_is_local_lesson(const char *question) { return cloud_local_lesson(question,NULL,0,NULL); }
unsigned net_read_history(unsigned age,char *out,size_t capacity) {
    lock();
    unsigned total=recent_count;
    if (age<total) {
        const cloud_turn_t *turn=&recent[total-age-1];
        snprintf(out,capacity,"%s\n\n%s",turn->question,turn->answer);
    } else strlcpy(out,"还没有已完成的对话。",capacity);
    unlock();
    return total;
}
unsigned net_lesson_count(void) { return cloud_lesson_count(); }
const char *net_lesson_title(unsigned id) { return cloud_lesson_title(id); }
bool net_load_lesson(unsigned id,LabCircuit *out,char error[192]) {
    char *json=heap_caps_malloc(CLOUD_CIRCUIT_CAP,MALLOC_CAP_SPIRAM|MALLOC_CAP_8BIT);
    if (!json) { strcpy(error,"打开实验的内存不足"); return false; }
    bool ok=cloud_lesson_graph(id,json);
    if (ok) ok=lab_parse_proposal(json,out,error);
    else strcpy(error,"未找到这个教材实验");
    free(json);
    return ok;
}
bool net_measurement_probe(net_probe_done_t done) {
    return done && submit("伏安法测量电阻","当前画布为空。",NULL,0,NULL,0,done,NULL);
}
bool net_generation_probe(net_probe_done_t done) {
    return done && submit("请画一个电池、一个闭合的开关控制两个并联灯泡的电路。合上时两灯都亮，断开时全灭。",
                          "当前画布为空。",NULL,0,NULL,0,done,NULL);
}
bool net_transcribe(const int16_t *pcm,size_t samples) {
    if (!pcm) { lock(); set_status("录音为空"); unlock(); return false; }
    return submit(NULL,NULL,pcm,samples,NULL,0,NULL,NULL);
}

static uint32_t ipv4(const struct sockaddr_storage *address) {
    if (address->ss_family==AF_INET)
        return ((const struct sockaddr_in *)address)->sin_addr.s_addr;
#if CONFIG_LWIP_IPV6
    if (address->ss_family==AF_INET6) {
        const struct in6_addr *addr=&((const struct sockaddr_in6 *)address)->sin6_addr;
        if (IN6_IS_ADDR_V4MAPPED(addr)) {
            uint32_t ip;
            memcpy(&ip,addr->s6_addr+12,4);
            return ip;
        }
    }
#endif
    return 0;
}
static esp_err_t ap_socket(httpd_handle_t unused,int fd) {
    struct sockaddr_storage local={0};
    socklen_t size=sizeof(local);
    if (getsockname(fd,(struct sockaddr *)&local,&size)<0 || ipv4(&local)!=inet_addr(PORTAL_IP)) {
        ESP_LOGW(TAG,"HTTP connection to non-AP address rejected");
        return ESP_FAIL;
    }
    struct ifreq iface={0};
    if (esp_netif_get_netif_impl_name(ap_netif,iface.ifr_name)!=ESP_OK ||
        setsockopt(fd,SOL_SOCKET,SO_BINDTODEVICE,&iface,sizeof(iface))<0) {
        ESP_LOGE(TAG,"HTTP failed to bind accepted socket to SoftAP");
        return ESP_FAIL;
    }
    return ESP_OK;
}
static esp_err_t respond(httpd_req_t *req,const char *code,const char *message) {
    httpd_resp_set_status(req,code);
    httpd_resp_set_type(req,"text/plain; charset=utf-8");
    return httpd_resp_sendstr(req,message);
}
static bool accept_request(httpd_req_t *req) {
    char host[40];
    if (httpd_req_get_hdr_value_str(req,"Host",host,sizeof(host))!=ESP_OK ||
        (strcmp(host,PORTAL_IP) && strcmp(host,PORTAL_IP ":80"))) return false;
    lock(); bool enabled=want_portal; unlock();
    return enabled;
}
static esp_err_t portal_get(httpd_req_t *req) {
    if (!accept_request(req) || strcmp(req->uri,"/")) {
        httpd_resp_set_status(req,"303 See Other");
        httpd_resp_set_hdr(req,"Location",portal_uri);
        return httpd_resp_sendstr(req,"请打开设备设置页面");
    }
    char check[28];
    bool local_check=httpd_req_get_hdr_value_str(req,"User-Agent",check,sizeof(check))==ESP_OK &&
                     !strcmp(check,"CircuitLab-Selftest");
    if (!local_check) ESP_LOGI(TAG,"Serving external setup-page GET");
    httpd_resp_set_hdr(req,"Cache-Control","no-store");
    httpd_resp_set_hdr(req,"X-Frame-Options","DENY");
    httpd_resp_set_hdr(req,"Content-Security-Policy","default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'");
    httpd_resp_set_type(req,"text/html; charset=utf-8");
    return httpd_resp_send(req,portal_page,sizeof(portal_page)-1);
}
static const char *string_field(cJSON *body,const char *key,size_t max) {
    cJSON *field=cJSON_GetObjectItemCaseSensitive(body,key);
    if (!cJSON_IsString(field) || strlen(field->valuestring)>max) return NULL;
    for (const unsigned char *s=(const unsigned char *)field->valuestring;*s;s++)
        if (*s<32 && *s!='\n') return NULL;
    return field->valuestring;
}
static bool valid_secret(const char *value) {
    if (!value || !*value) return false;
    for (const unsigned char *s=(const unsigned char *)value;*s;s++) if (*s<33 || *s>126) return false;
    return true;
}
static bool store_settings(const char *ssid,const char *password,const char *key,char error[128]) {
    lock();
    credentials_t next=credentials;
    if (key) strcpy(next.key,key);
    else { strcpy(next.ssid,ssid); strcpy(next.password,password); }
    esp_err_t result=save_blob("settings",&next,sizeof(next));
    if (result==ESP_OK) {
        credentials=next;
        state.has_chat_key=state.has_speech_key=next.key[0]!=0;
        if (!key) apply_wifi=true;
        state.revision++;
        error[0]=0;
    } else strcpy(error,"保存失败，请重试");
    memset(&next,0,sizeof(next));
    unlock();
    return result==ESP_OK;
}
bool net_save_wifi(const char *ssid,const char *password,char error[128]) {
    if (!ssid || !*ssid || strlen(ssid)>32 || !password || strlen(password)>63 ||
        (*password && strlen(password)<8)) {
        strcpy(error,"请输入 1–32 字节热点名称，密码为 8–63 字节或留空");
        return false;
    }
    return store_settings(ssid,password,NULL,error);
}
bool net_save_key(const char *key,char error[128]) {
    if (!valid_secret(key) || strlen(key)>160) {
        strcpy(error,"请输入有效的 DeepSeek Key");
        return false;
    }
    return store_settings(NULL,NULL,key,error);
}
static esp_err_t portal_post(httpd_req_t *req) {
    char type[48],origin[48];
    if (!accept_request(req) || httpd_req_get_hdr_value_str(req,"Origin",origin,sizeof(origin))!=ESP_OK ||
        (strcmp(origin,"http://" PORTAL_IP) && strcmp(origin,"http://" PORTAL_IP ":80")))
        return respond(req,"403 Forbidden","请使用设备热点的设置页面");
    if (httpd_req_get_hdr_value_str(req,"Content-Type",type,sizeof(type))!=ESP_OK ||
        strcmp(type,"application/json") || !req->content_len || req->content_len>2048)
        return respond(req,"400 Bad Request","格式错误或输入过长");
    char *data=calloc(req->content_len+1,1);
    if (!data) return respond(req,"503 Service Unavailable","设备内存不足");
    size_t used=0;
    while (used<req->content_len) {
        int count=httpd_req_recv(req,data+used,req->content_len-used);
        if (count<=0) { free(data); return ESP_FAIL; }
        used+=(size_t)count;
    }
    cJSON *body=NULL;
    if (!memchr(data,0,used) && !strstr(data,"\\u0000"))
        body=cJSON_ParseWithLengthOpts(data,used+1,NULL,1);
    memset(data,0,used); free(data);
    if (!cJSON_IsObject(body)) { cJSON_Delete(body); return respond(req,"400 Bad Request","无效的数据"); }
    const char *message=NULL,*code="400 Bad Request";
    char error[128];
    const bool wifi=!strcmp(req->uri,"/wifi"), ai_key=!strcmp(req->uri,"/key");
    if (wifi) {
        const char *ssid=string_field(body,"ssid",32), *password=string_field(body,"password",63);
        if (!net_save_wifi(ssid,password,error)) message=error;
    } else if (ai_key) {
        const char *key=string_field(body,"key",160);
        if (!net_save_key(key,error)) message=error;
    } else {
        const char *question=string_field(body,"question",sizeof(phone_question)-1);
        lock();
        if (!question || !*question) message="请输入较短的问题";
        else if (phone_question[0] || state.busy) { message="设备正在处理问题"; code="409 Conflict"; }
        else strcpy(phone_question,question);
        unlock();
    }
    cJSON_Delete(body);
    if (message) return respond(req,code,message);
    return respond(req,"200 OK",wifi ? "网络已保存，开发板正在连接。" : ai_key ? "密钥已保存。" : "问题已交给开发板。");
}

static bool self_check_portal(void) {
    int fd=socket(AF_INET,SOCK_STREAM,IPPROTO_TCP);
    if (fd<0) return false;
    struct sockaddr_in addr={.sin_family=AF_INET,.sin_port=htons(80),.sin_addr.s_addr=inet_addr(PORTAL_IP)};
    struct timeval timeout={.tv_sec=1};
    bool ok=false;
    if (fcntl(fd,F_SETFL,O_NONBLOCK)<0) goto done;
    if (connect(fd,(struct sockaddr *)&addr,sizeof(addr))<0) {
        if (errno!=EINPROGRESS) goto done;
        fd_set writes; FD_ZERO(&writes); FD_SET(fd,&writes);
        if (select(fd+1,NULL,&writes,NULL,&timeout)!=1) goto done;
        int err=0; socklen_t len=sizeof(err);
        if (getsockopt(fd,SOL_SOCKET,SO_ERROR,&err,&len)<0 || err) goto done;
    }
    if (fcntl(fd,F_SETFL,0)<0) goto done;
    timeout=(struct timeval){.tv_sec=1};
    if (setsockopt(fd,SOL_SOCKET,SO_RCVTIMEO,&timeout,sizeof(timeout))<0 ||
        setsockopt(fd,SOL_SOCKET,SO_SNDTIMEO,&timeout,sizeof(timeout))<0) goto done;
    static const char get[]="GET / HTTP/1.1\r\nHost: " PORTAL_IP "\r\nUser-Agent: CircuitLab-Selftest\r\nConnection: close\r\n\r\n";
    if (send(fd,get,sizeof(get)-1,0)!=(int)(sizeof(get)-1)) goto done;
    char response[1200]; size_t used=0;
    int64_t deadline=esp_timer_get_time()+1000000;
    while (used<sizeof(response)-1 && esp_timer_get_time()<deadline) {
        int n=recv(fd,response+used,sizeof(response)-used-1,0);
        if (n<=0) break;
        used+=n; response[used]=0;
        if (strstr(response,"HTTP/1.1 200") && strstr(response,"<title>循图问电")) {
            ok=true;
            break;
        }
    }
done:
    close(fd);
    return ok;
}

static bool set_portal(bool enable) {
    esp_err_t err=ESP_OK;
    if (enable) {
        wifi_config_t config={0};
        strlcpy((char *)config.ap.ssid,state.ap_ssid,sizeof(config.ap.ssid));
        strlcpy((char *)config.ap.password,state.ap_password,sizeof(config.ap.password));
        config.ap.max_connection=2; config.ap.authmode=WIFI_AUTH_WPA2_PSK;
        config.ap.channel=1;
        err=esp_wifi_set_mode(WIFI_MODE_APSTA);
        if (err==ESP_OK) err=esp_wifi_set_config(WIFI_IF_AP,&config);
        if (err==ESP_OK) {
            httpd_config_t config_http=HTTPD_DEFAULT_CONFIG();
            config_http.open_fn=ap_socket; config_http.stack_size=6144;
            config_http.max_req_hdr_len=4096;
            config_http.uri_match_fn=httpd_uri_match_wildcard;
            config_http.max_open_sockets=3; config_http.lru_purge_enable=true;
            config_http.recv_wait_timeout=3; config_http.send_wait_timeout=3;
            err=httpd_start(&server,&config_http);
        }
        static const httpd_uri_t routes[]={
            {.uri="/*",.method=HTTP_GET,.handler=portal_get},
            {.uri="/wifi",.method=HTTP_POST,.handler=portal_post},
            {.uri="/key",.method=HTTP_POST,.handler=portal_post},
            {.uri="/question",.method=HTTP_POST,.handler=portal_post}
        };
        for (size_t i=0;err==ESP_OK && i<sizeof(routes)/sizeof(routes[0]);i++)
            err=httpd_register_uri_handler(server,&routes[i]);
        if (err==ESP_OK) ESP_LOGI(TAG,"Provisioning HTTP ready at %s",portal_uri);
    }
    if (!enable || err!=ESP_OK) {
        if (server) { ESP_ERROR_CHECK(httpd_stop(server)); server=NULL; }
        ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    }
    return err==ESP_OK;
}
static void wifi_event(void *unused,esp_event_base_t base,int32_t id,void *data) {
    if (base==IP_EVENT && id==IP_EVENT_AP_STAIPASSIGNED) {
        const ip_event_ap_staipassigned_t *lease=data;
        ESP_LOGI(TAG,"Phone DHCP lease " IPSTR, IP2STR(&lease->ip));
        return;
    }
    if (base==WIFI_EVENT && id==WIFI_EVENT_AP_START) {
        esp_netif_ip_info_t ip;
        if (esp_netif_get_ip_info(ap_netif,&ip)==ESP_OK)
            ESP_LOGI(TAG,"SoftAP started at " IPSTR, IP2STR(&ip.ip));
        return;
    }
    lock();
    if (base==IP_EVENT && id==IP_EVENT_STA_GOT_IP) {
        state.online=true;
        snprintf(state.wifi,sizeof(state.wifi),"已连接 %s",credentials.ssid);
        state.revision++;
    } else if (base==WIFI_EVENT && id==WIFI_EVENT_STA_DISCONNECTED) {
        state.online=false;
        const wifi_event_sta_disconnected_t *evt=data;
        if (credentials.ssid[0]) {
            const char *why=evt->reason==WIFI_REASON_NO_AP_FOUND ? "找不到热点" :
                (evt->reason==WIFI_REASON_AUTH_FAIL || evt->reason==WIFI_REASON_HANDSHAKE_TIMEOUT ||
                 evt->reason==WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT) ? "密码或认证失败" : "热点已断开";
            snprintf(state.wifi,sizeof(state.wifi),"%s，正在重连 %s",why,credentials.ssid);
            next_connect=esp_timer_get_time()+4000000;
        }
        state.revision++;
    }
    unlock();
    if (base==IP_EVENT && id==IP_EVENT_STA_GOT_IP) esp_netif_sntp_start();
}
static void wifi_worker(void *unused) {
    bool check_portal=false;
    while (true) {
        lock();
        bool enable=want_portal, toggle=enable!=state.provisioning, configure=apply_wifi;
        apply_wifi=false;
        bool configured=credentials.ssid[0]!=0;
        bool connecting=configured && !state.online && esp_timer_get_time()>=next_connect;
        wifi_config_t config={0};
        if (configure) {
            size_t n=strlen(credentials.ssid);
            memcpy(config.sta.ssid,credentials.ssid,n);
            strlcpy((char *)config.sta.password,credentials.password,sizeof(config.sta.password));
            config.sta.threshold.authmode=credentials.password[0] ? WIFI_AUTH_WPA2_PSK : WIFI_AUTH_OPEN;
            state.online=false;
            snprintf(state.wifi,sizeof(state.wifi),"正在连接 %s",credentials.ssid);
            state.revision++;
        }
        if (configure || connecting) next_connect=esp_timer_get_time()+20000000;
        unlock();
        if (toggle) {
            bool ok=set_portal(enable);
            lock();
            state.provisioning=ok && enable;
            if (!ok) { want_portal=false; set_status("启动配网失败，请重试"); }
            state.revision++;
            unlock();
            check_portal=ok && enable;
        }
        if (check_portal && esp_netif_is_netif_up(ap_netif)) {
            check_portal=false;
            if (self_check_portal()) ESP_LOGI(TAG,"AP HTTP self-check: 200 + HTML marker");
            else ESP_LOGW(TAG,"AP HTTP self-check: no verified local response");
        }
        if (configure || connecting) {
            esp_err_t err=ESP_OK;
            if (configure) {
                esp_err_t disconnect=esp_wifi_disconnect();
                if (disconnect!=ESP_OK && disconnect!=ESP_ERR_WIFI_NOT_CONNECT)
                    err=disconnect;
                if (err==ESP_OK) err=esp_wifi_set_config(WIFI_IF_STA,&config);
            }
            if (err==ESP_OK) err=esp_wifi_connect();
            if (err!=ESP_OK) {
                lock();
                snprintf(state.wifi,sizeof(state.wifi),"连接失败 (%s)，正在重试",esp_err_to_name(err));
                if (configure) apply_wifi=err!=ESP_ERR_WIFI_CONN;
                next_connect=esp_timer_get_time()+4000000;
                state.revision++;
                unlock();
            }
        }
        vTaskDelay(pdMS_TO_TICKS(350));
    }
}
void net_init(void) {
    guard=xSemaphoreCreateMutex();
    ESP_ERROR_CHECK(guard ? ESP_OK : ESP_ERR_NO_MEM);
    recent=heap_caps_calloc(RECENT_TURNS,sizeof(*recent),MALLOC_CAP_SPIRAM|MALLOC_CAP_8BIT);
    ESP_ERROR_CHECK(recent ? ESP_OK : ESP_ERR_NO_MEM);
    ESP_ERROR_CHECK(nvs_open("circuit_net",NVS_READWRITE,&nvs));
    read_blob("settings",&credentials,sizeof(credentials));
    if (strnlen(credentials.ssid,sizeof(credentials.ssid))==sizeof(credentials.ssid) ||
        strnlen(credentials.password,sizeof(credentials.password))==sizeof(credentials.password) ||
        strnlen(credentials.key,sizeof(credentials.key))==sizeof(credentials.key)) ESP_ERROR_CHECK(ESP_ERR_INVALID_STATE);
    size_t length=0;
    esp_err_t stored=nvs_get_blob(nvs,"last_turn",NULL,&length);
    if (stored!=ESP_ERR_NVS_NOT_FOUND) {
        ESP_ERROR_CHECK(stored);
        ESP_ERROR_CHECK(length==sizeof(cloud_turn_t) || length==sizeof(saved_reply_t) ||
                        length==sizeof(cloud_turn_t)+LAB_LEGACY_CIRCUIT_BYTES
                        ? ESP_OK : ESP_ERR_INVALID_SIZE);
        saved_reply_t *reply=heap_caps_calloc(1,sizeof(*reply),MALLOC_CAP_SPIRAM|MALLOC_CAP_8BIT);
        ESP_ERROR_CHECK(reply ? ESP_OK : ESP_ERR_NO_MEM);
        read_blob("last_turn",reply,length);
        memcpy(state.answer,reply->turn.answer,sizeof(state.answer)-1);
        memcpy(state.question,reply->turn.question,sizeof(state.question)-1);
        if (state.answer[0]) {
            strcpy(recent[0].question,state.question);strcpy(recent[0].answer,state.answer);
            recent_count=1;
        }
        state.has_proposal=length>sizeof(cloud_turn_t) && lab_validate_proposal(&reply->proposal,state.status);
        if (state.has_proposal) state.proposal=reply->proposal;
        free(reply);
    }
    strcpy(state.ap_ip,PORTAL_IP);
    state.has_chat_key=state.has_speech_key=credentials.key[0]!=0;
    apply_wifi=credentials.ssid[0]!=0;
    want_portal=!apply_wifi;
    strcpy(state.wifi,apply_wifi ? "准备连接热点" : "未配置热点");
    if (!state.status[0]) strcpy(state.status,state.answer[0] ? "上次的回答" : "准备就绪");
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    ESP_ERROR_CHECK(esp_netif_create_default_wifi_sta() ? ESP_OK : ESP_ERR_NO_MEM);
    ap_netif=esp_netif_create_default_wifi_ap();
    ESP_ERROR_CHECK(ap_netif ? ESP_OK : ESP_ERR_NO_MEM);
    esp_err_t e=esp_netif_dhcps_stop(ap_netif);
    if (e!=ESP_ERR_ESP_NETIF_DHCP_ALREADY_STOPPED) ESP_ERROR_CHECK(e);
    esp_netif_ip_info_t ip={0};
    ip.ip.addr=ip.gw.addr=inet_addr(PORTAL_IP);
    ip.netmask.addr=inet_addr("255.255.255.0");
    ESP_ERROR_CHECK(esp_netif_set_ip_info(ap_netif,&ip));
    ESP_ERROR_CHECK(esp_netif_dhcps_option(ap_netif,ESP_NETIF_OP_SET,ESP_NETIF_CAPTIVEPORTAL_URI,
        portal_uri,strlen(portal_uri)));
    ESP_ERROR_CHECK(esp_netif_dhcps_start(ap_netif));
    wifi_init_config_t init=WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&init));
    ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT,WIFI_EVENT_STA_DISCONNECTED,wifi_event,NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT,IP_EVENT_STA_GOT_IP,wifi_event,NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT,IP_EVENT_AP_STAIPASSIGNED,wifi_event,NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT,WIFI_EVENT_AP_START,wifi_event,NULL));
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_start());
    uint8_t mac[6]; ESP_ERROR_CHECK(esp_read_mac(mac,ESP_MAC_WIFI_SOFTAP));
    snprintf(state.ap_ssid,sizeof(state.ap_ssid),"CircuitLab-%02X%02X",mac[4],mac[5]);
    size_t pass_len=sizeof(state.ap_password);
    e=nvs_get_str(nvs,"portal_pass",state.ap_password,&pass_len);
    if (e==ESP_ERR_NVS_NOT_FOUND) {
        uint32_t secret[2]; esp_fill_random(secret,sizeof(secret));
        snprintf(state.ap_password,sizeof(state.ap_password),"%08lx%04lx",(unsigned long)secret[0],(unsigned long)(secret[1]&0xffff));
        ESP_ERROR_CHECK(nvs_set_str(nvs,"portal_pass",state.ap_password));
        ESP_ERROR_CHECK(nvs_commit(nvs));
    } else {
        ESP_ERROR_CHECK(e);
        ESP_ERROR_CHECK(pass_len==13 && strspn(state.ap_password,"0123456789abcdef")==12 ? ESP_OK : ESP_ERR_INVALID_STATE);
    }
    esp_sntp_config_t clock_config=ESP_NETIF_SNTP_DEFAULT_CONFIG("ntp.aliyun.com");
    clock_config.start=false;
    ESP_ERROR_CHECK(esp_netif_sntp_init(&clock_config));
    ESP_ERROR_CHECK(xTaskCreate(wifi_worker,"circuit_wifi",5120,NULL,4,NULL)==pdPASS ? ESP_OK : ESP_ERR_NO_MEM);
}
