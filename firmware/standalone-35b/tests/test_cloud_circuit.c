/* Link this test with cloud_circuit.c, lab_circuit.c, lab_proposal.c, ESP-IDF's cJSON.c and libm. */
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include "cloud_circuit.h"
#include "lab_proposal.h"

static void textbook(bool internal) {
    char text[512],out[CLOUD_CIRCUIT_CAP],copied[CLOUD_CIRCUIT_CAP],error[192];
    const char *question=internal?"请帮我生成一个伏安法测定值电阻的电路图（电流表内接法）。":"伏安法测量电阻";
    assert(cloud_local_lesson(question,NULL,0,NULL));
    assert(cloud_local_lesson(question,text,sizeof(text),out));
    cJSON *command=cJSON_CreateObject();
    cJSON_AddStringToObject(command,"action","open_experiment");
    cJSON_AddStringToObject(command,"circuit","voltmeter_ammeter_resistance");
    cJSON_AddStringToObject(command,"connection",internal?"internal":"external");
    assert(cloud_decode_circuit(command,NULL,copied,error) && !strcmp(out,copied));
    cJSON_Delete(command);
    LabCircuit c;
    assert(lab_parse_proposal(out,&c,error));
    int slots[8];memset(slots,-1,sizeof(slots));
    for(int i=0;i<LAB_PARTS;i++) if(c.parts[i].kind)slots[c.parts[i].kind]=i;
    for(int kind=CELL;kind<=RHEOSTAT;kind++) if(kind!=LAMP)assert(slots[kind]>=0);
    const int a=slots[AMMETER],v=slots[VOLTMETER],s=slots[SWITCH];
    assert(c.wire_count==7 && !c.parts[s].closed && c.slider[slots[RHEOSTAT]]==50);
    c.parts[s].closed=1;
    LabResult result=lab_solve(&c);
    assert(result.volts_known[v] && result.amps_known[a]);
    assert(fabs(result.volts[v]-1.5)<1e-5 && fabs(result.amps[a]-0.15)<1e-5);
    c.value[a]=1; c.value[v]=1000; c.value[slots[RESISTOR]]=100;
    result=lab_solve(&c);
    double measured=result.volts[v]/result.amps[a];
    assert(fabs(measured-(internal?101.0:100.0*1000/1100))<0.001);
}

static const char experiment[]=
 "{\"title\":\"量程内的电阻测量\",\"components\":["
 "{\"id\":\"E1\",\"kind\":\"cell\",\"params\":{\"voltage\":6}},"
 "{\"id\":\"S1\",\"kind\":\"switch\"},"
 "{\"id\":\"R1\",\"kind\":\"resistor\",\"params\":{\"resistance\":100}},"
 "{\"id\":\"Rp1\",\"kind\":\"rheostat\",\"setting\":50},"
 "{\"id\":\"A1\",\"kind\":\"ammeter\",\"params\":{\"internalResistance\":1}},"
 "{\"id\":\"V1\",\"kind\":\"voltmeter\",\"params\":{\"internalResistance\":1000}}],"
 "\"nets\":[[\"E1.a\",\"A1.a\"],[\"V1.a\",\"A1.b\",\"R1.a\"],[\"R1.b\",\"V1.b\",\"Rp1.fixedA\"],"
 "[\"Rp1.d\",\"S1.b\"],[\"S1.a\",\"E1.b\"]],"
 "\"cases\":[{\"label\":\"静置\",\"checks\":[{\"id\":\"A1\",\"quantity\":\"current\",\"expected\":0}]},"
 "{\"label\":\"闭合\",\"states\":[{\"id\":\"S1\",\"closed\":true},{\"id\":\"Rp1\",\"setting\":100}],"
 "\"checks\":[{\"pins\":[\"V1.a\",\"R1.a\"],\"connected\":true},{\"pins\":[\"V1.a\",\"A1.a\"],\"connected\":false},"
 "{\"id\":\"V1\",\"ammeter\":\"A1\",\"quantity\":\"meterResistance\",\"expected\":90.91,\"tolerance\":0.01}]}]}";

static void cases_and_faults(void) {
    cJSON *g=cJSON_Parse(experiment);assert(g);
    char out[CLOUD_CIRCUIT_CAP],error[192];
    assert(cloud_decode_circuit(g,NULL,out,error));
    cJSON *expected=cJSON_Parse("[{\"label\":\"内接判据\",\"checks\":[{\"pins\":[\"V1.a\",\"A1.a\"],\"connected\":true}]}]");
    assert(!cloud_decode_circuit(g,expected,out,error) && !out[0] && strstr(error,"V1.a"));
    cJSON_Delete(expected);
    cJSON *nets=cJSON_GetObjectItem(g,"nets");
    cJSON_AddItemToArray(cJSON_GetArrayItem(nets,0),cJSON_CreateString("V1.a"));
    assert(!cloud_decode_circuit(g,NULL,out,error) && strstr(error,"两个节点"));
    cJSON_Delete(g);
    g=cJSON_Parse("{\"title\":\"演示故障\",\"components\":[{\"id\":\"E\",\"kind\":\"cell\"},{\"id\":\"L1\",\"kind\":\"lamp\"}],"
                  "\"nets\":[[\"E.a\",\"E.b\"]],\"cases\":[{\"label\":\"直接短接\",\"checks\":[{\"pins\":[\"E.a\",\"E.b\"],\"connected\":true},"
                  "{\"id\":\"L1\",\"quantity\":\"live\",\"expected\":false}]}]}");
    assert(cloud_decode_circuit(g,NULL,out,error));
    LabCircuit model;assert(lab_parse_proposal(out,&model,error));
    assert(lab_solve(&model).shorted);
    cJSON_Delete(g);
    g=cJSON_Parse("{\"title\":\"总开关与支路编号\",\"components\":[{\"id\":\"E\",\"kind\":\"cell\"},"
                  "{\"id\":\"S\",\"kind\":\"switch\"},{\"id\":\"S1\",\"kind\":\"switch\"},{\"id\":\"S2\",\"kind\":\"switch\"}],"
                  "\"nets\":[[\"E.a\",\"S.a\"],[\"S.b\",\"S1.a\",\"S2.a\"]],"
                  "\"cases\":[{\"label\":\"支路输入共点\",\"checks\":[{\"pins\":[\"S1.a\",\"S2.a\"],\"connected\":true}]}]}");
    assert(cloud_decode_circuit(g,NULL,out,error) && lab_parse_proposal(out,&model,error));
    assert(model.parts[1].number==3 && model.parts[2].number==1 && model.parts[3].number==2);
    cJSON_Delete(g);
}

static void catalog(void) {
    char graph[CLOUD_CIRCUIT_CAP],match[CLOUD_CIRCUIT_CAP],answer[512],error[192];
    assert(cloud_lesson_count()==10 && !cloud_lesson_title(10) && !cloud_lesson_graph(10,graph));
    for(unsigned id=0;id<cloud_lesson_count();id++) {
        assert(cloud_lesson_graph(id,graph) && cloud_local_lesson(cloud_lesson_title(id),answer,sizeof(answer),match));
        assert(!strcmp(graph,match));
        LabCircuit c;assert(lab_parse_proposal(graph,&c,error));
        if(id<2 || id==9)continue;
        int lamp1=-1,lamp2=-1,branch1=-1,meter=-1;
        LabResult open=lab_solve(&c);
        assert(!open.shorted && open.lit==0);
        for(int i=0;i<LAB_PARTS;i++) {
            LabPart *p=&c.parts[i];
            if(p->kind==SWITCH){assert(!p->closed);p->closed=1;if(p->number==1)branch1=i;}
            if(p->kind==LAMP && p->number==1)lamp1=i;
            if(p->kind==LAMP && p->number==2)lamp2=i;
            if(p->kind==AMMETER)meter=i;
        }
        LabResult closed=lab_solve(&c);
        assert(closed.lit==2 && !closed.shorted && lamp1>=0 && lamp2>=0);
        assert(fabs(fabs(closed.amps[lamp1])-(id==2?0.15:0.3))<0.00001);
        if(id==4 || id==5) {
            assert(branch1>=0);c.parts[branch1].closed=0;
            LabResult branch=lab_solve(&c);assert(!branch.current[lamp1] && branch.current[lamp2]);
        }
        if(id>=6) {
            assert(meter>=0 && closed.amps_known[meter] && fabs(closed.amps[meter]-(id==8?0.6:0.3))<0.00001);
            c.parts[lamp1].reserved=LAB_DETACHED;
            LabResult branch=lab_solve(&c);
            assert(branch.amps_known[meter] && fabs(branch.amps[meter]-(id==6?0:0.3))<0.00001);
        }
    }
}

static void household(void) {
    const char *names[]={"microwave","fridge","tv","fan","washer"};
    const double watts[]={1000,150,120,60,400};
    char out[CLOUD_CIRCUIT_CAP],expected[CLOUD_CIRCUIT_CAP],answer[512],error[192];
    for(unsigned mask=1;mask<32;mask++) {
        const char *chosen[5];int kinds[5],count=0;
        for(int i=4;i>=0;i--)if(mask&(1u<<i)){chosen[count]=names[i];kinds[count++]=i;}
        assert(cloud_appliance_graph(chosen,count,out));
        LabCircuit c;assert(lab_parse_proposal(out,&c,error));
        assert(c.parts[0].kind==SWITCH && c.parts[0].number==count+1 && !c.parts[0].closed);
        assert(c.parts[1].kind==AC_SOURCE);
        for(int j=0;j<count;j++) {
            assert(c.parts[2+2*j].kind==SWITCH && c.parts[2+2*j].number==j+1 && c.parts[2+2*j].closed);
            assert(c.parts[3+2*j].kind==MICROWAVE+kinds[j]);
        }
        c.parts[0].closed=1;
        for(int j=0;j<count;j++) {
            LabResult r=lab_solve(&c);assert(r.ac && !r.shorted);
            for(int i=0;i<count;i++) {
                int k=3+2*i;
                assert(r.amps_known[k] && fabs(fabs(r.amps[k])-(i>=j?watts[kinds[i]]/220:0))<1e-4);
            }
            c.parts[2+2*j].closed=0;
        }
    }
    assert(cloud_lesson_graph(9,expected) && cloud_appliance_graph(names,3,out) && !strcmp(expected,out));
    const char *duplicates[]={"fan","tv","fan"};
    assert(cloud_appliance_graph(duplicates,3,expected));
    assert(cloud_local_lesson("请画一个风扇、电视和风扇的家庭并联电路",answer,sizeof(answer),out) && !strcmp(out,expected));
    assert(!cloud_local_lesson("冰箱和电视的家庭电路为什么要并联？",NULL,0,NULL));
    assert(!cloud_local_lesson("画一个600W风扇和电视的家庭电路",NULL,0,NULL));
    cJSON *cmd=cJSON_Parse("{\"action\":\"open_appliance_circuit\",\"appliances\":[\"fan\",\"tv\",\"fan\"]}");
    assert(cloud_decode_circuit(cmd,NULL,out,error) && !strcmp(out,expected));
    cJSON_AddItemToArray(cJSON_GetObjectItem(cmd,"appliances"),cJSON_CreateString("heater"));
    assert(!cloud_decode_circuit(cmd,NULL,out,error));cJSON_Delete(cmd);
    cJSON *g=cJSON_Parse("{\"title\":\"风扇功率\",\"components\":[{\"id\":\"AC\",\"kind\":\"ac\",\"params\":{\"voltage\":220,\"frequency\":50}},"
        "{\"id\":\"FAN1\",\"kind\":\"fan\",\"params\":{\"ratedPower\":110,\"ratedVoltage\":220}}],\"nets\":[[\"AC.a\",\"FAN1.a\"],[\"AC.b\",\"FAN1.b\"]],"
        "\"cases\":[{\"label\":\"功率换算\",\"checks\":[{\"id\":\"FAN1\",\"quantity\":\"current\",\"expected\":0.5}]}]}");
    assert(cloud_decode_circuit(g,NULL,out,error));
    cJSON *params=cJSON_GetObjectItem(cJSON_GetArrayItem(cJSON_GetObjectItem(g,"components"),1),"params");
    cJSON_ReplaceItemInObject(params,"ratedVoltage",cJSON_CreateNumber(110));
    assert(!cloud_decode_circuit(g,NULL,out,error));cJSON_Delete(g);
}

int main(void) {
    textbook(false);textbook(true);
    const char *other[]={"伏安法测电阻的原理是什么？","伏安法测电阻，请解释实验步骤",
        "画用分压供电的伏安法测量电阻","伏安法测电阻（电流表内接法）电源6V","给我画伏安法测电阻，有一根线接错",
        "伏安法测电阻（内接和外接对比）","伏安法测电阻（为什么用外接法）","请计算伏安法测量电阻的误差"};
    for(size_t i=0;i<sizeof(other)/sizeof(*other);i++)assert(!cloud_local_lesson(other[i],NULL,0,NULL));
    catalog();cases_and_faults();household();
    puts("10 web templates, 31 household subsets with rated currents and switch roles, polarity, measurement and fault checks passed");
    return 0;
}
