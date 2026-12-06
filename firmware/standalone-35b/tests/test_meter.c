/* cc -std=c99 -I main tests/test_meter.c main/lab_circuit.c -lm -o test_meter */
#include "lab_circuit.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

#define CHECK(x) do { if (!(x)) { fprintf(stderr,"measurement check failed at line %d: %s\n",__LINE__,#x); exit(1); } } while (0)
enum { E, S, R, RP, A, V };

static void wire(LabCircuit *c,int i,int side,int j,int other)
{
    c->wires[c->wire_count++]=(LabWire){lab_pin(i,side),lab_pin(j,other)};
}

static LabCircuit experiment(bool inside)
{
    LabCircuit c={0};
    const int kinds[]={CELL,SWITCH,RESISTOR,RHEOSTAT,AMMETER,VOLTMETER};
    for (int i=0;i<6;++i) { c.parts[i].kind=kinds[i]; c.parts[i].number=1; }
    c.slider[RP]=50;
    wire(&c,E,0,A,0); wire(&c,A,1,R,0); wire(&c,R,1,RP,0);
    wire(&c,RP,2,S,1); wire(&c,S,0,E,1);
    wire(&c,V,0,inside ? A : R,0); wire(&c,V,1,R,1);
    return c;
}

static void near(double observed,double expected)
{
    CHECK(fabs(observed-expected)<0.00002*fmax(1.0,fabs(expected)));
}

int main(void)
{
    LabCircuit c=experiment(false);
    LabResult s=lab_solve(&c);
    CHECK(s.has_cell && !s.shorted && s.amps_known[A] && s.volts_known[V]);
    near(s.amps[A],0); near(s.volts[V],0);
    c.parts[S].closed=1;
    for (int p=0;p<=100;p+=10) {
        c.slider[RP]=p;
        s=lab_solve(&c);
        CHECK(!s.shorted && s.amps_known[A] && s.volts_known[V]);
        near(s.amps[A],3.0/(10.0+0.2*p)); near(s.volts[V],10*s.amps[A]);
        near(s.volts[V]/s.amps[A],10);
    }
    for (int inside=0;inside<=1;++inside) {
        c=experiment(inside); c.parts[S].closed=1;
        c.value[A]=1; c.value[V]=1000; c.value[R]=100;
        s=lab_solve(&c);
        near(s.volts[V]/s.amps[A],inside ? 101.0 : 100.0*1000.0/1100.0);
    }
    c=experiment(false); c.parts[S].closed=1; c.slider[RP]=50;
    c.wires[0].b=lab_pin(A,1); c.wires[1].a=lab_pin(A,0);
    s=lab_solve(&c); near(s.amps[A],-0.15); near(s.volts[V],1.5);
    wire(&c,E,0,E,1); CHECK(lab_solve(&c).shorted);
    CHECK(lab_valid_pin(&c,lab_pin(RP,2)) && !lab_valid_pin(&c,lab_pin(R,2)));
    for (int i=0;i<LAB_PARTS;++i) for(int j=0;j<3;++j) {
        int pin=lab_pin(i,j); CHECK(lab_pin_part(pin)==i && lab_pin_side(pin)==j);
    }
    printf("PASS: meter polarity, open and closed switch, slider endpoints, internal/external loading, short and legacy pin IDs\n");
    return 0;
}
