#include <stdio.h>
#include <float.h>
#include "cJSON.h"
#include "lab_proposal.h"

static bool fail(char error[192], const char *reason)
{
    snprintf(error,192,"%s",reason);
    return false;
}

static bool bounded_json(const char *json)
{
    if(!json || strlen(json)>4095) return false;
    int depth=0;
    bool quoted=false;
    for(const char *s=json;*s;s++) {
        if(quoted && *s=='\\') {
            if(!s[1]) return false;
            if(*++s=='u') {
                if(!strncmp(s+1,"0000",4)) return false;
                for(int i=0;i<4;i++) {
                    char digit=*++s;
                    if(!((digit>='0' && digit<='9') || (digit>='A' && digit<='F') ||
                         (digit>='a' && digit<='f'))) return false;
                }
            }
        } else if(*s=='"') quoted=!quoted;
        else if((unsigned char)*s<32 && (quoted || (*s!='\t' && *s!='\n' && *s!='\r'))) return false;
        else if(!quoted && (*s=='[' || *s=='{')) {if(++depth>5) return false;}
        else if(!quoted && (*s==']' || *s=='}')) {if(--depth<0) return false;}
    }
    return !quoted && depth==0;
}

static bool parse_id(const char *s,size_t n,int *kind,int *number)
{
    if(n<2) return false;
    size_t prefix=0;
    while(prefix<n && (s[prefix]<'0' || s[prefix]>'9')) ++prefix;
    if(prefix==0 || prefix>=n || n-prefix>2 || s[prefix]=='0') return false;
    for(*kind=CELL;*kind<LAB_KIND_COUNT;++*kind) {
        const char *code=lab_kind_code(*kind);
        if(strlen(code)==prefix && !memcmp(s,code,prefix)) break;
    }
    if(*kind==LAB_KIND_COUNT) return false;
    *number=0;
    for(size_t i=prefix;i<n;++i) {
        if(s[i]<'0' || s[i]>'9') return false;
        *number=*number*10+s[i]-'0';
    }
    return *number<=LAB_PARTS;
}

static bool parse_part(const cJSON *entry,LabCircuit *c,int index,char error[192])
{
    LabPart *part=&c->parts[index];
    if(!cJSON_IsObject(entry)) return fail(error,"元件条目须为对象");
    bool has_id=false,has_closed=false,has_setting=false,has_value=false;
    const cJSON *field;
    cJSON_ArrayForEach(field,entry) {
        if(!strcmp(field->string,"id") && !has_id && cJSON_IsString(field)) {
            const char *id=field->valuestring;
            int kind,number;
            if(!parse_id(id,strlen(id),&kind,&number)) return fail(error,"元件编号须为支持的器件代号加 1 至 12");
            part->kind=kind;part->number=number;has_id=true;
        } else if(!strcmp(field->string,"closed") && !has_closed && cJSON_IsBool(field)) {
            part->closed=cJSON_IsTrue(field);has_closed=true;
        } else if(!strcmp(field->string,"setting") && !has_setting && cJSON_IsNumber(field)) {
            double x=field->valuedouble;
            if(!(x>=0 && x<=100) || x!=(int)x) return fail(error,"滑片位置须为 0 至 100 的整数");
            c->slider[index]=(uint8_t)x;has_setting=true;
        } else if(!strcmp(field->string,"value") && !has_value && cJSON_IsNumber(field)) {
            double x=field->valuedouble;
            if(!(x>0 && x<=FLT_MAX) || (float)x==0) return fail(error,"元件参数须为有效正数");
            c->value[index]=(float)x;has_value=true;
        } else return fail(error,"元件字段未知、重复或类型错误");
    }
    if(!has_id) return fail(error,"元件缺少编号");
    if(has_closed && part->kind!=SWITCH) return fail(error,"只有开关可以设置闭合状态");
    if(has_value && part->kind==SWITCH) return fail(error,"开关只支持设置通断");
    if(has_setting && part->kind!=RHEOSTAT) return fail(error,"只有滑动变阻器可以设置滑片");
    if(!has_setting && part->kind==RHEOSTAT) c->slider[index]=50;
    return true;
}

static int endpoint(const cJSON *value,const LabCircuit *c)
{
    if(!cJSON_IsString(value)) return -1;
    const char *s=value->valuestring,*dot=strchr(s,'.');
    int kind,number;
    if(!dot || !parse_id(s,(size_t)(dot-s),&kind,&number)) return -1;
    int side=!strcmp(dot,".left")?0:!strcmp(dot,".right")?1:!strcmp(dot,".wiper")?2:-1;
    if(side<0 || side>=lab_pin_count(kind)) return -1;
    for(int i=0;i<LAB_PARTS;i++)
        if(c->parts[i].kind==kind && c->parts[i].number==number) return lab_pin(i,side);
    return -1;
}

bool lab_validate_proposal(const LabCircuit *c,char error[192])
{
    if(!c || c->wire_count>LAB_WIRES) return fail(error,"电路结构或导线数量无效");
    int cells=0;
    for(int i=0;i<LAB_PARTS;i++) {
        LabPart p=c->parts[i];
        if(!p.kind) continue;
        if(p.kind>=LAB_KIND_COUNT || !p.number || p.number>LAB_PARTS ||
           p.closed>(p.kind==SWITCH) || (p.reserved & ~(LAB_FLIPPED | (p.kind==AMMETER?LAB_METER_VERTICAL:0))) ||
           c->slider[i]>(p.kind==RHEOSTAT?100:0) || !(c->value[i]>=0 && c->value[i]<=FLT_MAX) ||
           (p.kind==SWITCH && c->value[i]!=0))
            return fail(error,"生成的元件或元件状态无效");
        cells+=lab_is_source(p.kind);
        for(int j=0;j<i;j++)
            if(c->parts[j].kind==p.kind && c->parts[j].number==p.number)
                return fail(error,"元件编号重复");
    }
    if(cells!=1) return fail(error,"每张电路图需要一个电源");
    for(int i=0;i<c->wire_count;i++) {
        LabWire w=c->wires[i];
        if(!lab_valid_pin(c,w.a) || !lab_valid_pin(c,w.b))
            return fail(error,"导线连接了不存在的端子");
        if(w.a==w.b) return fail(error,"导线不能连接同一个端子两次");
        for(int j=0;j<i;j++) {
            LabWire v=c->wires[j];
            if((v.a==w.a && v.b==w.b) || (v.a==w.b && v.b==w.a))
                return fail(error,"同一对端子之间有重复导线");
        }
    }
    error[0]=0;
    return true;
}

static bool decode(const cJSON *root,LabCircuit *c,char error[192])
{
    if(!cJSON_IsObject(root)) return fail(error,"电路结构须为 JSON 对象");
    const cJSON *parts=NULL,*wires=NULL,*field;
    cJSON_ArrayForEach(field,root) {
        if(!strcmp(field->string,"parts") && !parts) parts=field;
        else if(!strcmp(field->string,"wires") && !wires) wires=field;
        else return fail(error,"电路字段未知或重复");
    }
    if(!cJSON_IsArray(parts) || !cJSON_IsArray(wires)) return fail(error,"电路需要 parts 和 wires 两个数组");
    int count=cJSON_GetArraySize(parts);
    if(count<1 || count>LAB_PARTS || cJSON_GetArraySize(wires)>LAB_WIRES)
        return fail(error,"板端最多支持 12 个元件、30 根导线");
    int i=0;
    cJSON_ArrayForEach(field,parts) if(!parse_part(field,c,i++,error)) return false;
    cJSON_ArrayForEach(field,wires) {
        if(!cJSON_IsArray(field) || cJSON_GetArraySize(field)!=2)
            return fail(error,"每根导线必须指定两个端子");
        int a=endpoint(field->child,c),b=endpoint(field->child->next,c);
        if(a<0 || b<0) return fail(error,"端子须为现有元件的 .left、.right 或滑片 .wiper");
        c->wires[c->wire_count++]=(LabWire){a,b};
    }
    return lab_validate_proposal(c,error);
}

typedef struct { int pin[LAB_PARTS], n; } Row;

static void orient(LabPart *p,bool flipped)
{
    p->reserved=(p->reserved & ~LAB_FLIPPED) | (flipped?LAB_FLIPPED:0);
}

static void position(LabPart *p,int x,int y,bool flipped)
{
    p->x=x;p->y=y;p->reserved&=~LAB_METER_VERTICAL;orient(p,flipped);
}

static bool trace_row(const LabCircuit *c,const int net[],const int degree[],
                      int from,int first,int end,bool used[],Row *row)
{
    int part=first;
    while(!used[part]) {
        int left=2*part+(net[2*part]!=from);
        if(net[left]!=from) return false;
        used[part]=true;
        row->pin[row->n++]=left;
        from=net[left^1];
        if(from==end) return true;
        if(degree[from]!=2) return false;
        int next=-1;
        for(int j=0;j<LAB_PARTS;j++)
            if(c->parts[j].kind && !used[j] && (net[2*j]==from || net[2*j+1]==from)) {next=j;break;}
        if(next<0) return false;
        part=next;
    }
    return false;
}

static void reverse_row(Row *r)
{
    Row copy=*r;
    for(int j=0;j<r->n;j++) r->pin[j]=copy.pin[r->n-1-j]^1;
}

static bool textbook(LabCircuit *c,const int net[],int cell,int count)
{
    int degree[LAB_PINS]={0},hub[2],hubs=0;
    for(int i=0;i<LAB_PARTS;i++) if(c->parts[i].kind) {
        if(c->parts[i].kind==RHEOSTAT || net[2*i]==net[2*i+1]) return false;
        degree[net[2*i]]++;degree[net[2*i+1]]++;
    }
    for(int p=0;p<LAB_PINS;p++) {
        if(degree[p]==1) return false;
        if(degree[p]>2) {if(hubs==2) return false;hub[hubs++]=p;}
    }
    bool used[LAB_PARTS]={0};
    Row rows[LAB_PARTS]={0};
    int n=0;
    if(!hubs) {
        int pos=net[2*cell],neg=net[2*cell+1],first=-1;
        for(int i=0;i<LAB_PARTS;i++) if(i!=cell && c->parts[i].kind && (net[2*i]==pos || net[2*i+1]==pos)) {first=i;break;}
        Row loop={0};used[cell]=true;
        if(first<0 || !trace_row(c,net,degree,pos,first,neg,used,&loop) || loop.n!=count-1) return false;
        int start=0;
        while(start<loop.n-1 && c->parts[loop.pin[start]/2].kind==SWITCH) start++;
        int stop=loop.n;
        while(stop>start+1 && c->parts[loop.pin[stop-1]/2].kind==SWITCH) stop--;
        if(stop-start>(count+1)/2) stop=start+(count+1)/2;
        for(int i=start;i<stop;i++) rows[0].pin[rows[0].n++]=loop.pin[i];
        for(int i=start-1;i>=0;i--) rows[1].pin[rows[1].n++]=loop.pin[i]^1;
        rows[1].pin[rows[1].n++]=2*cell;
        for(int i=loop.n-1;i>=stop;i--) rows[1].pin[rows[1].n++]=loop.pin[i]^1;
        n=2;
    } else {
        if(hubs!=2 || degree[hub[0]]!=degree[hub[1]]) return false;
        int supply=-1;
        for(int i=0;i<LAB_PARTS;i++) if(c->parts[i].kind && !used[i] && (net[2*i]==hub[0] || net[2*i+1]==hub[0])) {
            if(n>=LAB_PARTS || !trace_row(c,net,degree,hub[0],i,hub[1],used,&rows[n])) return false;
            for(int j=0;j<rows[n].n;j++) if(rows[n].pin[j]/2==cell) supply=n;
            n++;
        }
        for(int i=0;i<LAB_PARTS;i++) if(c->parts[i].kind && !used[i]) return false;
        if(n<3 || supply<0) return false;
        Row s=rows[supply];
        for(int i=supply;i<n-1;i++) rows[i]=rows[i+1];
        rows[n-1]=s;
        bool reverse=false;
        for(int j=0;j<s.n;j++) if(s.pin[j]==2*cell+1) reverse=true;
        if(reverse) for(int i=0;i<n;i++) reverse_row(&rows[i]);
    }
    for(int r=0;r<n;r++) if(rows[r].n>4) return false;
    for(int r=0;r<n;r++) {
        Row *row=&rows[r];
        int spacing=row->n<=2?158:106;
        for(int j=0;j<row->n;j++) {
            int pin=row->pin[j];
            position(&c->parts[pin/2],240+(2*j-row->n+1)*spacing/2,n<=3?30+r*120/(n-1):30+64*r,pin%2!=0);
        }
    }
    return true;
}

// The web resistance-measurement drawing puts V above the measured span,
// A in the supply lead, and the tapped rheostat ahead of the return switch.
static bool measurement(LabCircuit *c,const int net[],int count)
{
    if(count!=6) return false;
    int k[LAB_KIND_COUNT];
    for(int i=0;i<LAB_KIND_COUNT;i++) k[i]=-1;
    for(int i=0;i<LAB_PARTS;i++) if(c->parts[i].kind) k[c->parts[i].kind]=i;
    if(k[CELL]<0 || k[SWITCH]<0 || k[RESISTOR]<0 || k[AMMETER]<0 || k[VOLTMETER]<0 || k[RHEOSTAT]<0) return false;
    int a=2*k[AMMETER],v=2*k[VOLTMETER],r=2*k[RESISTOR],rp=2*k[RHEOSTAT];
    int e=2*k[CELL],s=2*k[SWITCH];
    // A may be reversed in a student's circuit. Preserve its actual polarity.
    if(net[a]!=net[e]) a^=1;
    if(net[a]!=net[e]) return false;
    if(net[r]!=net[a^1]) r^=1;
    if(net[r]!=net[a^1]) return false;
    if(net[rp]!=net[r^1]) rp^=1;
    if(net[rp]!=net[r^1]) return false;
    if(net[s]!=net[e^1]) s^=1;
    if(net[s]!=net[e^1] || net[s^1]!=net[lab_pin(k[RHEOSTAT],2)]) return false;
    if(net[v^1]!=net[r^1]) v^=1;
    if(net[v^1]!=net[r^1] || (net[v]!=net[r] && net[v]!=net[a])) return false;
    bool inner=net[v]==net[a];
    position(&c->parts[k[VOLTMETER]],inner?165:200,31,(v&1)!=0);
    position(&c->parts[k[RESISTOR]],200,90,(r&1)!=0);
    position(&c->parts[k[RHEOSTAT]],345,90,(rp&1)!=0);
    position(&c->parts[k[AMMETER]],inner?100:76,120,(a&1)!=0);
    c->parts[k[AMMETER]].reserved|=LAB_METER_VERTICAL;
    position(&c->parts[k[CELL]],192,151,false);
    position(&c->parts[k[SWITCH]],345,151,(s&1)!=0);
    return true;
}

void lab_arrange_graph(LabCircuit *c)
{
    int net[LAB_PINS],slots[LAB_PARTS],count=0,cell=-1;
    for(int i=0;i<LAB_PINS;i++) net[i]=i;
    for(int i=0;i<LAB_PARTS;i++) if(c->parts[i].kind) {
        slots[count++]=i;
        if(lab_is_source(c->parts[i].kind)) cell=i;
    }
    for(int w=0;w<c->wire_count;w++) join_pins(net,c->wires[w].a,c->wires[w].b);
    for(int p=0;p<LAB_PINS;p++) net[p]=pin_root(net,p);
    if(!count) return;
    if(count<=2) {
        for(int i=0;i<count;i++) position(&c->parts[slots[i]],count==1?240:(slots[i]==cell?181:cell<0&&i==0?181:299),88,false);
        return;
    }
    if(measurement(c,net,count) || (cell>=0 && textbook(c,net,cell,count))) return;
    // Open, multiply bridged and free-form drawings retain each distinct pin.
    int columns=(count+2)/3;
    if(columns<2) columns=2;
    int rows=(count+columns-1)/columns;
    for(int i=0;i<count;i++) {
        int x=240+(2*(i%columns)-columns+1)*108/2;
        position(&c->parts[slots[i]],x,rows==1?88:30+(i/columns)*120/(rows-1),false);
    }
}

bool lab_parse_proposal(const char *json,LabCircuit *out,char error[192])
{
    if(!bounded_json(json)) return fail(error,"电路 JSON 太长、嵌套太深或包含非法字符");
    cJSON *root=cJSON_ParseWithOpts(json,NULL,true);
    if(!root) return fail(error,"生成的电路 JSON 无法解析");
    LabCircuit next={0};
    bool ok=decode(root,&next,error);
    cJSON_Delete(root);
    if(ok) {lab_arrange_graph(&next);*out=next;}
    return ok;
}

void lab_proposal_summary(const LabCircuit *model,char out[256])
{
    int counts[LAB_KIND_COUNT]={0};
    for(int i=0;i<LAB_PARTS;i++) counts[model->parts[i].kind]++;
    LabResult state=lab_solve(model);
    if(counts[AC_SOURCE]) {
        int loads=0,active=0;
        for(int i=0;i<LAB_PARTS;i++) if(lab_is_appliance(model->parts[i].kind)) {
            ++loads;
            active+=state.current[i];
        }
        snprintf(out,256,"交流电源 · %d 件家电 · %d 个开关\n%d 根导线 · %s%d 件通电",
                 loads,counts[SWITCH],model->wire_count,state.shorted?"电源短路 · ":"",active);
        return;
    }
    if(counts[AMMETER] || counts[VOLTMETER] || counts[RHEOSTAT]) {
        snprintf(out,256,"电流表 %d · 电压表 %d · 滑动变阻器 %d\n%d 根导线 · %s",
                 counts[AMMETER],counts[VOLTMETER],counts[RHEOSTAT],model->wire_count,
                 state.shorted?"电源短路":"电表读数见图");return;
    }
    snprintf(out,256,"电池 %d · 灯泡 %d · 开关 %d · 电阻 %d\n%d 根导线 · %s%u 盏灯亮",
             counts[CELL],counts[LAMP],counts[SWITCH],counts[RESISTOR],model->wire_count,
             state.shorted?"电源短路 · ":"",state.lit);
}
