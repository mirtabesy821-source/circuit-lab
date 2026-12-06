/* Host: cc -std=c99 -I main -I "$CJSON" tests/test_lab_proposal.c
 *       main/lab_circuit.c main/lab_proposal.c "$CJSON/cJSON.c" -lm -o test_lab_proposal
 * CJSON is the ESP-IDF components/json/cJSON directory. */
#include "lab_proposal.h"
#include <stdio.h>
#include <stdlib.h>

#define CHECK(expr) do { if(!(expr)) { \
    fprintf(stderr,"failed at line %d: %s\n",__LINE__,#expr); exit(1); \
} } while(0)

#define TWO "[{\"id\":\"E1\"},{\"id\":\"L1\"}]"
#define GRAPH(parts,wires) "{\"parts\":" parts ",\"wires\":" wires "}"

static void reject(const char *json)
{
    LabCircuit before,after;
    memset(&before,0xa5,sizeof(before));
    memcpy(&after,&before,sizeof(after));
    char error[192]="";
    CHECK(!lab_parse_proposal(json,&after,error));
    CHECK(error[0] && !memcmp(&before,&after,sizeof(before)));
}

static void reject_invalid_graphs(void)
{
    const char *invalid[]={
        NULL,"","null","[]","{\"parts\":[","{\"parts\":[]}",
        GRAPH(TWO,"[]") "null", "\v" GRAPH(TWO,"[]"), GRAPH(TWO,"[[],]"),
        "{\"parts\":[],\"parts\":" TWO ",\"wires\":[]}",
        "{\"parts\":" TWO ",\"wires\":[],\"title\":\"lamp\"}",
        GRAPH("[{\"id\":\"E1\",\"id\":\"E2\"}]","[]"),
        GRAPH("[{\"id\":\"E1\\\\q\"}]","[]"),
        GRAPH("[{\"id\":\"E1\\u0000junk\"}]","[]"),
        GRAPH("[{\"id\":\"E1\\uZZZZjunk\"}]","[]"),
        GRAPH("[{\"id\":\"E1\\u00\"}]","[]"),
        GRAPH("[{\"id\":\"L1\"}]","[]"),GRAPH("[{\"id\":\"E1\"},{\"id\":\"E2\"}]","[]"),
        GRAPH("[{\"id\":\"E1\"},{\"id\":\"S1\"},{\"id\":\"S1\"}]","[]"),
        GRAPH("[{\"id\":\"E1\"},{\"id\":\"L01\"}]","[]"),
        GRAPH("[{\"id\":\"E1\"},{\"id\":\"R13\"}]","[]"),
        GRAPH("[{\"id\":\"E1\"},{\"id\":\"Q3\"}]","[]"),
        GRAPH("[{\"id\":\"E1\"},{\"id\":\"L1\",\"closed\":false}]","[]"),
        GRAPH("[{\"id\":\"E1\"},{\"id\":\"S2\",\"closed\":1}]","[]"),
        GRAPH("[{\"id\":\"E1\"},{\"id\":\"S2\",\"kind\":\"switch\"}]","[]"),
        GRAPH(TWO,"[[\"L2.left\",\"E1.left\"]]"),
        GRAPH(TWO,"[[\"L1.Left\",\"E1.left\"]]"),
        GRAPH(TWO,"[[\"L1.wiper\",\"E1.left\"]]"),
        GRAPH("[{\"id\":\"E1\"},{\"id\":\"Rp1\",\"setting\":101}]","[]"),
        GRAPH("[{\"id\":\"E1\"},{\"id\":\"Rp1\",\"setting\":3.2}]","[]"),
        GRAPH("[{\"id\":\"E1\"},{\"id\":\"V1\",\"setting\":50}]","[]"),
        GRAPH("[{\"id\":\"E1\"},{\"id\":\"A1\",\"value\":-2}]","[]"),
        GRAPH(TWO,"[[\"L1.left\",null]]"),
        GRAPH(TWO,"[[\"L1.left\"]]"),
        GRAPH(TWO,"[[\"L1.left\",\"E1.right\",\"E1.left\"]]"),
        GRAPH(TWO,"[[\"L1.left\",\"L1.left\"]]"),
        GRAPH(TWO,"[[\"L1.left\",\"E1.left\"],[\"E1.left\",\"L1.left\"]]"),
        GRAPH(TWO,"[[[[[[\"E1.left\"]]]]]]"),
    };
    size_t n;
    for(n=0;n<sizeof(invalid)/sizeof(invalid[0]);n++) reject(invalid[n]);
    char oversized[4097];
    memset(oversized,' ',sizeof(oversized));oversized[sizeof(oversized)-1]=0;
    reject(oversized);
}

static LabCircuit parse(const char *json)
{
    LabCircuit circuit;
    char error[192];
    CHECK(lab_parse_proposal(json,&circuit,error));
    CHECK(!error[0] && lab_validate_proposal(&circuit,error));
    int i,j;
    for(i=0;i<LAB_PARTS;i++) if(circuit.parts[i].kind) {
        LabPart p=circuit.parts[i];
        CHECK(p.x>=50 && p.x<=430 && p.y>=24 && p.y<=153);
        for(j=0;j<i;j++) if(circuit.parts[j].kind)
            CHECK(p.x!=circuit.parts[j].x || p.y!=circuit.parts[j].y);
    }
    return circuit;
}

static void solve_examples(void)
{
    const char *series=GRAPH("[{\"id\":\"L12\"},{\"id\":\"S2\",\"closed\":true},{\"id\":\"E3\"},{\"id\":\"L1\"}]",
        "[[\"E3.left\",\"S2.left\"],[\"S2.right\",\"L12.left\"],[\"L12.right\",\"L1.left\"],[\"L1.right\",\"E3.right\"]]");
    LabCircuit circuit=parse(series);
    CHECK(circuit.parts[0].number==12 && circuit.parts[1].closed && circuit.wire_count==4);
    CHECK(circuit.parts[1].y==circuit.parts[2].y && circuit.parts[0].y==circuit.parts[3].y);
    CHECK(lab_solve(&circuit).lit==2);
    circuit.parts[1].closed=0;
    CHECK(lab_solve(&circuit).lit==0);
    const char *parallel=GRAPH("[{\"id\":\"E1\"},{\"id\":\"S1\"},{\"id\":\"L1\"},{\"id\":\"S2\"},{\"id\":\"L2\"}]",
        "[[\"E1.left\",\"S1.left\"],[\"E1.left\",\"S2.left\"],[\"S1.right\",\"L1.left\"],"
        "[\"S2.right\",\"L2.left\"],[\"L1.right\",\"E1.right\"],[\"L2.right\",\"E1.right\"]]");
    circuit=parse(parallel);
    CHECK(circuit.parts[1].y==circuit.parts[2].y && circuit.parts[3].y==circuit.parts[4].y);
    CHECK(circuit.parts[1].y!=circuit.parts[3].y);
    int mask;
    for(mask=0;mask<4;mask++) {
        circuit.parts[1].closed=mask&1;circuit.parts[3].closed=mask>>1;
        LabResult state=lab_solve(&circuit);
        CHECK(!state.shorted && state.current[2]==(bool)(mask&1) && state.current[4]==(bool)(mask&2));
    }
    circuit=parse(GRAPH(TWO,"[[\"E1.left\",\"E1.right\"]]"));
    CHECK(lab_solve(&circuit).shorted);
    circuit=parse(GRAPH("[{\"id\":\"\\u00451\"}]","[]"));
    CHECK(circuit.parts[0].kind==CELL);
}

static void test_master_switch(void)
{
    LabCircuit c=parse(GRAPH("[{\"id\":\"E1\"},{\"id\":\"S1\",\"closed\":true},{\"id\":\"L1\"},{\"id\":\"L2\"}]",
        "[[\"E1.left\",\"S1.left\"],[\"S1.right\",\"L1.left\"],[\"L1.left\",\"L2.left\"],"
        "[\"L2.right\",\"L1.right\"],[\"L1.right\",\"E1.right\"]]"));
    CHECK(c.parts[0].y==c.parts[1].y && c.parts[2].y!=c.parts[3].y && c.parts[2].y!=c.parts[0].y);
    CHECK((c.parts[1].reserved&LAB_FLIPPED)!=0);
    CHECK(lab_solve(&c).lit==2);
    c.parts[1].closed=0;
    CHECK(lab_solve(&c).lit==0);
    LabCircuit before=c;
    c.parts[1].x=390;c.parts[1].y=29;
    lab_arrange_graph(&c);
    CHECK(!memcmp(&before,&c,sizeof(c)));
}

static void test_measurement(void)
{
    char json[870];
    const char *parts="[{\"id\":\"V1\",\"value\":1000},{\"id\":\"R1\",\"value\":10},{\"id\":\"Rp1\"},"
        "{\"id\":\"A1\",\"value\":1},{\"id\":\"E1\"},{\"id\":\"S1\",\"closed\":true}]";
    int internal;
    for(internal=0;internal<2;internal++) {
        sprintf(json,"{\"parts\":%s,\"wires\":[[\"E1.left\",\"A1.left\"],[\"A1.right\",\"R1.left\"],"
            "[\"R1.right\",\"Rp1.left\"],[\"Rp1.wiper\",\"S1.right\"],[\"E1.right\",\"S1.left\"],"
            "[\"V1.left\",\"%s\"],[\"V1.right\",\"R1.right\"]]}",parts,internal?"A1.left":"R1.left");
        LabCircuit c=parse(json);
        CHECK(c.slider[2]==50 && c.parts[3].reserved==LAB_METER_VERTICAL);
        CHECK(c.parts[0].y<c.parts[1].y && c.parts[2].y==c.parts[1].y && c.parts[3].x<c.parts[1].x);
        CHECK(c.parts[0].x==(internal?165:200) && c.wires[3].a==lab_pin(2,2));
        LabResult initial=lab_solve(&c);
        CHECK(initial.volts_known[0] && initial.amps_known[3] && initial.amps[3]>0);
        float inferred=initial.volts[0]/initial.amps[3];
        CHECK(internal?(inferred>10.99f && inferred<11.01f):(inferred>9.89f && inferred<9.92f));
        c.slider[2]=100;
        CHECK(lab_solve(&c).amps[3]<initial.amps[3]);
        c.parts[5].closed=0;
        CHECK(lab_solve(&c).amps[3]<0.00001f);
    }
}

static void test_limits(void)
{
    char json[3072],id[LAB_PINS][16];
    char *cursor=json;
    int i,p,q,count=0;
    cursor+=sprintf(cursor,"{\"parts\":[{\"id\":\"E1\"}");
    for(i=1;i<LAB_PARTS;i++) cursor+=sprintf(cursor,",{\"id\":\"L%d\"}",i);
    char *after_parts=cursor;
    cursor+=sprintf(cursor,"],\"wires\":[");
    for(p=0;p<LAB_PINS;p++)
        sprintf(id[p],"%c%d.%s",p/2?'L':'E',p/2?p/2:1,p%2?"right":"left");
    for(p=0;p<2*LAB_PARTS && count<LAB_WIRES+1;p++) for(q=p+1;q<2*LAB_PARTS && count<LAB_WIRES+1;q++) {
        cursor+=sprintf(cursor,"%s[\"%s\",\"%s\"]",count?",":"",id[p],id[q]);
        count++;
        if(count==LAB_WIRES) {
            strcpy(cursor,"]}");
            LabCircuit circuit=parse(json);
            CHECK(circuit.wire_count==LAB_WIRES && circuit.parts[LAB_PARTS-1].kind==LAMP);
        }
    }
    strcpy(cursor,"]}");reject(json);
    strcpy(after_parts,",{\"id\":\"L12\"}],\"wires\":[]}");reject(json);
    LabCircuit malformed=parse(GRAPH(TWO,"[]"));
    char error[192];
    malformed.wire_count=1;
    malformed.wires[0].a=LAB_PINS;
    CHECK(!lab_validate_proposal(&malformed,error));
    malformed.wires[0]=(LabWire){0,4};
    CHECK(!lab_validate_proposal(&malformed,error));
    malformed.wire_count=0;malformed.parts[1].kind=UINT8_MAX;
    CHECK(!lab_validate_proposal(&malformed,error));
}

int main(void)
{
    reject_invalid_graphs();
    solve_examples();
    test_master_switch();
    test_measurement();
    test_limits();
    puts("PASS proposal rejection, unchanged output, limits, layout, series, independent parallel branches and short circuit");
    return 0;
}
