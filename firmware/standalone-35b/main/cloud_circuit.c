#include "cloud_circuit.h"
#include "lab_proposal.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
typedef struct {const char *title,*circuit,*key,*choice,*graph;} lesson_t;
#include "web_lessons.inc"

unsigned cloud_lesson_count(void) {return sizeof(lessons)/sizeof(lessons[0]);}
const char *cloud_lesson_title(unsigned id) {return id<cloud_lesson_count()?lessons[id].title:NULL;}
bool cloud_lesson_graph(unsigned id,char graph[CLOUD_CIRCUIT_CAP]) {
    if(id>=cloud_lesson_count())return false;
    strcpy(graph,lessons[id].graph);return true;
}

static const char *const part_names[]={"","cell","lamp","switch","resistor","ammeter","voltmeter","rheostat",
                                      "ac","microwave","fridge","tv","fan","washer"};
static const char *const home_labels[]={"微波炉","冰箱","电视","电风扇","洗衣机"};

bool cloud_appliance_graph(const char *const appliance_ids[],unsigned count,char graph[CLOUD_CIRCUIT_CAP])
{
    int selected[5];
    unsigned total=0;
    for(unsigned i=0;i<count;i++) {
        int kind=MICROWAVE;
        while(kind<=WASHER && strcmp(part_names[kind],appliance_ids[i]))kind++;
        if(kind>WASHER)return false;
        unsigned j=0;
        while(j<total && selected[j]!=kind)j++;
        if(j==total)selected[total++]=kind;
    }
    if(!total)return false;
    const char *p=household_patterns[total-1];
    size_t used=0;
    while(*p) {
        if(*p=='@') {
            int kind=selected[p[1]-'0'];
            const char *prefix=lab_kind_code(kind);
            size_t len=strlen(prefix);
            if(used+len+1>=CLOUD_CIRCUIT_CAP)return false;
            memcpy(graph+used,prefix,len);used+=len;
            graph[used++]='1';p+=2;
        } else {
            if(used+1>=CLOUD_CIRCUIT_CAP)return false;
            graph[used++]=*p++;
        }
    }
    graph[used]='\0';return true;
}
typedef struct {
    const char *id;
    char board_id[8];
    int kind;
} source_part_t;
typedef struct {
    source_part_t parts[LAB_PARTS];
    int count;
    int net[LAB_PARTS][3];
} terminals_t;

static bool fail(char error[192],const char *reason) {snprintf(error,192,"%s",reason);return false;}
static const cJSON *field(const cJSON *v,const char *key) {return cJSON_GetObjectItemCaseSensitive(v,key);}
static const char *string(const cJSON *v) {return cJSON_IsString(v)?v->valuestring:"";}
static bool fields(const cJSON *v,const char *const keys[],size_t n) {
    if(!cJSON_IsObject(v)) return false;
    const cJSON *p;
    cJSON_ArrayForEach(p,v) {
        size_t i=0;
        while(i<n && strcmp(keys[i],p->string)) i++;
        if(i==n || field(v,p->string)!=p) return false;
    }
    return true;
}
#define FIELDS(v,...) fields(v,(const char *const[]){__VA_ARGS__},sizeof((const char *const[]){__VA_ARGS__})/sizeof(char*))

static const char *meter_answer(bool internal) {
    return internal
        ? "电流表内接：V1 跨接 A1 和 R1，A1 测流过 R1 的电流。先把滑动变阻器调到最大接入电阻，再闭合 S1。改变滑片位置，同步读取 U、I，用 R＝U/I 计算。"
        : "电流表外接：V1 跨接待测电阻 R1，A1 串在干路。先把滑动变阻器调到最大接入电阻，再闭合 S1。改变滑片位置，同步读取 U、I，用 R＝U/I 计算。";
}

static bool eat(const char **s,const char *prefix) {
    size_t len=strlen(prefix);
    if(strncmp(*s,prefix,len)) return false;
    *s+=len;return true;
}
static void eat_one(const char **s,const char *const words[],size_t n) {
    for(size_t i=0;i<n;i++) if(eat(s,words[i])) return;
}

/* Accept whole diagram requests only; questions about a named device stay in chat. */
static unsigned home_request(const char *s,const char *ids[5])
{
    while(*s==' ')s++;
    eat(&s,"请");eat(&s,"帮我");
    static const char *const verbs[]={"给我画","画一个","画出","生成","搭建","打开","画"};
    eat_one(&s,verbs,sizeof(verbs)/sizeof(*verbs));
    eat(&s,"一个");eat(&s,"包含");eat(&s,"包括");
    bool heading=eat(&s,"家庭用电") || eat(&s,"家庭电路");
    if(heading){eat(&s,"图");eat(&s,"：");eat(&s,":");}
    unsigned count=0;
    for(;;) {
        while(*s==' ')s++;
        int i=0;
        while(i<5 && !eat(&s,home_labels[i]))i++;
        if(i==5 && eat(&s,"风扇"))i=3;
        if(i==5)return 0;
        if(i==2)eat(&s,"机");
        unsigned j=0;
        while(j<count && ids[j]!=part_names[MICROWAVE+i])j++;
        if(j==count)ids[count++]=part_names[MICROWAVE+i];
        while(*s==' ')s++;
        if(!(eat(&s,"、") || eat(&s,"，") || eat(&s,",") || eat(&s,"和") || eat(&s,"与")))break;
    }
    eat(&s,"的");
    bool suffix=eat(&s,"家庭并联电路") || eat(&s,"家庭用电电路") || eat(&s,"家庭电路") || eat(&s,"并联电路");
    if(!heading && !suffix)return 0;
    eat(&s,"图");eat(&s,"。");
    while(*s==' ')s++;
    return *s?0:count;
}

static int meter_id(const char *s) {
    if(!eat(&s,"伏安法") || !(eat(&s,"测量") || eat(&s,"测")))return -1;
    if(!strncmp(s,"定电阻",strlen("定电阻")))eat(&s,"定");
    eat(&s,"定值");
    if(!eat(&s,"电阻"))return -1;
    static const char *const nouns[]={"的实验电路图","的实验电路","的电路图","的电路","实验电路图","实验电路","电路图","实验","电路"};
    eat_one(&s,nouns,sizeof(nouns)/sizeof(*nouns));
    while(*s==' ' || *s==',') s++;
    eat(&s,"，");
    bool parenthesis=eat(&s,"（") || eat(&s,"(");
    bool internal=false;
    if(*s && (parenthesis || !strncmp(s,"电流表",9) || !strncmp(s,"内接",6) || !strncmp(s,"外接",6))) {
        eat(&s,"电流表");
        internal=eat(&s,"内接");
        if(!internal && !eat(&s,"外接"))return -1;
        eat(&s,"法");
        if(parenthesis && !(eat(&s,"）") || eat(&s,")")))return -1;
    }
    eat(&s,"。");while(*s==' ')s++;
    return *s?-1:(internal?1:0);
}

static int exact_lesson(const char *s) {
    while(*s==' ')s++;
    eat(&s,"请");eat(&s,"帮我");
    static const char *const actions[]={"给我画","画出","搭建","生成","打开","画","做","搭"};
    eat_one(&s,actions,sizeof(actions)/sizeof(*actions));
    eat(&s,"一个");eat(&s,"用");
    int id=meter_id(s);
    if(id>=0)return id;
    for(unsigned i=0;i<cloud_lesson_count();i++) if(!strcmp(s,lessons[i].title))return (int)i;
    static const struct {const char *text;unsigned id;} phrases[]={
        {"两盏灯串联，一个总开关控制",2},{"两灯串联",2},{"两盏灯串联",2},
        {"两盏灯并联，一个总开关控制",3},{"两灯并联",3},{"两盏灯并联",3},
        {"两盏灯并联，两个支路开关分别控制",4},{"两灯并联，各用一个支路开关",4},
        {"两盏灯并联，一个总开关和两个支路开关",5},
        {"测并联电路L1支路电流",6},{"测并联电路L2支路电流",7},{"测并联电路干路电流",8},
        {"家庭用电",9},{"家庭并联电路",9},{"家庭用电电路",9},{"家庭电路",9},
    };
    for(size_t i=0;i<sizeof(phrases)/sizeof(*phrases);i++) {
        const char *rest=s;
        if(!eat(&rest,phrases[i].text))continue;
        eat(&rest,"的电路图");eat(&rest,"。");
        if(!*rest)return (int)phrases[i].id;
    }
    return -1;
}

bool cloud_local_lesson(const char *question,char *answer,size_t capacity,char graph[CLOUD_CIRCUIT_CAP]) {
    const char *appliances[5];
    unsigned home_count=home_request(question,appliances);
    int id=exact_lesson(question);
    if(id<0 && !home_count)return false;
    if(!answer && !graph)return true;
    static const char *const guides[]={
        "闭合总开关 S1，两盏串联灯中流过同一电流。断开任意一处，两盏灯都会熄灭。",
        "S1 控制整个并联电路，两盏灯分别跨在同一对节点之间。可取下一盏灯，观察另一支路。",
        "S1、S2 分别控制 L1、L2 支路。分别闭合开关，观察各灯是否独立发光。",
        "总开关 S3 控制整个电路，支路开关 S1、S2 分别控制 L1、L2。先合上 S3，再逐个操作支路开关。",
        "A1 串接在 L1 支路，闭合总开关后读取 L1 的支路电流。",
        "A1 串接在 L2 支路，闭合总开关后读取 L2 的支路电流。",
        "A1 串接在干路，闭合总开关后读出干路电流，可与两条支路电流之和比较。",
        "各用电器并联在交流电源两端。各支路开关初始闭合，总开关初始断开。可闭合总开关，再逐个断开支路开关观察。",
    };
    const char *text=home_count?guides[7]:id<2?meter_answer(id==1):guides[id-2];
    if(!answer || !graph || strlen(text)>=capacity)return false;
    strcpy(answer,text);
    return home_count?cloud_appliance_graph(appliances,home_count,graph):cloud_lesson_graph((unsigned)id,graph);
}

static int part_index(const terminals_t *t,const char *id,size_t len) {
    for(int i=0;i<t->count;i++)
        if(strlen(t->parts[i].id)==len && !memcmp(t->parts[i].id,id,len))return i;
    return -1;
}

static int pin(const terminals_t *t,const cJSON *v) {
    const char *s=string(v),*dot=strchr(s,'.');
    if(!dot)return -1;
    int i=part_index(t,s,(size_t)(dot-s));
    if(i<0)return -1;
    const char *side=dot+1;
    if(!strcmp(side,"a") || (t->parts[i].kind==RHEOSTAT && !strcmp(side,"fixedA")))return i*3;
    if(!strcmp(side,"b") || (t->parts[i].kind==RHEOSTAT && !strcmp(side,"fixedB")))return i*3+1;
    if(t->parts[i].kind==RHEOSTAT && (!strcmp(side,"c") || !strcmp(side,"d") || !strcmp(side,"wiper")))return i*3+2;
    return -1;
}
static void pin_name(const terminals_t *t,int index,char out[18]) {
    static const char *const names[]={"left","right","wiper"};
    snprintf(out,18,"%s.%s",t->parts[index/3].board_id,names[index%3]);
}

static bool convert_parts(const cJSON *components,terminals_t *t,cJSON *array,char error[192]) {
    int count=cJSON_GetArraySize(components);
    if(!cJSON_IsArray(components) || count<1 || count>LAB_PARTS)return fail(error,"需 1 至 12 个元件");
    const cJSON *p;
    cJSON_ArrayForEach(p,components) {
        if(!FIELDS(p,"kind","id","closed","setting","params"))return fail(error,"元件字段重复或板端不支持");
        const char *id=string(field(p,"id")),*name=string(field(p,"kind"));
        int k=CELL;
        while(k<LAB_KIND_COUNT && strcmp(part_names[k],name))k++;
        if(k>=LAB_KIND_COUNT)return fail(error,"方案含板端不支持的元件");
        size_t n=strlen(lab_kind_code(k));
        if(strncmp(id,lab_kind_code(k),n) || strlen(id)>=sizeof(t->parts[0].board_id) ||
           part_index(t,id,strlen(id))>=0)return fail(error,"元件编号无效或重复");
        source_part_t *part=&t->parts[t->count++];
        part->id=id;part->kind=k;
        if(id[n]) {
            char *end;
            long nr=strtol(id+n,&end,10);
            if(*end || id[n]<'1' || id[n]>'9' || nr<1 || nr>LAB_PARTS)return fail(error,"元件编号超出 1–12");
            strcpy(part->board_id,id);
        }
    }
    for(int i=0;i<t->count;i++) {
        source_part_t *part=&t->parts[i];
        if(!part->board_id[0]) {
            for(int nr=1;nr<=LAB_PARTS;nr++) {
                snprintf(part->board_id,sizeof(part->board_id),"%s%d",lab_kind_code(part->kind),nr);
                if(part_index(t,part->board_id,strlen(part->board_id))<0)break;
            }
        }
        p=cJSON_GetArrayItem(components,i);
        cJSON *entry=cJSON_CreateObject();
        if(!entry || !cJSON_AddItemToArray(array,entry)) {cJSON_Delete(entry);return fail(error,"生成元件的内存不足");}
        if(!cJSON_AddStringToObject(entry,"id",part->board_id))return fail(error,"生成编号的内存不足");
        const cJSON *closed=field(p,"closed"),*setting=field(p,"setting"),*params=field(p,"params");
        if(closed && (part->kind!=SWITCH || !cJSON_IsBool(closed)))return fail(error,"只有开关可设置 closed");
        if(closed && !cJSON_AddBoolToObject(entry,"closed",cJSON_IsTrue(closed)))return fail(error,"生成开关的内存不足");
        if(setting && (part->kind!=RHEOSTAT || !cJSON_IsNumber(setting) || setting->valueint!=setting->valuedouble ||
                       setting->valueint<0 || setting->valueint>100))return fail(error,"滑片 setting 须为 0–100 整数");
        if(setting && !cJSON_AddNumberToObject(entry,"setting",setting->valueint))return fail(error,"生成滑片的内存不足");
        if(params) {
            const char *key=(part->kind==CELL || part->kind==AC_SOURCE)?"voltage":lab_is_appliance(part->kind)?"ratedPower":part->kind==RHEOSTAT?"maxResistance":
                            (part->kind==AMMETER || part->kind==VOLTMETER)?"internalResistance":"resistance";
            const cJSON *v=field(params,key);
            const char *fixed=part->kind==AC_SOURCE?"frequency":lab_is_appliance(part->kind)?"ratedVoltage":NULL;
            bool valid_keys=fixed?FIELDS(params,key,fixed):FIELDS(params,key);
            const cJSON *nominal=fixed?field(params,fixed):NULL;
            if(nominal && (!cJSON_IsNumber(nominal) || nominal->valuedouble!=(part->kind==AC_SOURCE?50:220)))
                return fail(error,"板端家电额定 220 V，交流源频率固定 50 Hz");
            if(valid_keys && nominal && !v)continue;
            if(part->kind==SWITCH || !valid_keys || !cJSON_IsNumber(v) || v->valuedouble<0 ||
               (v->valuedouble==0 && part->kind!=AMMETER))return fail(error,"不支持该元件参数或数值");
            if(v->valuedouble && !cJSON_AddNumberToObject(entry,"value",v->valuedouble))return fail(error,"生成参数的内存不足");
        }
    }
    return true;
}

static bool convert_nets(const cJSON *nets,terminals_t *t,cJSON *wires,char error[192]) {
    if(!cJSON_IsArray(nets))return fail(error,"缺少 nets 接线节点");
    const cJSON *group,*member;
    int net=0,count=0;
    cJSON_ArrayForEach(group,nets) {
        if(!cJSON_IsArray(group) || cJSON_GetArraySize(group)<2)return fail(error,"同一节点至少需要两个接线柱");
        ++net;int previous=-1;
        cJSON_ArrayForEach(member,group) {
            int pin_id=pin(t,member);
            if(pin_id<0)return fail(error,"遇到未声明的元件端子");
            int *node=&t->net[pin_id/3][pin_id%3];
            if(*node && *node!=net)return fail(error,"同一接线柱不能分到两个节点");
            if(*node)return fail(error,"同一节点的接线柱重复");
            *node=net;
            if(previous>=0) {
                if(++count>LAB_WIRES)return fail(error,"接线超出板端容量");
                char a[18],b[18];pin_name(t,previous,a);pin_name(t,pin_id,b);
                const char *pair[]={a,b};
                cJSON *wire=cJSON_CreateStringArray(pair,2);
                if(!wire || !cJSON_AddItemToArray(wires,wire)) {cJSON_Delete(wire);return fail(error,"生成接线的内存不足");}
            }
            previous=pin_id;
        }
    }
    return true;
}

static int named_part(const terminals_t *t,const cJSON *name) {
    const char *id=string(name);return part_index(t,id,strlen(id));
}

static bool set_states(const cJSON *states,const terminals_t *t,LabCircuit *c,char error[192]) {
    if(!states)return true;
    if(!cJSON_IsArray(states) || cJSON_GetArraySize(states)>LAB_PARTS)return fail(error,"验图 states 格式错误");
    bool seen[LAB_PARTS]={0};
    const cJSON *state;
    cJSON_ArrayForEach(state,states) {
        int i=named_part(t,field(state,"id"));
        if(i<0 || seen[i])return fail(error,"验图的状态元件未知或重复");
        seen[i]=true;
        const cJSON *sw=field(state,"closed"),*slider=field(state,"setting");
        if(t->parts[i].kind==SWITCH && FIELDS(state,"id","closed") && cJSON_IsBool(sw))
            c->parts[i].closed=cJSON_IsTrue(sw);
        else if(t->parts[i].kind==RHEOSTAT && FIELDS(state,"id","setting") && cJSON_IsNumber(slider) &&
                slider->valueint==slider->valuedouble && slider->valueint>=0 && slider->valueint<=100)
            c->slider[i]=slider->valueint;
        else return fail(error,"验图状态须为开关通断或滑片位置");
    }
    return true;
}

static bool check_case(const cJSON *check,const terminals_t *t,const LabResult *r,char error[192]) {
    const cJSON *pins=field(check,"pins"),*expected=field(check,"expected");
    if(pins) {
        const cJSON *connected=field(check,"connected");
        if(!FIELDS(check,"pins","connected") || !cJSON_IsBool(connected) ||
           !cJSON_IsArray(pins) || cJSON_GetArraySize(pins)!=2)return fail(error,"接线检查须给出两端和 connected");
        int a=pin(t,cJSON_GetArrayItem(pins,0)),b=pin(t,cJSON_GetArrayItem(pins,1));
        if(a<0 || b<0)return fail(error,"验图端子未知");
        int na=t->net[a/3][a%3],nb=t->net[b/3][b%3];
        bool actual=a==b || (na && na==nb);
        if(actual!=cJSON_IsTrue(connected)) {
            snprintf(error,192,"%s 与 %s 实际%s同一导线节点",
                string(cJSON_GetArrayItem(pins,0)),string(cJSON_GetArrayItem(pins,1)),actual?"属于":"不属于");
            return false;
        }
        return true;
    }
    int i=named_part(t,field(check,"id"));
    if(i<0)return fail(error,"验图元件未知");
    const char *q=string(field(check,"quantity"));
    if(!strcmp(q,"live")) {
        if(!FIELDS(check,"id","quantity","expected") || !cJSON_IsBool(expected))return fail(error,"live 检查需要布尔预期");
        if(r->current[i]!=cJSON_IsTrue(expected)) {
            snprintf(error,192,"%s 验图时实际%s电流",t->parts[i].id,r->current[i]?"有":"没有");
            return false;
        }
        return true;
    }
    if(!FIELDS(check,"id","quantity","expected","ammeter","tolerance") || !cJSON_IsNumber(expected))
        return fail(error,"数值检查格式不正确");
    bool signed_reading=!strncmp(q,"signed",6);
    const cJSON *meter=field(check,"ammeter");
    double actual;
    if(!strcmp(q,"meterResistance")) {
        int a=named_part(t,meter);
        if(t->parts[i].kind!=VOLTMETER || a<0 || t->parts[a].kind!=AMMETER ||
           !r->volts_known[i] || !r->amps_known[a] || r->amps[a]==0)
            return fail(error,"U/I 无法验证：应选同一状态的电压表与非零电流表读数");
        actual=(double)r->volts[i]/r->amps[a];
    } else if(!meter && (!strcmp(q,"voltage") || !strcmp(q,"signedVoltage")) && r->volts_known[i]) {
        actual=signed_reading?r->volts[i]:fabs(r->volts[i]);
    } else if(!meter && (!strcmp(q,"current") || !strcmp(q,"signedCurrent")) && r->amps_known[i]) {
        actual=signed_reading?r->amps[i]:fabs(r->amps[i]);
    } else return fail(error,"该验例的量值在当前状态下不可用");
    const cJSON *tolerance=field(check,"tolerance");
    if(tolerance && (!cJSON_IsNumber(tolerance) || tolerance->valuedouble<0))return fail(error,"容差无效");
    double tol=tolerance?tolerance->valuedouble:fabs(expected->valuedouble)*1e-5;
    if(!tolerance && tol<1e-6)tol=1e-6;
    if(fabs(actual-expected->valuedouble)>tol) {
        snprintf(error,192,"%s 的 %s 实际 %.6g，预期 %.6g",t->parts[i].id,q,actual,expected->valuedouble);
        return false;
    }
    return true;
}

static bool verify_cases(const cJSON *cases,const terminals_t *t,const LabCircuit *model,char error[192]) {
    int n=cJSON_GetArraySize(cases);
    if(!cJSON_IsArray(cases) || n<1 || n>16)return fail(error,"请按题目给出 1–16 个可核验的 cases");
    const cJSON *row,*check;
    int number=0;
    cJSON_ArrayForEach(row,cases) {
        number++;
        const cJSON *checks=field(row,"checks");
        if(!FIELDS(row,"label","states","checks") || !string(field(row,"label"))[0] ||
           !cJSON_IsArray(checks) || cJSON_GetArraySize(checks)<1 || cJSON_GetArraySize(checks)>24)
            return fail(error,"验图需要状态标签和 1–24 项检查");
        LabCircuit c=*model;
        if(!set_states(field(row,"states"),t,&c,error))return false;
        LabResult r=lab_solve(&c);
        cJSON_ArrayForEach(check,checks) {
            char detail[192];
            if(!check_case(check,t,&r,detail)) {
                snprintf(error,192,"第 %d 个验例：%.156s",number,detail);return false;
            }
        }
    }
    return true;
}

bool cloud_decode_circuit(const cJSON *input,const cJSON *previous_cases,
                          char graph[CLOUD_CIRCUIT_CAP],char error[192]) {
    graph[0]=0;
    if(!strcmp(string(field(input,"action")),"open_appliance_circuit")) {
        const cJSON *list=field(input,"appliances");
        int count=cJSON_GetArraySize(list);
        if(previous_cases)return fail(error,"应按原验例修正自定义方案");
        if(!FIELDS(input,"action","appliances") || !cJSON_IsArray(list) || count<1 || count>LAB_PARTS)
            return fail(error,"家庭电路需要家电列表");
        const char *ids[LAB_PARTS];
        for(int i=0;i<count;i++)ids[i]=string(cJSON_GetArrayItem(list,i));
        return cloud_appliance_graph(ids,(unsigned)count,graph) || fail(error,"家庭电路含未知家电");
    }
    if(!strcmp(string(field(input,"action")),"open_experiment")) {
        if(previous_cases)return fail(error,"应按原验例修正自定义方案");
        for(unsigned i=0;i<cloud_lesson_count();i++) {
            const lesson_t *lesson=&lessons[i];
            if(strcmp(lesson->circuit,"open_appliance_circuit") && FIELDS(input,"action","circuit",lesson->key) && !strcmp(string(field(input,"circuit")),lesson->circuit) &&
               !strcmp(string(field(input,lesson->key)),lesson->choice))return cloud_lesson_graph(i,graph);
        }
        return fail(error,"教材实验名或接法无效");
    }
    if(!FIELDS(input,"title","components","nets","cases") || !string(field(input,"title"))[0])
        return fail(error,"板端绘图工具需要 title、components、nets、cases");
    cJSON *normalized=cJSON_CreateObject();
    cJSON *parts=normalized?cJSON_AddArrayToObject(normalized,"parts"):NULL;
    cJSON *wires=normalized?cJSON_AddArrayToObject(normalized,"wires"):NULL;
    terminals_t t={0};
    bool ok=false;
    if(!parts || !wires)fail(error,"验图内存不足");
    else if(convert_parts(field(input,"components"),&t,parts,error) && convert_nets(field(input,"nets"),&t,wires,error)) {
        if(!cJSON_PrintPreallocated(normalized,graph,CLOUD_CIRCUIT_CAP,false))fail(error,"电路超出板端容量");
        else {
            LabCircuit model;
            ok=lab_parse_proposal(graph,&model,error) && verify_cases(field(input,"cases"),&t,&model,error) &&
               (!previous_cases || verify_cases(previous_cases,&t,&model,error));
        }
    }
    cJSON_Delete(normalized);
    if(!ok)graph[0]=0;
    return ok;
}
