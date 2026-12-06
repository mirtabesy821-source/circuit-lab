#include "lab_circuit.h"
#include <math.h>

_Static_assert(sizeof(LabPart)==8 && LAB_LEGACY_CIRCUIT_BYTES==158 &&
               offsetof(LabCircuit,wire_count)==156,
               "Existing board drawings must retain their stored byte layout");

typedef struct { int a, b; double ohms; } Resistance;

float lab_value(const LabCircuit *c, int part)
{
    if (c->value[part] > 0) return c->value[part];
    switch (c->parts[part].kind) {
        case CELL: return 3;
        case AC_SOURCE: return 220;
        case MICROWAVE: return 1000;
        case FRIDGE: return 150;
        case TV: return 120;
        case FAN: return 60;
        case WASHER: return 400;
        case LAMP:
        case RESISTOR: return 10;
        case RHEOSTAT: return 20;
        case VOLTMETER: return INFINITY;
        default: return 0;
    }
}

static double resistance(const LabCircuit *c,int i)
{
    double v=lab_value(c,i);
    // The web classroom uses the equivalent resistive load at 220 V RMS (R = U²/P).
    return lab_is_appliance(c->parts[i].kind) ? 220.0*220.0/v : v;
}

static void ideal_nodes(const LabCircuit *c, int omitted, int omitted_wire, int node[LAB_PINS])
{
    for (int p=0;p<LAB_PINS;++p) node[p]=p;
    for (int w=0;w<c->wire_count;++w)
        if (w!=omitted_wire) join_pins(node,c->wires[w].a,c->wires[w].b);
    for (int i=0;i<LAB_PARTS;++i) {
        if (i==omitted) continue;
        LabPart p=c->parts[i];
        if ((p.kind==SWITCH && p.closed) || (p.kind==AMMETER && lab_value(c,i)==0))
            join_pins(node,lab_pin(i,0),lab_pin(i,1));
        if (p.kind==RHEOSTAT && (c->slider[i]==0 || c->slider[i]==100))
            join_pins(node,lab_pin(i,c->slider[i]==100),lab_pin(i,2));
    }
    for (int p=0;p<LAB_PINS;++p) node[p]=pin_root(node,p);
}

static int resistances(const LabCircuit *c, const bool tripped[LAB_PARTS], Resistance *e)
{
    int count=0;
    for (int i=0;i<LAB_PARTS;++i) {
        int kind=c->parts[i].kind, a=lab_pin(i,0), b=lab_pin(i,1);
        if (tripped[i]) continue;
        if (kind==LAMP && (c->parts[i].reserved & LAB_DETACHED)) continue;
        double r=resistance(c,i);
        if (kind==RHEOSTAT) {
            int slider=c->slider[i], tap=lab_pin(i,2);
            if (slider>0) e[count++]=(Resistance){a,tap,r*slider/100};
            if (slider<100) e[count++]=(Resistance){tap,b,r*(100-slider)/100};
        } else if ((kind==LAMP || kind==RESISTOR || kind==AMMETER || kind==VOLTMETER || lab_is_appliance(kind)) &&
                   r>0 && isfinite(r)) e[count++]=(Resistance){a,b,r};
    }
    return count;
}

// Eliminate ideal wires first. Only nodes referenced to a battery pole need
// equations; an unpowered floating island carries zero DC current.
static void node_voltages(const int *node, const Resistance *edges, int count, int pos, int neg,
                          double supply, int *island, double *v)
{
    for (int p=0;p<LAB_PINS;++p) island[p]=p;
    for (int j=0;j<count;++j) join_pins(island,node[edges[j].a],node[edges[j].b]);
    for (int p=0;p<LAB_PINS;++p) island[p]=pin_root(island,p);
    int eq[LAB_PINS],n=0;
    for (int p=0;p<LAB_PINS;++p)
        eq[p]=(node[p]==p && p!=pos && p!=neg &&
               (island[p]==island[pos] || island[p]==island[neg])) ? n++ : -1;
    v[pos]=supply;
    if (!n) return;
    // With 12 slots there are at most 22 resistive branches (11 potentiometers).
    double m[n][n+1];
    memset(m,0,sizeof(m));
    for (int j=0;j<count;++j) {
        int ends[]={node[edges[j].a],node[edges[j].b]};
        if (ends[0]==ends[1]) continue;
        double g=1.0/edges[j].ohms;
        for (int side=0;side<2;++side) {
            int row=eq[ends[side]], other=ends[1-side];
            if (row<0) continue;
            m[row][row]+=g;
            if (eq[other]>=0) m[row][eq[other]]-=g;
            else m[row][n]+=g*v[other];
        }
    }
    // Each participating island is anchored; its conductance matrix is positive definite.
    for (int col=0;col<n;++col) {
        double pivot=m[col][col];
        for (int j=col+1;j<=n;++j) m[col][j]/=pivot;
        for (int row=0;row<n;++row) if (row!=col) {
            double factor=m[row][col];
            for (int j=col+1;j<=n;++j) m[row][j]-=factor*m[col][j];
        }
    }
    for (int p=0;p<LAB_PINS;++p) if (eq[p]>=0) v[p]=m[eq[p]][n];
}

// Remove the ideal edge being measured, then sum terminal currents on one
// side. An alternate all-ideal path makes the individual branch current indeterminate.
static bool through_ideal(const LabCircuit *c,int device,int wire,int a,int b,
                          const double *leaving,float *amps)
{
    int cut[LAB_PINS];
    ideal_nodes(c,device,wire,cut);
    if (cut[a]==cut[b]) return false;
    double net=0;
    for (int pin=0;pin<LAB_PINS;++pin) if (cut[pin]==cut[a]) net-=leaving[pin];
    *amps=(float)net;
    return true;
}

LabResult lab_solve(const LabCircuit *c)
{
    LabResult result={0};
    int battery=-1;
    for (int i=0;i<LAB_PARTS;++i) if (lab_is_source(c->parts[i].kind)) battery=i;
    if (battery<0) return result;
    result.has_cell=true;
    result.ac=c->parts[battery].kind==AC_SOURCE;
    int node[LAB_PINS], island[LAB_PINS];
    ideal_nodes(c,-1,-1,node);
    int plus=lab_pin(battery,0),minus=lab_pin(battery,1);
    int pos=node[plus],neg=node[minus];
    if (pos==neg) { result.shorted=true; return result; }
    Resistance edges[2*LAB_PARTS];
    int count;
    double v[LAB_PINS]={0}, leaving[LAB_PINS]={0};
    bool changed;
    do {
        count=resistances(c,result.overvoltage,edges);
        memset(v,0,sizeof(v));
        node_voltages(node,edges,count,pos,neg,lab_value(c,battery),island,v);
        changed=false;
        for(int i=0;i<LAB_PARTS;i++) if(lab_is_appliance(c->parts[i].kind) && !result.overvoltage[i] &&
            fabs(v[node[lab_pin(i,0)]]-v[node[lab_pin(i,1)]])>220*1.35+1e-6) {
            result.overvoltage[i]=true;
            changed=true;
        }
    } while(changed);
    double source_output=0;
    for (int j=0;j<count;++j) {
        Resistance e=edges[j];
        double amps=(v[node[e.a]]-v[node[e.b]])/e.ohms;
        leaving[e.a]+=amps;
        leaving[e.b]-=amps;
        if (node[e.a]==pos) source_output+=amps;
        if (node[e.b]==pos) source_output-=amps;
    }
    leaving[plus]-=source_output;
    leaving[minus]+=source_output;
    for (int i=0;i<LAB_PARTS;++i) {
        int kind=c->parts[i].kind;
        if (!kind) continue;
        int a=lab_pin(i,0), b=lab_pin(i,1), ia=island[node[a]], ib=island[node[b]];
        bool both_referenced=(ia==island[pos] || ia==island[neg]) &&
                             (ib==island[pos] || ib==island[neg]);
        result.volts_known[i]=(ia==ib || both_referenced);
        result.volts[i]=(float)(v[node[a]]-v[node[b]]);
        result.amps_known[i]=true;
        if (lab_is_source(kind)) result.amps[i]=(float)-source_output;
        else if ((kind==SWITCH && c->parts[i].closed) || (kind==AMMETER && lab_value(c,i)==0)) {
            result.amps_known[i]=through_ideal(c,i,-1,a,b,leaving,&result.amps[i]);
        } else if (kind==RESISTOR || kind==VOLTMETER || kind==AMMETER || (lab_is_appliance(kind) && !result.overvoltage[i]) ||
                   (kind==LAMP && !(c->parts[i].reserved & LAB_DETACHED)))
            result.amps[i]=result.volts[i]/resistance(c,i);
        else if (kind==RHEOSTAT) {
            // Fixed-end current is positive into the left side of the winding.
            for (int j=0;j<count;++j) if (lab_pin_part(edges[j].a)==i) {
                if (edges[j].a==a || (c->slider[i]==0 && edges[j].a==lab_pin(i,2))) {
                    result.amps[i]=(float)((v[node[edges[j].a]]-v[node[edges[j].b]])/edges[j].ohms);
                    break;
                }
            }
        }
        result.current[i]=fabs(result.amps[i])>1e-7;
        if (kind==LAMP && result.current[i]) ++result.lit;
    }
    for (int w=0;w<c->wire_count;++w)
        result.wire_known[w]=through_ideal(c,-1,w,c->wires[w].a,c->wires[w].b,leaving,&result.wire_amps[w]);
    return result;
}
