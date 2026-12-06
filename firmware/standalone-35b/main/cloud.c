#include "cloud.h"
#include "cloud_circuit.h"
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#include "esp_crt_bundle.h"
#include "esp_http_client.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "mbedtls/base64.h"
#include "cJSON.h"

#define RESPONSE_LIMIT 16384
typedef struct { char *data; size_t used; bool overflow; } response_t;
static esp_err_t receive(esp_http_client_event_t *event) {
    if (event->event_id != HTTP_EVENT_ON_DATA) return ESP_OK;
    response_t *r = event->user_data;
    if ((size_t)event->data_len > RESPONSE_LIMIT - r->used) {
        r->overflow = true;
        return ESP_FAIL;
    }
    memcpy(r->data + r->used, event->data, event->data_len);
    r->used += event->data_len;
    return ESP_OK;
}
static cJSON *post(const char *url, const char *key, const char *type,
                   const void *data, size_t len, char error[192]) {
    response_t r = {.data = heap_caps_malloc(RESPONSE_LIMIT + 1, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)};
    if (!r.data) { strcpy(error, "接收回答的内存不足"); return NULL; }
    esp_http_client_config_t config = {
        .url=url, .method=HTTP_METHOD_POST, .event_handler=receive, .user_data=&r,
        .crt_bundle_attach=esp_crt_bundle_attach, .timeout_ms=45000, .disable_auto_redirect=true,
        .buffer_size=2048, .max_authorization_retries=-1
    };
    esp_http_client_handle_t client = esp_http_client_init(&config);
    cJSON *body = NULL;
    if (!client) { strcpy(error,"无法初始化安全连接"); goto done; }
    char auth[184];
    snprintf(auth,sizeof(auth),"Bearer %s",key);
    esp_err_t result = esp_http_client_set_header(client,"Content-Type",type);
    if (result == ESP_OK) result = esp_http_client_set_header(client,"Authorization",auth);
    if (result == ESP_OK) result = esp_http_client_set_post_field(client,data,(int)len);
    if (result == ESP_OK) result = esp_http_client_perform(client);
    const int status = esp_http_client_get_status_code(client);
    ESP_LOGI("circuit_cloud","HTTP status=%d transport=%s",status,esp_err_to_name(result));
    // IDF can fail its internal authentication handling after receiving HTTP 401.
    if (status == 401) strcpy(error,"DeepSeek 认证失败 (401)，请到「联网」更新 API Key");
    else if (status == 403) strcpy(error,"DeepSeek 拒绝访问 (403)，请检查账号的接口权限");
    else if (status == 402) strcpy(error,"DeepSeek 余额不足");
    else if (status == 429) strcpy(error,"请求过于频繁，请稍后重试");
    else if (status > 0 && status != 200) snprintf(error,192,"DeepSeek 返回 HTTP %d，请检查服务和输入后重试",status);
    else if (r.overflow) strcpy(error,"回复过长，请缩短问题后重试");
    else if (result != ESP_OK) snprintf(error,192,"网络或 TLS 传输失败 (%s)，请检查互联网与时钟",esp_err_to_name(result));
    else if (status != 200) strcpy(error,"未收到 DeepSeek 的 HTTP 响应");
    else {
        r.data[r.used] = '\0';
        body = cJSON_ParseWithLength(r.data,r.used+1);
        if (!body) strcpy(error,"服务返回了无效的 JSON");
    }
    esp_http_client_cleanup(client);
done:
    free(r.data);
    return body;
}
static bool message(cJSON *messages,const char *role,const char *content) {
    cJSON *item = cJSON_CreateObject();
    if (!item) return false;
    cJSON_AddItemToArray(messages,item);
    return cJSON_AddStringToObject(item,"role",role) && cJSON_AddStringToObject(item,"content",content);
}
static bool take_text(cJSON *node,char *out,size_t capacity,char error[192]) {
    if (!cJSON_IsString(node) || !node->valuestring[0]) {
        strcpy(error,"未收到文字，请重试"); return false;
    }
    if (strlen(node->valuestring) >= capacity) {
        strcpy(error,"返回文字过长，请分段提问或录音"); return false;
    }
    strcpy(out,node->valuestring);
    return true;
}

static const char tutor_prompt[] =
    "你是循图问电的物理老师。根据本轮学生原话、当前画布和按时间排序的历史问答，用简体中文答复，约180字以内。"
    "只输出一个 JSON 对象，含 text 和 circuit 两个字段。普通提问、解释、排错、检查、讨论、假设、"
    "询问步骤或索要文字说明都保留画布，回复如 {\"text\":\"断开开关时回路中没有电流。\",\"circuit\":null}。"
    "只有本轮明确希望你实际搭建、画出、演示某种电路或把当前图改成某种接法时才给出 circuit。"
    "用自然语言理解意图，无需特定口令。若元件或接法有决定性歧义，就提一个具体问题并返回 null。"
    "标准限流式伏安法测电阻（没有特殊元件、故障、数值或初态要求）用原平台模板："
    "{\"text\":\"V1 跨接待测电阻，闭合开关后可调节 Rp1 并记录 U、I。\",\"circuit\":"
    "{\"action\":\"open_experiment\",\"circuit\":\"voltmeter_ammeter_resistance\",\"connection\":\"external\"}}。"
    "明确电流表内接选 internal，V 跨 A 和 R；外接或未指定选 external，V 仅跨 R。"
    "普通两灯串联教材实验用同一 action，circuit=two_lamps_series、switchPosition=main；"
    "两灯并联用 two_lamps_parallel，switchPosition=main(总开关)、branches(各支路)、main_and_branches(总和支路)。"
    "并联测流用 parallel_current_measurement，meterPosition=branch1(L1)、branch2(L2)或main(干路)。"
    "上述模板初始开关都断开。每次只生成一图；多图对照需分别打开。"
    "家庭并联实验直接用原平台命令 {\"action\":\"open_appliance_circuit\",\"appliances\":[\"microwave\",\"fridge\",\"tv\"]}。"
    "依题目顺序选微波炉 microwave、冰箱 fridge、电视 tv、风扇 fan、洗衣机 washer，共1至5种。"
    "总开关初始断开，编号为支路数加一；各分开关初始闭合。仅模拟交流有效值、两线制供电。"
    "题给数值、分压、特定初态、直接指定的不同端子、故障或改造学生现有电路，用 components+nets 忠实建图。"
    "需要不支持的元件时说明限制并返回 null。禁止自动修复教学用的短路、断线、局部旁路、表反接。"
    "自定义电路使用原平台 compose_circuit 端子模式："
    "{\"text\":\"闭合 S1 后 L1 发光。\",\"circuit\":{\"title\":\"开关控灯\","
    "\"components\":[{\"id\":\"E1\",\"kind\":\"cell\"},{\"id\":\"S1\",\"kind\":\"switch\",\"closed\":true},{\"id\":\"L1\",\"kind\":\"lamp\"}],"
    "\"nets\":[[\"E1.a\",\"S1.a\"],[\"S1.b\",\"L1.a\"],[\"L1.b\",\"E1.b\"]],"
    "\"cases\":[{\"label\":\"闭合时灯亮\",\"checks\":[{\"id\":\"L1\",\"quantity\":\"live\",\"expected\":true}]},"
    "{\"label\":\"断开时灯灭\",\"states\":[{\"id\":\"S1\",\"closed\":false}],"
    "\"checks\":[{\"id\":\"L1\",\"quantity\":\"live\",\"expected\":false}]}]}}。"
    "circuit 是一个完整的替换方案；保留修改基础中未要求改变的元件、编号、开关状态和接线。"
    "上轮候选方案与当前画布独立：学生明确要求修改上个方案时以候选为基础，否则以当前画布为基础。"
    "最多12件，电源限1件。E/cell、L/lamp、S/switch、R/resistor、A/ammeter、V/voltmeter、Rp/rheostat，加1至12编号。"
    "交流源AC/ac及家电MW/microwave、FR/fridge、TV/tv、FAN/fan、WM/washer采用同一编号规则。"
    "AC 的 params.voltage 为有效值（标准220 V，固定50 Hz），家电用 params.ratedPower（W，额定220 V）。"
    "沿用题给带数字的编号；若题中总开关叫 S、分支开关为 S1 和 S2，保留支路编号，用 S3 表示总开关，并在文字中说明。"
    "开关 closed 缺省断开；滑片 setting 为从 a 端起的 0..100%，缺省50。参数用 params.voltage、resistance、"
    "maxResistance 或表的 internalResistance。电池和电表 a 正 b 负。变阻器 a、b 是固定端，wiper 是滑片(c/d等电位)。"
    "nets 每项列出一个直接导线节点的全部端子，每个端子只归一组。悬空端省略。保留学生的已知连接与元件编号。"
    "cases 必须来自题目意图的独立预期，不根据你画的图倒推。每行可用 states 设置 closed/setting，在副本上核对。"
    "节点检查用 {\"pins\":[\"V1.a\",\"R1.a\"],\"connected\":true}，不会跨越元件。"
    "读数检查用 id、quantity(如 signedVoltage/signedCurrent/current/voltage/live)、expected；"
    "meterResistance 另加 ammeter 表示同一闭合状态的 V/I。缺少数值时用端子和通断验例。"
    "并联两支路的两端分别接同一对节点，串联连接相邻器件两端；检查接线和开关初态是否满足学生意图。"
    "text 解释方案预期现象，学生将自行决定是否应用；不要声称已经修改画布。";

// cJSON parses nested objects recursively and stores strings as NUL-terminated C strings.
static bool within_reply_limits(const char *json) {
    int depth=0;
    bool quoted=false;
    for (const char *p=json; *p; ++p) {
        if (quoted && *p=='\\') {
            if (!p[1] || !strncmp(p+1,"u0000",5)) return false;
            ++p;
        } else if (*p=='"') quoted=!quoted;
        else if (!quoted && (*p=='{' || *p=='[')) {
            if (++depth>8) return false;
        } else if (!quoted && (*p=='}' || *p==']')) --depth;
    }
    return true;
}

static bool needs_custom_wiring(const char *question) {
    // These requirements cannot be represented by the standard, initially-open, current-limiting experiment.
    static const char *const terms[]={"分压","故障","短路","断路","短接","断线","反接","接错","内阻",
        "量程","闭合","原图","如图","这张图","当前电路","上个方案","滑片在","比较内","两种接法","同时画"};
    for(size_t i=0;i<sizeof(terms)/sizeof(*terms);i++)if(strstr(question,terms[i]))return true;
    const unsigned char *start=(const unsigned char *)question;
    for(const unsigned char *p=start;*p;p++) {
        bool digit=(*p>='0' && *p<='9') || (p[0]==0xef && p[1]==0xbc && p[2]>=0x90 && p[2]<=0x99);
        if(digit && !(p>start && ((p[-1]>='A' && p[-1]<='Z') || (p[-1]>='a' && p[-1]<='z'))))return true;
    }
    return false;
}

static bool missing_measurement_meters(const char *question,const cJSON *graph) {
    if(!strstr(question,"伏安法") || !strstr(question,"电阻"))return false;
    static const char *const exceptions[]={"故障","拆","去掉","移除","没有","缺","只用","不用","不使用","不接","少了","替代","代替"};
    for(size_t i=0;i<sizeof(exceptions)/sizeof(*exceptions);i++)if(strstr(question,exceptions[i]))return false;
    const cJSON *components=cJSON_GetObjectItemCaseSensitive(graph,"components"),*p;
    if(!cJSON_IsArray(components))return false;
    bool a=false,v=false;
    cJSON_ArrayForEach(p,components) {
        const cJSON *kind=cJSON_GetObjectItemCaseSensitive(p,"kind");
        if(!cJSON_IsString(kind))continue;
        a|=!strcmp(kind->valuestring,"ammeter");v|=!strcmp(kind->valuestring,"voltmeter");
    }
    return !a || !v;
}

static bool read_chat(cJSON *reply,const char *question,char *answer,size_t capacity,char circuit_json[CLOUD_CIRCUIT_CAP],
                      cJSON *messages,bool first,cJSON **initial_cases,bool *retry,char error[192]) {
    cJSON *choice=cJSON_GetArrayItem(cJSON_GetObjectItemCaseSensitive(reply,"choices"),0);
    cJSON *finish=cJSON_GetObjectItemCaseSensitive(choice,"finish_reason");
    if (!cJSON_IsString(finish) || strcmp(finish->valuestring,"stop")) {
        strcpy(error,cJSON_IsString(finish) && !strcmp(finish->valuestring,"length")
                     ? "回复被截断，请简化电路或分步提问" : "模型未完成回答，请重试");
        return false;
    }
    cJSON *msg=cJSON_GetObjectItemCaseSensitive(choice,"message");
    cJSON *content=cJSON_GetObjectItemCaseSensitive(msg,"content");
    if (!cJSON_IsString(content) || !content->valuestring[strspn(content->valuestring," \t\r\n")]) {
        strcpy(error,"模型返回了空回答，请重试");
        return false;
    }
    const char *json=content->valuestring;
    cJSON *envelope=within_reply_limits(json)
        ? cJSON_ParseWithLengthOpts(json,strlen(json)+1,NULL,true) : NULL;
    cJSON *text=cJSON_GetObjectItemCaseSensitive(envelope,"text");
    cJSON *graph=cJSON_GetObjectItemCaseSensitive(envelope,"circuit");
    const cJSON *action=cJSON_GetObjectItemCaseSensitive(graph,"action");
    bool incompatible=false;
    if(cJSON_IsString(action) && (!strcmp(action->valuestring,"open_experiment") ||
                                   !strcmp(action->valuestring,"open_appliance_circuit"))) {
        incompatible=needs_custom_wiring(question);
        if(strstr(question,"伏安法") && strstr(question,"电阻")) {
            const cJSON *name=cJSON_GetObjectItemCaseSensitive(graph,"circuit");
            const cJSON *mode=cJSON_GetObjectItemCaseSensitive(graph,"connection");
            if(!cJSON_IsString(name) || strcmp(name->valuestring,"voltmeter_ammeter_resistance"))incompatible=true;
            bool internal=strstr(question,"内接")!=NULL,external=strstr(question,"外接")!=NULL;
            if(internal!=external && !strstr(question,"不") && !strstr(question,"非") &&
               (!cJSON_IsString(mode) || strcmp(mode->valuestring,internal?"internal":"external")))incompatible=true;
        }
    }
    bool missing_meters=missing_measurement_meters(question,graph);
    bool ok=false;
    if (!cJSON_IsObject(envelope) || cJSON_GetArraySize(envelope)!=2 ||
        !cJSON_IsString(text) || !text->valuestring[strspn(text->valuestring," \t\r\n")] ||
        !(cJSON_IsNull(graph) || cJSON_IsObject(graph))) {
        strcpy(error,"模型回复格式不完整，请重试");
    } else if (!first && cJSON_IsNull(graph)) {
        strcpy(error,"未收到修正后的电路，请补充实验要求");
    } else if (cJSON_IsObject(graph) && (incompatible || missing_meters || !cloud_decode_circuit(graph,*initial_cases,circuit_json,error))) {
        if(incompatible)strcpy(error,"所选模板或接法与题目不符，请重新核对实验；特殊条件应按原题用 components、nets、cases 建图");
        else if(missing_meters)strcpy(error,"题目要求伏安法测电阻，方案缺少电流表或电压表");
        if(first) {
            const cJSON *cases=(incompatible || missing_meters)?NULL:cJSON_GetObjectItemCaseSensitive(graph,"cases");
            if(cJSON_IsArray(cases) && cJSON_GetArraySize(cases))
                *initial_cases=cJSON_Duplicate(cases,true);
            char feedback[480];
            snprintf(feedback,sizeof(feedback),"板上验图失败：%s。根据学生的原要求修正方案并重新提交 JSON，保留原验例与有意设置的故障。",error);
            if((!cJSON_IsArray(cases) || !cJSON_GetArraySize(cases) || *initial_cases) &&
               message(messages,"assistant",json) && message(messages,"user",feedback)) *retry=true;
        }
    } else ok=take_text(text,answer,capacity,error);
    if (!ok) circuit_json[0]=0;
    cJSON_Delete(envelope);
    return ok;
}

/* Camera preview decodes the image. At the API boundary just check JPEG segments
   through the first scan, including dimensions, segment bounds and the final EOI. */
static bool jpeg_has_scan(const uint8_t *jpeg,size_t len) {
    if (!jpeg || len<4 || len>CLOUD_PHOTO_MAX || jpeg[0]!=0xff || jpeg[1]!=0xd8 ||
        jpeg[len-2]!=0xff || jpeg[len-1]!=0xd9) return false;
    size_t pos=2;
    bool frame=false;
    while (pos<len-2 && jpeg[pos]==0xff) {
        while (pos<len-2 && jpeg[pos]==0xff) ++pos;
        if (len-pos<5) return false;
        unsigned mark=jpeg[pos++];
        size_t n=((size_t)jpeg[pos]<<8)|jpeg[pos+1];
        if (mark==0 || mark==0xd8 || mark==0xd9 || n<2 || n>len-2-pos) return false;
        if (mark>=0xc0 && mark<=0xcf && mark!=0xc4 && mark!=0xc8 && mark!=0xcc) {
            if (n<11 || n!=8u+3u*jpeg[pos+7] || !(jpeg[pos+3]|jpeg[pos+4]) ||
                !(jpeg[pos+5]|jpeg[pos+6])) return false;
            frame=true;
        } else if (mark==0xda) {
            return frame && n>=8 && n==6u+2u*jpeg[pos+2] && pos+n<len-2;
        }
        pos+=n;
    }
    return false;
}

static bool photo_message(cJSON *messages,const char *prompt,const char *uri) {
    cJSON *msg=cJSON_CreateObject();
    if (!msg) return false;
    cJSON_AddItemToArray(messages,msg);
    cJSON *blocks=cJSON_AddArrayToObject(msg,"content");
    if (!blocks || !cJSON_AddStringToObject(msg,"role","user")) return false;
    cJSON *words=cJSON_CreateObject();
    if (!words) return false;
    cJSON_AddItemToArray(blocks,words);
    if (!cJSON_AddStringToObject(words,"type","text") || !cJSON_AddStringToObject(words,"text",prompt)) return false;
    cJSON *image=cJSON_CreateObject();
    if (!image) return false;
    cJSON_AddItemToArray(blocks,image);
    cJSON *url=cJSON_AddObjectToObject(image,"image_url");
    return url && cJSON_AddStringToObject(image,"type","image_url") &&
           cJSON_AddItemToObject(url,"url",cJSON_CreateStringReference(uri));
}

bool cloud_chat_history(const char *key,const cloud_turn_t *previous,size_t previous_count,
                        const char *question,const char *circuit,const uint8_t *jpeg,size_t length,
                        char *answer,size_t capacity,char circuit_json[CLOUD_CIRCUIT_CAP],char error[192]) {
    cJSON *request = cJSON_CreateObject(), *reply = NULL;
    cJSON *initial_cases=NULL;
    char *uri=NULL;
    bool ok = false;
    answer[0]=circuit_json[0]=0;
    strcpy(error,"生成请求的内存不足");
    if (!request || !cJSON_AddStringToObject(request,"model","deepseek-flash") ||
        !cJSON_AddStringToObject(request,"reasoning_effort","none") ||
        !cJSON_AddNumberToObject(request,"max_tokens",2400)) goto done;
    cJSON *format=cJSON_AddObjectToObject(request,"response_format");
    if (!format || !cJSON_AddStringToObject(format,"type","json_object")) goto done;
    cJSON *messages = cJSON_AddArrayToObject(request,"messages");
    if (!messages || !message(messages,"system",tutor_prompt)) goto done;
    for (size_t i=0;i<previous_count;i++) {
        if (!message(messages,"user",previous[i].question) ||
            !message(messages,"assistant",previous[i].answer)) goto done;
    }
    if (jpeg || length) {
        static const char prefix[]="data:image/jpeg;base64,";
        if (!jpeg_has_scan(jpeg,length)) { strcpy(error,"照片不是有效的 JPEG 或超过 256 KB");goto done; }
        size_t b64=4*((length+2)/3)+1,written=0;
        uri=heap_caps_malloc(sizeof(prefix)-1+b64,MALLOC_CAP_SPIRAM|MALLOC_CAP_8BIT);
        if (!uri) goto done;
        memcpy(uri,prefix,sizeof(prefix)-1);
        if (mbedtls_base64_encode((unsigned char *)uri+sizeof(prefix)-1,b64,&written,jpeg,length)!=0) goto done;
    }
    char *prompt = NULL;
    if (asprintf(&prompt,"当前电路：%s\n问题：%s",circuit,question) < 0) goto done;
    const bool added = uri ? photo_message(messages,prompt,uri) : message(messages,"user",prompt);
    free(prompt);
    if (!added) goto done;
    for(int round=0;round<2;round++) {
        char *payload=cJSON_PrintUnformatted(request);
        if(!payload) {strcpy(error,"生成请求的内存不足");break;}
        reply=post("https://api.deepseek.com/chat/completions",key,"application/json",
                   payload,strlen(payload),error);
        cJSON_free(payload);
        if(!reply)break;
        bool retry=false;
        ok=read_chat(reply,question,answer,capacity,circuit_json,messages,round==0,&initial_cases,&retry,error);
        cJSON_Delete(reply);reply=NULL;
        if(!retry) break;
    }
done:
    cJSON_Delete(initial_cases); cJSON_Delete(request);free(uri);
    return ok;
}
bool cloud_chat_image(const char *key,const cloud_turn_t *previous,const char *question,
                      const char *circuit,const uint8_t *jpeg,size_t length,char *answer,size_t capacity,
                      char graph[CLOUD_CIRCUIT_CAP],char error[192]) {
    const size_t count=previous && previous->answer[0] ? 1 : 0;
    return cloud_chat_history(key,previous,count,question,circuit,jpeg,length,answer,capacity,graph,error);
}
bool cloud_chat(const char *key,const cloud_turn_t *previous,const char *question,const char *circuit,
                char *answer,size_t capacity,char graph[CLOUD_CIRCUIT_CAP],char error[192]) {
    return cloud_chat_image(key,previous,question,circuit,NULL,0,answer,capacity,graph,error);
}
static void little_endian(uint8_t *out,uint32_t value,int bytes) {
    for (int i=0;i<bytes;i++) out[i]=(uint8_t)(value>>(8*i));
}
bool cloud_transcribe(const char *key,const int16_t *pcm,size_t samples,
                      char *text,size_t capacity,char error[192]) {
    static const char lead[]="--CircuitLabAsrBoundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"recording.wav\"\r\nContent-Type: audio/wav\r\n\r\n";
    static const char tail[]="\r\n--CircuitLabAsrBoundary--\r\n";
    size_t bytes = samples * sizeof(*pcm), len=sizeof(lead)-1+44+bytes+sizeof(tail)-1;
    uint8_t *body=heap_caps_malloc(len,MALLOC_CAP_SPIRAM|MALLOC_CAP_8BIT);
    if (!body) { strcpy(error,"语音上传内存不足"); return false; }
    memcpy(body,lead,sizeof(lead)-1);
    uint8_t *wav=body+sizeof(lead)-1;
    memcpy(wav,"RIFF",4); little_endian(wav+4,36+bytes,4);
    memcpy(wav+8,"WAVEfmt ",8); little_endian(wav+16,16,4); little_endian(wav+20,1,2);
    little_endian(wav+22,1,2); little_endian(wav+24,16000,4); little_endian(wav+28,32000,4);
    little_endian(wav+32,2,2); little_endian(wav+34,16,2);
    memcpy(wav+36,"data",4); little_endian(wav+40,bytes,4);
    memcpy(wav+44,pcm,bytes); memcpy(wav+44+bytes,tail,sizeof(tail)-1);
    cJSON *reply=post("https://api.deepseek.com/v1/tools/asr",key,
        "multipart/form-data; boundary=CircuitLabAsrBoundary",body,len,error);
    free(body);
    if (!reply) return false;
    const bool ok=take_text(cJSON_GetObjectItemCaseSensitive(reply,"text"),text,capacity,error);
    cJSON_Delete(reply);
    return ok;
}
