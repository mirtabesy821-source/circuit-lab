#include <assert.h>
#include <stdio.h>
#include "lab_inspect.h"

static int inspect(const LabCircuit *c)
{
    LabResult state=lab_solve(c);
    return lab_inspect_wiring(c,&state).status;
}

int main(void)
{
    assert(lab_parameter_in_range(CELL,0.5) && lab_parameter_in_range(CELL,380));
    assert(!lab_parameter_in_range(CELL,0.49) && !lab_parameter_in_range(CELL,381));
    assert(lab_parameter_in_range(RESISTOR,0.1) && lab_parameter_in_range(RESISTOR,100000) && !lab_parameter_in_range(RESISTOR,100001));
    assert(lab_parameter_in_range(LAMP,10) && !lab_parameter_in_range(LAMP,10001));
    assert(lab_parameter_in_range(RHEOSTAT,1) && !lab_parameter_in_range(RHEOSTAT,0));
    assert(lab_parameter_in_range(AMMETER,0) && !lab_parameter_in_range(AMMETER,101));
    assert(lab_parameter_in_range(VOLTMETER,0) && lab_parameter_in_range(VOLTMETER,1000000));
    assert(!lab_parameter_in_range(VOLTMETER,99) && !lab_parameter_in_range(SWITCH,1));
    LabCircuit c={0};
    assert(inspect(&c)==LAB_NO_SOURCE);
    c.parts[0].kind=CELL;c.parts[1].kind=SWITCH;c.parts[2].kind=RESISTOR;
    c.wires[0]=(LabWire){0,2};c.wires[1]=(LabWire){3,4};c.wire_count=2;
    assert(inspect(&c)==LAB_OPEN_PATH);
    c.wires[2]=(LabWire){5,1};c.wire_count=3;
    assert(inspect(&c)==LAB_OPEN_SWITCH);
    c.parts[1].closed=1;
    assert(inspect(&c)==LAB_CLOSED_PATH);
    LabResult initial=lab_solve(&c);
    c.value[0]=6;c.value[2]=20;
    LabResult updated=lab_solve(&c);
    assert(initial.amps[2]>0.299 && initial.amps[2]<0.301);
    assert(updated.volts[2]>5.99 && updated.volts[2]<6.01);
    c.parts[3].kind=SWITCH;
    assert(inspect(&c)==LAB_CLOSED_PATH);
    c.wires[3]=(LabWire){0,1};c.wire_count=4;
    assert(inspect(&c)==LAB_SHORTED);
    c.wire_count=3;c.parts[2].kind=VOLTMETER;c.value[2]=0;
    assert(inspect(&c)==LAB_OPEN_PATH);
    c.value[2]=10000;
    assert(inspect(&c)==LAB_CLOSED_PATH);
    puts("PASS parameter boundaries/defaults and electrical checks for missing source, incomplete path, open switch, closed circuit, short and meter loading");
    return 0;
}
