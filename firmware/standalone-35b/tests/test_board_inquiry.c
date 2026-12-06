/* Link with board_inquiry, cloud_circuit, lab_proposal, lab_circuit, cJSON and libm. */
#include "board_inquiry.h"
#include "cloud_circuit.h"
#include "lab_proposal.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>

static int part(const LabCircuit *c,int kind,int number)
{
    for(int i=0;i<LAB_PARTS;i++)if(c->parts[i].kind==kind && c->parts[i].number==number)return i;
    assert(0);return -1;
}

static void near(double actual,double expected) { assert(fabs(actual-expected)<1e-4); }

int main(void)
{
    char json[CLOUD_CIRCUIT_CAP],error[192];
    for(unsigned id=0;id<cloud_lesson_count();id++) {
        assert(board_inquiry_count(id)==3 && board_inquiry_conclusion(id)[0]);
        for(unsigned step=0;step<3;step++) {
            const board_inquiry_step_t *s=board_inquiry_step(id,step);
            assert(s && s->action[0] && s->prompt[0] && s->observation[0]);
        }
        assert(!board_inquiry_step(id,3) && cloud_lesson_graph(id,json));
        LabCircuit c;assert(lab_parse_proposal(json,&c,error));
        int s=part(&c,SWITCH,1);
        if(id<2) {
            int rp=part(&c,RHEOSTAT,1),a=part(&c,AMMETER,1),v=part(&c,VOLTMETER,1);
            c.slider[rp]=100;c.parts[s].closed=1;
            LabResult r=lab_solve(&c);near(r.amps[a],0.1);near(r.volts[v],1.0);
            c.slider[rp]=50;r=lab_solve(&c);near(r.amps[a],0.15);near(r.volts[v]/r.amps[a],10);
        } else if(id==9) {
            int main=part(&c,SWITCH,4),mw=part(&c,MICROWAVE,1),fr=part(&c,FRIDGE,1),tv=part(&c,TV,1);
            LabResult r=lab_solve(&c);assert(!r.current[mw] && !r.current[fr] && !r.current[tv]);
            c.parts[main].closed=1;r=lab_solve(&c);assert(r.current[mw] && r.current[fr] && r.current[tv]);
            c.parts[s].closed=0;r=lab_solve(&c);assert(!r.current[mw] && r.current[fr] && r.current[tv]);
            near(fabs(r.volts[fr]),220);near(fabs(r.volts[tv]),220);
            c.parts[main].closed=0;r=lab_solve(&c);assert(!r.current[fr] && !r.current[tv]);
        } else {
            int l1=part(&c,LAMP,1),l2=part(&c,LAMP,2);
            if(id==4 || id==5) {
                int s2=part(&c,SWITCH,2);
                if(id==5){c.parts[part(&c,SWITCH,3)].closed=1;assert(lab_solve(&c).lit==0);}
                c.parts[s].closed=1;LabResult r=lab_solve(&c);assert(r.current[l1] && !r.current[l2]);
                c.parts[s2].closed=1;assert(lab_solve(&c).lit==2);
                c.parts[id==4?s:part(&c,SWITCH,3)].closed=0;r=lab_solve(&c);
                assert(!r.current[l1] && r.current[l2]==(id==4));continue;
            }
            c.parts[s].closed=1;assert(lab_solve(&c).lit==2);
            if(id==8) {
                int a=part(&c,AMMETER,1);near(lab_solve(&c).amps[a],0.6);
                c.value[l1]=15;LabResult r=lab_solve(&c);near(r.amps[a],0.5);near(fabs(r.amps[l1]),0.2);
                c.parts[l1].reserved|=LAB_DETACHED;near(lab_solve(&c).amps[a],0.3);
                c.parts[l1].reserved&=~LAB_DETACHED;near(lab_solve(&c).amps[a],0.5);
            } else if(id>=6) {
                int a=part(&c,AMMETER,1),measured=id==6?l1:l2,other=id==6?l2:l1;
                near(lab_solve(&c).amps[a],0.3);c.parts[other].reserved|=LAB_DETACHED;
                near(lab_solve(&c).amps[a],0.3);c.parts[other].reserved&=~LAB_DETACHED;
                c.parts[measured].reserved|=LAB_DETACHED;LabResult r=lab_solve(&c);
                near(r.amps[a],0);assert(r.current[other]);
            } else {
                c.parts[l1].reserved|=LAB_DETACHED;assert(lab_solve(&c).lit==(id==2?0:1));
                c.parts[l1].reserved&=~LAB_DETACHED;assert(lab_solve(&c).lit==2);
                c.parts[s].closed=0;assert(!lab_solve(&c).lit);
            }
        }
    }
    assert(!board_inquiry_step(100,0) && !board_inquiry_count(100) && !board_inquiry_conclusion(100));
    puts("30 guided steps on 10 original circuits, including the 0.50/0.20/0.30 A example and AC branch independence, passed");
    return 0;
}
