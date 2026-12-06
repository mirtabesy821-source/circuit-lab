#pragma once
#include "lab_circuit.h"

typedef struct { const char *name,*unit; double min,max; } LabParameter;

static inline LabParameter lab_parameter(int kind)
{
    switch(kind) {
        case AC_SOURCE: return (LabParameter){"交流有效电压","V",1,380};
        case MICROWAVE: case FRIDGE: case TV: case FAN: case WASHER:
            return (LabParameter){"家电额定功率","W",1,10000};
        case CELL: return (LabParameter){"电源电压","V",0.5f,380};
        case LAMP: return (LabParameter){"灯丝电阻","Ω",0.1,10000};
        case RESISTOR: return (LabParameter){"电阻值","Ω",0.1,100000};
        case RHEOSTAT: return (LabParameter){"最大阻值","Ω",1,10000};
        case AMMETER: return (LabParameter){"电流表内阻","Ω",0,100};
        case VOLTMETER: return (LabParameter){"电压表内阻","Ω",100,1000000};
        default: return (LabParameter){0};
    }
}

static inline bool lab_parameter_in_range(int kind,double value)
{
    LabParameter p=lab_parameter(kind);
    return p.name && ((value>=p.min && value<=p.max) || (kind==VOLTMETER && value==0));
}

enum { LAB_NO_SOURCE, LAB_SHORTED, LAB_OPEN_SWITCH, LAB_OPEN_PATH, LAB_CLOSED_PATH };
typedef struct {
    int status, open_switches;
    bool connected[LAB_PINS];
} LabWiring;

static inline bool lab_return_path(const LabCircuit *c,int cell,bool close_switches)
{
    int nodes[LAB_PINS];
    for(int p=0;p<LAB_PINS;p++) nodes[p]=p;
    for(int w=0;w<c->wire_count;w++) join_pins(nodes,c->wires[w].a,c->wires[w].b);
    for(int i=0;i<LAB_PARTS;i++) {
        LabPart p=c->parts[i];
        if(!p.kind || lab_is_source(p.kind) || (p.kind==SWITCH && !p.closed && !close_switches) ||
           (p.kind==LAMP && (p.reserved & LAB_DETACHED)) || (p.kind==VOLTMETER && !c->value[i])) continue;
        join_pins(nodes,lab_pin(i,0),lab_pin(i,1));
        if(p.kind==RHEOSTAT) join_pins(nodes,lab_pin(i,0),lab_pin(i,2));
    }
    return pin_root(nodes,lab_pin(cell,0))==pin_root(nodes,lab_pin(cell,1));
}

static inline LabWiring lab_inspect_wiring(const LabCircuit *c,const LabResult *state)
{
    LabWiring check={0};
    int cell=-1;
    for(int i=0;i<LAB_PARTS;i++) {
        if(lab_is_source(c->parts[i].kind)) cell=i;
        if(c->parts[i].kind==SWITCH && !c->parts[i].closed) check.open_switches++;
    }
    for(int w=0;w<c->wire_count;w++) check.connected[c->wires[w].a]=check.connected[c->wires[w].b]=true;
    if(cell<0) check.status=LAB_NO_SOURCE;
    else if(state->shorted) check.status=LAB_SHORTED;
    else if(lab_return_path(c,cell,false)) check.status=LAB_CLOSED_PATH;
    else if(check.open_switches && lab_return_path(c,cell,true)) check.status=LAB_OPEN_SWITCH;
    else check.status=LAB_OPEN_PATH;
    return check;
}
