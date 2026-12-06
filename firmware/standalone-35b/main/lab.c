#include <stdarg.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

#include "lvgl.h"
#include "esp_check.h"
#include "lab_workspaces.h"
#include "board_pinyin_keyboard.h"
#include "lab_circuit.h"
#include "lab_proposal.h"
#include "lab_inspect.h"
#include "native_fonts.h"
#include "web_part_assets.h"
#include "web_measurement_assets.h"
#include "web_household_assets.h"

LV_FONT_DECLARE(board_font);

enum { WIDTH=480, HEIGHT=188, PIN_OFFSET=34 };
enum { INK=0x141719, MUTED=0x62666d, PAPER=0xf4f4f5, TEAL=0x087a66,
       LIGHT=0xffdc72, RED=0xd84739, EDGE=0xe4e6e9, BLUE=0x6485ff, WHITE=0xffffff };
enum { ADD=1, REMOVE, UNDO, SAMPLE, FIT, MINUS, PLUS,
       PHYSICAL, SCHEMATIC, COMPARE, ARRANGE, SET_SLIDER, PARAMETER, CHECK_WIRING, SAVE_PARAMETER, RESET_PARAMETER,
       SERIES=20, PARALLEL, CLEAR, CANCEL, SINGLE };
static const char *const names[LAB_KIND_COUNT]={"","电池","灯泡","开关","电阻","电流表","电压表","滑动变阻器",
    "交流电源","微波炉","冰箱","电视","风扇","洗衣机"};
static const lv_img_dsc_t *const appliances[]={&web_ac,&web_microwave,&web_fridge,&web_tv,&web_fan,&web_washer};
static lv_obj_t *slider_control;
static int editing_rp;
static bool picking_parameter,replace_number,default_parameter;
static int editing_part;
static lv_obj_t *parameter_entry,*parameter_message;

static LabCircuit circuit, previous;
static LabWorkspaces spaces;
enum { MY_SPACES=200, NEW_SPACE, RENAME_SPACE, SAVE_SPACE_NAME, CLEAR_SPACE_NAME, COMPARE_SPACES,
       FIRST_SPACE=210, FIRST_COMPARE=220, PAIR_BOTH=230, PAIR_CURRENT, PAIR_OTHER };
static lv_obj_t *space_name,*space_notice;
static LabCircuit slot_previous[LAB_SPACES];
static bool slot_can_undo[LAB_SPACES];
static LabCircuit compared_model;
static int compared_slot;
static LabResult result;
static bool loaded, can_undo, removing, dragging;
static int pending_pin=-1, adding, pressed_part=-1, start_x, start_y, original_x, original_y;
static lv_obj_t *surface, *drawing, *guide, *overlay, *toolbar, *view_buttons[3];
static int view=PHYSICAL, zoom=100, center_x=240, center_y=94, gesture_pane;
static int finger_x, finger_y, pan_x, pan_y;
static bool panning;

static int clamp(int value, int lo, int hi)
{
    return value < lo ? lo : value > hi ? hi : value;
}

static void set_xy(LabPart *p, int x, int y)
{
    p->x = clamp(x, 50, WIDTH-50);
    p->y = clamp(y, 24, 480);
}

static void sample(int which)
{
    memset(&circuit, 0, sizeof(circuit));
    if (which == CLEAR) return;
    if (which == SINGLE) {
        circuit.parts[0]=(LabPart){181,88,CELL,1,0,0};
        circuit.parts[1]=(LabPart){299,88,LAMP,1,0,0};
        circuit.wires[0]=(LabWire){0,2};
        circuit.wires[1]=(LabWire){1,3};
        circuit.wire_count=2;
    } else if (which == SERIES) {
        circuit.parts[0] = (LabPart){110, 46, CELL, 1, 0, 0};
        circuit.parts[1] = (LabPart){365, 46, SWITCH, 1, 0, 0};
        circuit.parts[2] = (LabPart){110, 138, LAMP, 1, 0, 0};
        circuit.parts[3] = (LabPart){365, 138, LAMP, 2, 0, 0};
        const LabWire wires[] = {{1,2},{3,7},{6,5},{4,0}};
        memcpy(circuit.wires, wires, sizeof(wires));
        circuit.wire_count = 4;
    } else {
        circuit.parts[0] = (LabPart){240, 27, CELL, 1, 0, 0};
        circuit.parts[1] = (LabPart){112, 88, SWITCH, 1, 0, 0};
        circuit.parts[2] = (LabPart){356, 88, LAMP, 1, 0, 0};
        circuit.parts[3] = (LabPart){112, 152, SWITCH, 2, 0, 0};
        circuit.parts[4] = (LabPart){356, 152, LAMP, 2, 0, 0};
        const LabWire wires[] = {{0,2},{2,6},{3,4},{7,8},{9,5},{5,1}};
        memcpy(circuit.wires, wires, sizeof(wires));
        circuit.wire_count = 6;
    }
}

static LabResult solve(const LabCircuit *model)
{
    LabCircuit electrical=*model;
    for(int i=0;i<LAB_PARTS;i++)
        if(electrical.parts[i].kind==LAMP && (electrical.parts[i].reserved & LAB_DETACHED))
            electrical.parts[i].kind=EMPTY; // Bulb removed from its holder.
    return lab_solve(&electrical);
}

static void load_circuit(void)
{
    if (loaded) return;
    ESP_ERROR_CHECK(lab_spaces_open(&spaces,&circuit));
    loaded = true;
    result = solve(&circuit);
}

static void checkpoint(void)
{
    previous = circuit;
    can_undo = true;
}

static esp_err_t save_circuit(const LabCircuit *model)
{
    return lab_space_save(&spaces,model);
}

static void commit(void)
{
    ESP_ERROR_CHECK(save_circuit(&circuit));
    result = solve(&circuit);
}

bool lab_has_parts(void)
{
    load_circuit();
    for(int i=0;i<LAB_PARTS;i++) if(circuit.parts[i].kind) return true;
    return false;
}

static void fit_view(void)
{
    int x0=WIDTH, x1=0, y0=HEIGHT, y1=0;
    for(int i=0;i<LAB_PARTS;i++) {
        const LabPart *p=&circuit.parts[i];
        if(!p->kind) continue;
        x0=LV_MIN(x0,p->x-55);x1=LV_MAX(x1,p->x+55);
        y0=LV_MIN(y0,p->y-48);y1=LV_MAX(y1,p->y+48);
    }
    if(x1==0) {center_x=240;center_y=94;zoom=100;return;}
    center_x=(x0+x1)/2;center_y=(y0+y1)/2;
    int w=view==COMPARE?226:460, h=view==COMPARE?167:182;
    zoom=clamp(LV_MIN(w*100/(x1-x0),h*100/(y1-y0)),32,132);
    // Match the web canvas's space below a single horizontal row for part labels.
    if(view!=COMPARE && y1-y0<=100) center_y+=14;
}

static bool measurement_hint(char text[144])
{
    int ammeter=-1,voltmeter=-1,slider=-1,open_switch=-1;
    for(int i=0;i<LAB_PARTS;i++) {
        const LabPart *p=&circuit.parts[i];
        if(p->kind==AMMETER) {if(ammeter>=0) return false;ammeter=i;}
        if(p->kind==VOLTMETER) {if(voltmeter>=0) return false;voltmeter=i;}
        if(p->kind==RHEOSTAT) slider=i;
        if(p->kind==SWITCH && !p->closed) open_switch=i;
    }
    if(ammeter<0 || voltmeter<0) return false;
    double u=result.volts[voltmeter],a=result.amps[ammeter];
    if(result.volts_known[voltmeter] && result.amps_known[ammeter] && (a>1e-7 || a< -1e-7))
        snprintf(text,144,"I %.3g A    U %.3g V    U/I = %.3g Ω%s",a,u,u/a,slider>=0?"    点 Rp 调滑片":"");
    else if(open_switch>=0)
        snprintf(text,144,"先闭合 S%u，再%s读取电表。",circuit.parts[open_switch].number,
                 slider>=0?"调节 Rp 滑片，":"");
    else snprintf(text,144,"检查电表接线%s，再读取两表数值。",slider>=0?"和 Rp 滑片":"");
    return true;
}

static void refresh(const char *hint)
{
    bool active=lab_has_parts() || adding;
    if(active) {lv_obj_clear_flag(toolbar,LV_OBJ_FLAG_HIDDEN);lv_obj_clear_flag(guide,LV_OBJ_FLAG_HIDDEN);}
    else {lv_obj_add_flag(toolbar,LV_OBJ_FLAG_HIDDEN);lv_obj_add_flag(guide,LV_OBJ_FLAG_HIDDEN);}
    lv_obj_set_y(drawing,active?46:0);
    lv_obj_set_height(drawing,active?194:274);
    for(int i=0;i<3;i++) {
        bool selected=view==PHYSICAL+i;
        lv_obj_set_style_bg_color(view_buttons[i],lv_color_hex(selected?WHITE:PAPER),0);
        lv_obj_set_style_text_color(lv_obj_get_child(view_buttons[i],0),lv_color_hex(selected?INK:0x61666b),0);
    }
    if (!hint) {
        char reading[144];
        if(picking_parameter) lv_label_set_text(guide,"点选要设置参数的元件。");
        else if (adding) lv_label_set_text_fmt(guide, "点空白处放置%s", names[adding]);
        else if (removing) lv_label_set_text(guide, "点元件或导线拆除");
        else if (pending_pin >= 0) lv_label_set_text(guide, "点另一个端子完成接线");
        else if(result.shorted) lv_label_set_text(guide,"电源短路，请检查接线。");
        else if(measurement_hint(reading)) lv_label_set_text(guide,reading);
        else lv_label_set_text(guide, "点两个接线端连线，拖动元件调整位置。");
    } else lv_label_set_text(guide, hint);
    lv_obj_set_style_text_color(guide,lv_color_hex(result.shorted?RED:MUTED),0);
    lv_obj_invalidate(drawing);
}

typedef struct { int x, y; } Point;
// Six orthogonal waypoints, with up to five samples at each of four rounded bends.
typedef struct { Point p[30]; int n; } Path;

static Point pin_at(const LabCircuit *model,int pin)
{
    const LabPart *part=&model->parts[lab_pin_part(pin)];
    int side=lab_pin_side(pin);
    bool right=(side!=0) != ((part->reserved & LAB_FLIPPED)!=0);
    if(part->reserved & LAB_METER_VERTICAL)
        return (Point){part->x,part->y+(right?-PIN_OFFSET:PIN_OFFSET)};
    return (Point){part->x+(right?PIN_OFFSET:-PIN_OFFSET),part->y-(side==2?34:0)};
}

static void add_point(Path *path,int x,int y)
{
    if(path->n && path->p[path->n-1].x==x && path->p[path->n-1].y==y) return;
    path->p[path->n].x=x;
    path->p[path->n].y=y;
    path->n++;
}

static void through_lane(Path *v,Point a,Point b,int d1,int d2,int lane,int lead)
{
    v->n=0;
    add_point(v,a.x,a.y);
    add_point(v,a.x+lead*d1,a.y);
    add_point(v,a.x+lead*d1,lane);
    add_point(v,b.x+lead*d2,lane);
    add_point(v,b.x+lead*d2,b.y);
    add_point(v,b.x,b.y);
}

static int route_cost(const LabCircuit *model,const Path *path)
{
    int cost=0;
    for(int s=1;s<path->n;s++) {
        Point a=path->p[s-1],b=path->p[s];
        cost+=abs(b.x-a.x)+abs(b.y-a.y);
        for(int i=0;i<LAB_PARTS;i++) {
            LabPart p=model->parts[i];
            if(!p.kind) continue;
            int top=p.kind==LAMP || p.kind>=AMMETER?40:20;
            if(LV_MIN(a.x,b.x)<=p.x+29 && LV_MAX(a.x,b.x)>=p.x-29 &&
               LV_MIN(a.y,b.y)<=p.y+26 && LV_MAX(a.y,b.y)>=p.y-top)
                cost+=2000;
        }
    }
    return cost;
}

static int sign_of(int x) {return (x>0)-(x<0);}

static void trace(const LabCircuit *model,LabWire w,bool physical,Path *path)
{
    Point a=pin_at(model,w.a), b=pin_at(model,w.b);
    int ia=lab_pin_part(w.a),ib=lab_pin_part(w.b);
    int d1=a.x>model->parts[ia].x?1:-1,d2=b.x>model->parts[ib].x?1:-1;
    Path corners;
    corners.n=0;
    add_point(&corners,a.x,a.y);
    bool va=(model->parts[ia].reserved & LAB_METER_VERTICAL)!=0;
    bool vb=(model->parts[ib].reserved & LAB_METER_VERTICAL)!=0;
    if(va || vb) {
        Point v=va?a:b,h=va?b:a;
        int vi=va?ia:ib,hd=va?d2:d1,dy=v.y>model->parts[vi].y?1:-1;
        Path vertical={0};
        add_point(&vertical,v.x,v.y);
        if((h.y-v.y)*dy>=-6 && (v.x-h.x)*hd>=0) add_point(&vertical,v.x,h.y);
        else {
            int outer=LV_MIN(v.x,h.x)-28;
            add_point(&vertical,v.x,v.y+10*dy);add_point(&vertical,outer,v.y+10*dy);
            add_point(&vertical,outer,h.y);
        }
        add_point(&vertical,h.x,h.y);
        corners.n=0;
        for(int j=0;j<vertical.n;j++) {
            Point p=vertical.p[va?j:vertical.n-1-j];add_point(&corners,p.x,p.y);
        }
    } else if (d1==d2 && abs(a.y-b.y)<30 && ia!=ib) {
        int y=d1<0 ? LV_MIN(a.y,b.y)-48 : LV_MAX(a.y,b.y)+48;
        through_lane(&corners,a,b,d1,d2,y,14);
    } else if (d1 == d2 || d1*(b.x-a.x) >= 0) {
        int elbow = (a.x+b.x)/2;
        if (d1==d2) {
            elbow=d1>0 ? LV_MAX(a.x,b.x)+20 : LV_MIN(a.x,b.x)-20;
            // Align all external same-net leads on a common unobstructed side rail.
            int outer=elbow;bool exterior=true;
            for(int i=0;i<LAB_PARTS;i++) if(model->parts[i].kind) {
                int edge=model->parts[i].x+d1*55;
                if((edge-outer)*d1>0) outer=edge;
                if((model->parts[i].x-a.x)*d1>0 && abs(model->parts[i].y-a.y)<30) exterior=false;
                if((model->parts[i].x-b.x)*d1>0 && abs(model->parts[i].y-b.y)<30) exterior=false;
            }
            if(exterior) elbow=outer;
        }
        add_point(&corners,elbow,a.y);
        add_point(&corners,elbow,b.y);
        add_point(&corners,b.x,b.y);
    } else {
        int y = abs(a.y-b.y)<40 ? LV_MAX(a.y,b.y)+23 : (a.y+b.y)/2;
        through_lane(&corners,a,b,d1,d2,y,16);
    }
    int cost=route_cost(model,&corners);
    bool clear_facing_row=!va && !vb && cost<2000 && d1!=d2 && d1*(b.x-a.x)>0 && abs(b.y-a.y)<=18;
    if(!va && !vb && cost>=2000) {
        // A rear-facing terminal or a third component may occupy the direct route.
        Path alternative;
        for(int i=0;i<LAB_PARTS;i++) {
            LabPart p=model->parts[i];
            if(!p.kind) continue;
            int lanes[]={p.y-(p.kind==LAMP || p.kind>=AMMETER?48:28),p.y+45};
            for(int j=0;j<2;j++) {
                through_lane(&alternative,a,b,d1,d2,lanes[j],16);
                int score=route_cost(model,&alternative);
                if(score<cost) {corners=alternative;cost=score;}
            }
        }
    }
    if(!physical) {*path=corners;return;}
    path->n=0;
    add_point(path,a.x,a.y);
    if(clear_facing_row) {
        // A small height difference needs one smooth lead, not a vertical step.
        for(int t=1;t<8;t++)
            add_point(path,a.x+(b.x-a.x)*t/8,a.y+(b.y-a.y)*t*t*(24-2*t)/512);
        add_point(path,b.x,b.y);
        return;
    }
    for(int i=1;i+1<corners.n;i++) {
        Point prev=corners.p[i-1],c=corners.p[i],next=corners.p[i+1];
        int before=abs(c.x-prev.x)+abs(c.y-prev.y);
        int after=abs(next.x-c.x)+abs(next.y-c.y);
        int r=LV_MIN(22,LV_MIN(before,after)/2);
        Point in={c.x+r*sign_of(prev.x-c.x),c.y+r*sign_of(prev.y-c.y)};
        Point out={c.x+r*sign_of(next.x-c.x),c.y+r*sign_of(next.y-c.y)};
        add_point(path,in.x,in.y);
        for(int t=1;t<=5;t++) {
            int u=5-t;
            add_point(path,(u*u*in.x+2*u*t*c.x+t*t*out.x+12)/25,
                           (u*u*in.y+2*u*t*c.y+t*t*out.y+12)/25);
        }
    }
    add_point(path,b.x,b.y);
}

typedef struct { lv_draw_ctx_t *ctx; int x,y,scale; bool physical; int left,right; } Pen;

static int pane_width(void) {return view==COMPARE?WIDTH/2:WIDTH;}
static int pane_middle_y(void) {return view==COMPARE?105:92;}
static Point project(Pen pen, Point p)
{
    return (Point){pen.x+p.x*pen.scale/100,pen.y+p.y*pen.scale/100};
}

static Point world(int x,int y,int pane)
{
    int w=pane_width();
    return (Point){center_x+(x-pane*w-w/2)*100/zoom,center_y+(y-pane_middle_y())*100/zoom};
}

static void line(Pen pen, Point a, Point b, uint32_t color, int width)
{
    lv_draw_line_dsc_t d; lv_draw_line_dsc_init(&d);
    d.color=lv_color_hex(color); d.width=LV_MAX(1,width*pen.scale/100); d.round_start=1; d.round_end=1;
    a=project(pen,a);b=project(pen,b);
    lv_point_t p={a.x,a.y}, q={b.x,b.y};
    lv_draw_line(pen.ctx,&d,&p,&q);
}

static void shape(Pen pen, int x, int y, int w, int h, int radius,
                  uint32_t fill, uint32_t edge, int border)
{
    lv_draw_rect_dsc_t d; lv_draw_rect_dsc_init(&d);
    d.bg_color=lv_color_hex(fill); d.bg_opa=LV_OPA_COVER;
    d.radius=radius; d.border_color=lv_color_hex(edge); d.border_width=border;
    Point a=project(pen,(Point){x,y}),b=project(pen,(Point){x+w-1,y+h-1});
    lv_area_t rect={a.x,a.y,b.x,b.y};
    lv_draw_rect(pen.ctx,&d,&rect);
}

static void draw_text(lv_draw_ctx_t *ctx,int cx,int y,int width,const char *s,
                      const lv_font_t *font,uint32_t color)
{
    lv_draw_label_dsc_t d; lv_draw_label_dsc_init(&d);
    d.font=font; d.color=lv_color_hex(color); d.align=LV_TEXT_ALIGN_CENTER;
    lv_area_t area={cx-width/2,y,cx+(width-1)/2,y+font->line_height-1};
    lv_draw_label(ctx,&d,&area,s,NULL);
}

static void symbol(Pen pen,const LabCircuit *model,const LabResult *state,int i,
                   bool compact,int selected_pin)
{
    LabPart p=model->parts[i];
    int x=p.x,y=p.y;
    bool upright=(p.reserved & LAB_METER_VERTICAL)!=0;
    Point a={x-PIN_OFFSET,y}, b={x+PIN_OFFSET,y};
    if(upright) {a=(Point){x,y-PIN_OFFSET};b=(Point){x,y+PIN_OFFSET};}
    const int half=p.kind==LAMP ? 14 : p.kind==CELL ? 5 : 16;
    if (pen.physical) {
        const lv_img_dsc_t *asset=p.kind>=AC_SOURCE?appliances[p.kind-AC_SOURCE]:p.kind==CELL?&web_battery:p.kind==LAMP?
            (state->current[i]?&web_lamp_on:&web_lamp_off):p.kind==SWITCH?
            (p.closed?&web_switch_closed:&web_switch_open):p.kind==AMMETER?
            (upright?&web_ammeter_vertical:&web_ammeter):p.kind==VOLTMETER?&web_voltmeter:
            p.kind==RHEOSTAT?&web_rheostat:&web_resistor;
        lv_draw_img_dsc_t image; lv_draw_img_dsc_init(&image);
        image.zoom=256*pen.scale/100;
        image.pivot=upright?(lv_point_t){40,40}:(lv_point_t){36,39};
        if(p.kind==LAMP && (p.reserved & LAB_DETACHED)) image.opa=LV_OPA_50;
        Point origin=project(pen,(Point){x,y});
        lv_area_t rect={origin.x-image.pivot.x,origin.y-image.pivot.y,0,0};
        rect.x2=rect.x1+asset->header.w-1;rect.y2=rect.y1+asset->header.h-1;
        lv_draw_img(pen.ctx,&image,&rect,asset);
    } else {
      Point lead_left={x-half,y},lead_right={x+half,y};
      if(upright) {lead_left=(Point){x,y-half};lead_right=(Point){x,y+half};}
      line(pen,a,lead_left,INK,2);
      line(pen,lead_right,b,INK,2);
      if (p.kind==CELL) {
        line(pen,(Point){x-5,y-16},(Point){x-5,y+15},INK,3);
        line(pen,(Point){x+5,y-8},(Point){x+5,y+8},INK,5);
        line(pen,(Point){x-22,y-11},(Point){x-14,y-11},INK,2);
        line(pen,(Point){x-18,y-15},(Point){x-18,y-7},INK,2);
    } else if (p.kind==AC_SOURCE) {
        shape(pen,x-16,y-16,33,33,LV_RADIUS_CIRCLE,WHITE,INK,2);
        const Point wave[]={{x-11,y},{x-7,y-6},{x-4,y-6},{x+4,y+6},{x+7,y+6},{x+11,y}};
        for(unsigned j=1;j<sizeof(wave)/sizeof(wave[0]);j++) line(pen,wave[j-1],wave[j],INK,2);
    } else if (lab_is_appliance(p.kind)) {
        shape(pen,x-17,y-10,35,21,2,state->current[i]?0xd9f4ee:WHITE,INK,2);
        Point center=project(pen,(Point){x,y});
        draw_text(pen.ctx,center.x,center.y-ui_small.line_height/2,40,lab_kind_code(p.kind),&ui_small,INK);
    } else if (p.kind==LAMP) {
        shape(pen,x-15,y-15,31,31,LV_RADIUS_CIRCLE,state->current[i]?LIGHT:WHITE,INK,2);
        line(pen,(Point){x-9,y-9},(Point){x+9,y+9},INK,2);
        line(pen,(Point){x+9,y-9},(Point){x-9,y+9},INK,2);
    } else if (p.kind==SWITCH) {
        line(pen,(Point){x-16,y},(Point){x+16,p.closed?y:y-15},p.closed?TEAL:INK,4);
        shape(pen,x-19,y-3,7,7,LV_RADIUS_CIRCLE,INK,INK,0);
        shape(pen,x+13,y-3,7,7,LV_RADIUS_CIRCLE,INK,INK,0);
    } else if(p.kind==AMMETER || p.kind==VOLTMETER) {
        shape(pen,x-16,y-16,33,33,LV_RADIUS_CIRCLE,WHITE,INK,2);
        Point text=project(pen,(Point){x,y});
        draw_text(pen.ctx,text.x,text.y-ui_small.line_height/2,30,lab_kind_code(p.kind),&ui_small,INK);
        for(int side=0;side<2;side++) {
            Point pin=pin_at(model,lab_pin(i,side));
            int sx=upright?x+9:x+24*sign_of(pin.x-x);
            int sy=upright?y+24*sign_of(pin.y-y):y-8;
            line(pen,(Point){sx-3,sy},(Point){sx+3,sy},side?INK:RED,1);
            if(!side) line(pen,(Point){sx,sy-3},(Point){sx,sy+3},RED,1);
        }
    } else {
        shape(pen,x-16,y-7,33,15,0,WHITE,INK,2);
        if(p.kind==RHEOSTAT) {
            Point w=pin_at(model,lab_pin(i,2));
            int brush=x-14+model->slider[i]*28/100;
            if(p.reserved & LAB_FLIPPED) brush=2*x-brush;
            line(pen,w,(Point){brush,w.y},INK,2);line(pen,(Point){brush,w.y},(Point){brush,y-8},INK,2);
            line(pen,(Point){brush-4,y-14},(Point){brush,y-8},INK,2);
            line(pen,(Point){brush+4,y-14},(Point){brush,y-8},INK,2);
        }
      }
    }
    for (int side=0;side<lab_pin_count(p.kind);++side) {
        int pin=lab_pin(i,side);
        Point pt=pin_at(model,pin);
        if (selected_pin==pin) shape(pen,pt.x-8,pt.y-8,17,17,LV_RADIUS_CIRCLE,0xdfe9ff,BLUE,2);
        shape(pen,pt.x-4,pt.y-4,9,9,LV_RADIUS_CIRCLE,WHITE,BLUE,2);
        if(pen.scale>=85 && !compact) {
            char pin_name[20];
            snprintf(pin_name,sizeof(pin_name),"%s%u%s",lab_kind_code(p.kind),p.number,p.kind==AC_SOURCE?(side?" N":" L"):
                     p.kind==CELL || p.kind==AMMETER || p.kind==VOLTMETER?(side?"-":"+"):
                     p.kind==RHEOSTAT?(side==2?"滑":side?"b":"a"):(side?"右":"左"));
            Point text=project(pen,(Point){pt.x,pt.y-17});
            draw_text(pen.ctx,text.x,text.y,60,pin_name,&ui_small,
                      p.kind==CELL&&!side?RED:INK);
        }
    }
    char label[36];
    if(p.kind==CELL) snprintf(label,sizeof(label),"电池");
    else if(p.kind==AC_SOURCE) snprintf(label,sizeof(label),"交流 %.3g V",(double)lab_value(model,i));
    else if(lab_is_appliance(p.kind)) snprintf(label,sizeof(label),"%s · %s",names[p.kind],
        state->overvoltage[i]?"过压断开":!state->current[i]?"关":fabsf(state->volts[i])<110?"欠压":"开");
    else if(p.kind==LAMP) snprintf(label,sizeof(label),"L%u · %s",p.number,(p.reserved&LAB_DETACHED)?"取下":(state->current[i]?"亮":"灭"));
    else if(p.kind==SWITCH) snprintf(label,sizeof(label),"S%u · %s",p.number,p.closed?"闭合":"断开");
    else if(p.kind==RHEOSTAT) snprintf(label,sizeof(label),"Rp%u · %u%%",p.number,model->slider[i]);
    else if(p.kind==AMMETER || p.kind==VOLTMETER) {
        bool ammeter=p.kind==AMMETER,known=ammeter?state->amps_known[i]:state->volts_known[i];
        double reading=ammeter?state->amps[i]:state->volts[i];
        if(known) snprintf(label,sizeof(label),"%s%u · %.3g %s",lab_kind_code(p.kind),p.number,
                          state->ac?fabs(reading):reading,ammeter?"A":"V");
        else snprintf(label,sizeof(label),"%s%u · --",lab_kind_code(p.kind),p.number);
    } else snprintf(label,sizeof(label),"R%u · %.3g Ω",p.number,(double)lab_value(model,i));
    if(state->ac && (compact || pen.scale<85) && (p.kind==SWITCH || p.kind==AC_SOURCE || lab_is_appliance(p.kind))) {
        bool left=p.kind==SWITCH;
        if(pen.right-pen.left<270) {
            if(left) snprintf(label,sizeof(label),"S%u",p.number);
            else if(p.kind==AC_SOURCE) snprintf(label,sizeof(label),"%.3g V",(double)lab_value(model,i));
            else snprintf(label,sizeof(label),"%s",names[p.kind]);
        }
        lv_point_t size;lv_txt_get_size(&size,label,&ui_small,0,0,240,LV_TEXT_FLAG_NONE);
        Point rail=project(pen,(Point){x+(left?-56:56),y});
        int half=(size.x+2)/2,center=rail.x+(left?-1:1)*(half+6);
        center=clamp(center,pen.left+half+2,pen.right-half-2);
        draw_text(pen.ctx,center,rail.y-ui_small.line_height/2,size.x+2,label,&ui_small,INK);
        return;
    }
    int lx=x,ly=y+(compact || pen.scale<85?13:27);
    if(p.kind==VOLTMETER) ly=y-43;
    if(upright) {lx=x-67;ly=y-10;}
    if(p.kind==LAMP) for(int j=0;j<LAB_PARTS;j++) if(j!=i && model->parts[j].kind &&
        abs(model->parts[j].x-x)<46 && model->parts[j].y>y && model->parts[j].y-y<80) {lx+=55;break;}
    Point bottom=project(pen,(Point){lx,ly});
    draw_text(pen.ctx,bottom.x,bottom.y,90,label,&ui_small,INK);
}

static void ordered_path(const LabCircuit *model,const LabResult *state,int direction[LAB_WIRES])
{
    for(int i=0;i<model->wire_count;i++) {
        float amps=state->wire_amps[i];
        direction[i]=state->wire_known[i] ? (amps>1e-7f)-(amps<-1e-7f) : 0;
        if(direction[i] && state->ac) direction[i]=2;
    }
}

static Point along(Point a,Point b,int distance,int length)
{
    return (Point){a.x+(b.x-a.x)*distance/length,a.y+(b.y-a.y)*distance/length};
}

static int segment_length(Point a,Point b)
{
    int dx=abs(a.x-b.x),dy=abs(a.y-b.y);
    return LV_MAX(dx,dy)+LV_MIN(dx,dy)*2/5;
}

static void draw_wire(Pen pen, const Path *path, int direction)
{
    if(pen.physical) {
        for(int j=1;j<path->n;j++)
            line(pen,path->p[j-1],path->p[j],WHITE,5);
    }
    int travelled=0;
    for(int j=1;j<path->n;j++) {
        Point a=path->p[j-1],b=path->p[j];
        line(pen,a,b,direction?TEAL:0x626974,pen.physical?3:2);
        int len=segment_length(a,b);
        if(direction && pen.physical && len) {
            // The original physical view overlays a 4/12 mint dash on energized leads.
            for(int t=0;t<len;) {
                int phase=(travelled+t)%16;
                int step=LV_MIN(len-t,(phase<4?4:16)-phase);
                if(phase<4) line(pen,along(a,b,t,len),along(a,b,t+step,len),0x6ee7d2,2);
                t+=step;
            }
        }
        travelled+=len;
    }
    if((direction==1 || direction==-1) && travelled>30) {
        int half=travelled/2;
        for(int j=1;j<path->n;j++) {
            Point a=path->p[j-1],b=path->p[j];
            int len=segment_length(a,b);
            if(!len) continue;
            if(half>len) {half-=len;continue;}
            Point mid=along(a,b,half,len);
            int dx=(b.x-a.x)*direction,dy=(b.y-a.y)*direction;
            line(pen,(Point){mid.x+(-7*dx-4*dy)/len,mid.y+(-7*dy+4*dx)/len},mid,TEAL,2);
            line(pen,(Point){mid.x+(-7*dx+4*dy)/len,mid.y+(-7*dy-4*dx)/len},mid,TEAL,2);
            break;
        }
    }
}

static void draw_scene(Pen pen,const LabCircuit *model,const LabResult *state,
                       const int direction[LAB_WIRES],bool compact,int selected_pin)
{
    for(int i=0;i<model->wire_count;i++) {
        Path path;
        trace(model,model->wires[i],pen.physical,&path);
        draw_wire(pen,&path,direction[i]);
    }
    for(int i=0;i<LAB_PARTS;++i) if(model->parts[i].kind)
        symbol(pen,model,state,i,compact,selected_pin);
}

static void draw(lv_event_t *event)
{
    lv_area_t area; lv_obj_get_coords(drawing,&area);
    lv_draw_ctx_t *ctx=lv_event_get_draw_ctx(event);
    const lv_area_t *clip=ctx->clip_area;
    lv_draw_rect_dsc_t dot;lv_draw_rect_dsc_init(&dot);
    dot.bg_color=lv_color_hex(0xdce8fc);dot.bg_opa=LV_OPA_COVER;
    for(int y=area.y1+4;y<=area.y2;y+=19) {
        if(y<clip->y1 || y>clip->y2) continue;
        for(int x=area.x1+12;x<=area.x2;x+=19) {
            if(x<clip->x1 || x>clip->x2) continue;
            lv_area_t pixel={x,y,x,y};lv_draw_rect(ctx,&dot,&pixel);
        }
    }
    if(!lab_has_parts() && !adding) {
        draw_text(ctx,area.x1+240,area.y1+128,300,"电路画布",&ui_heading,INK);
        draw_text(ctx,area.x1+240,area.y1+168,472,"点「画布工具」添加元件，或点「AI 对话」描述电路。",&ui_small,MUTED);
        return;
    }
    int w=pane_width(), n=view==COMPARE?2:1;
    int direction[LAB_WIRES]={0};
    ordered_path(&circuit,&result,direction);
    for(int pane=0;pane<n;pane++) {
        lv_area_t viewport={area.x1+w*pane,area.y1,area.x1+w*(pane+1)-1,area.y2},visible;
        if(!_lv_area_intersect(&visible,&viewport,clip)) continue;
        ctx->clip_area=&visible;
        bool physical=view==COMPARE?pane==0:view==PHYSICAL;
        Pen pen={ctx,viewport.x1+w/2-center_x*zoom/100,
                 area.y1+pane_middle_y()-center_y*zoom/100,zoom,physical,viewport.x1,viewport.x2};
        draw_scene(pen,&circuit,&result,direction,view==COMPARE,pending_pin);
        if(view==COMPARE) {
            draw_text(ctx,viewport.x1+w/2,area.y1,140,physical?"实物图":"电路图",&ui_small,MUTED);
            if(pane==1) {lv_area_t divider={viewport.x1,area.y1,viewport.x1,area.y2};
                lv_draw_rect(ctx,&dot,&divider);}
        }
        ctx->clip_area=clip;
    }
}

static void remove_wire(int w)
{
    --circuit.wire_count;
    circuit.wires[w]=circuit.wires[circuit.wire_count];
}

static int body_at(int x, int y)
{
    for (int i=LAB_PARTS-1;i>=0;--i) {
        LabPart p=circuit.parts[i];
        int top=(p.kind==LAMP || p.kind>=AMMETER) && view!=SCHEMATIC?38:20;
        if (p.kind && abs(p.x-x)<=22 && y>=p.y-top && y<=p.y+30) return i;
    }
    return -1;
}

static int terminal_at(int x,int y)
{
    int best=17*17, winner=-1;
    for (int i=0;i<LAB_PINS;++i) {
        if (!lab_valid_pin(&circuit,i)) continue;
        Point p=pin_at(&circuit,i);
        int d=(p.x-x)*(p.x-x)+(p.y-y)*(p.y-y);
        if(d<best) {best=d; winner=i;}
    }
    return winner;
}

static int wire_at(int x, int y)
{
    int winner=-1, best=13*13;
    bool physical=view==PHYSICAL || (view==COMPARE && gesture_pane==0);
    for (int w=0; w<circuit.wire_count; ++w) {
        Path path;
        trace(&circuit,circuit.wires[w],physical,&path);
        for(int j=1;j<path.n;++j) {
            Point a=path.p[j-1],b=path.p[j];
            int vx=b.x-a.x,vy=b.y-a.y,len2=vx*vx+vy*vy;
            if(!len2) continue;
            int t=clamp((x-a.x)*vx+(y-a.y)*vy,0,len2);
            int dx=x-a.x-vx*t/len2,dy=y-a.y-vy*t/len2;
            if (dx*dx+dy*dy<best) {best=dx*dx+dy*dy; winner=w;}
        }
    }
    return winner;
}

static bool occupied(int x,int y,int except)
{
    for (int i=0;i<LAB_PARTS;++i)
        if (i!=except && circuit.parts[i].kind && abs(circuit.parts[i].x-x)<80 &&
            abs(circuit.parts[i].y-y)<44) return true;
    return false;
}

static const char *place(int x,int y)
{
    int slot=-1;
    bool used[LAB_PARTS+2]={0};
    for (int i=0;i<LAB_PARTS;++i) {
        LabPart p=circuit.parts[i];
        if (!p.kind && slot<0) slot=i;
        if (lab_is_source(adding) && lab_is_source(p.kind)) {adding=0; return "每张画布可放一个电源";}
        if (p.kind==adding) {
            if (p.number<=LAB_PARTS) used[p.number]=true;
        }
    }
    if (slot<0) {adding=0; return "元件已满，请先拆除";}
    LabPart p={.kind=adding, .number=1};
    while (used[p.number]) ++p.number;
    set_xy(&p,x,y);
    if (occupied(p.x,p.y,-1)) return "这里太挤，请点空白处";
    checkpoint();
    circuit.parts[slot]=p;
    circuit.value[slot]=0;circuit.slider[slot]=p.kind==RHEOSTAT?50:0;
    adding=0;
    commit();
    return NULL;
}

static void edit_slider(int part);
static void edit_parameter(int part);

static const char *tap(int x,int y)
{
    if (adding) return place(x,y);
    int part=body_at(x,y), pin=terminal_at(x,y);
    if(picking_parameter) {
        if(part<0 && pin>=0) part=lab_pin_part(pin);
        if(part<0) return "点选要设置参数的元件。";
        if(!lab_parameter(circuit.parts[part].kind).name) return "点选电源、电阻、灯泡、变阻器或电表。";
        picking_parameter=false;edit_parameter(part);return NULL;
    }
    if (removing) {
        if (part>=0) {
            checkpoint();
            for (int w=circuit.wire_count-1;w>=0;--w)
                if (lab_pin_part(circuit.wires[w].a)==part || lab_pin_part(circuit.wires[w].b)==part) remove_wire(w);
            circuit.parts[part]=(LabPart){0};
            circuit.slider[part]=0;circuit.value[part]=0;
        } else {
            int w=wire_at(x,y);
            if (w<0) return "点元件中央或导线拆除";
            checkpoint(); remove_wire(w);
        }
        removing=false; commit(); return NULL;
    }
    if(pin>=0) {
        if(pending_pin<0) {pending_pin=pin;return NULL;}
        int first=pending_pin; pending_pin=-1;
        if(first==pin) return "已取消接线";
        for(int w=0;w<circuit.wire_count;++w) {
            LabWire wire=circuit.wires[w];
            if ((wire.a==first && wire.b==pin)||(wire.b==first && wire.a==pin)) return "这两个端子已经相连";
        }
        if(circuit.wire_count==LAB_WIRES) return "导线已满，请先拆除";
        checkpoint(); circuit.wires[circuit.wire_count++]=(LabWire){first,pin};
        commit(); return NULL;
    }
    pending_pin=-1;
    if (part>=0 && circuit.parts[part].kind==SWITCH) {
        checkpoint(); circuit.parts[part].closed^=1; commit();
    } else if(part>=0 && circuit.parts[part].kind==LAMP) {
        checkpoint();circuit.parts[part].reserved^=LAB_DETACHED;commit();
        return (circuit.parts[part].reserved&LAB_DETACHED)?"灯泡已取下。再次轻点可装回。":"灯泡已装回。";
    } else if(part>=0 && circuit.parts[part].kind==RHEOSTAT) {
        edit_slider(part);
    }
    return NULL;
}

static void input(lv_event_t *event)
{
    lv_event_code_t code=lv_event_get_code(event);
    if (code!=LV_EVENT_PRESSED && code!=LV_EVENT_PRESSING && code!=LV_EVENT_RELEASED) return;
    lv_point_t point; lv_indev_get_point(lv_indev_get_act(),&point);
    lv_area_t area; lv_obj_get_coords(drawing,&area);
    int sx=point.x-area.x1,sy=point.y-area.y1;
    if(!lab_has_parts() && !adding) return;
    if(code==LV_EVENT_PRESSED) gesture_pane=view==COMPARE && sx>=WIDTH/2?1:0;
    Point pos=world(sx,sy,gesture_pane);
    int x=pos.x,y=pos.y;
    if (code==LV_EVENT_PRESSED) {
        start_x=x;start_y=y;dragging=false;panning=false;
        finger_x=sx;finger_y=sy;pan_x=center_x;pan_y=center_y;
        pressed_part=!adding && !removing && !picking_parameter && terminal_at(x,y)<0 ? body_at(x,y) : -1;
        if(pressed_part>=0) {original_x=circuit.parts[pressed_part].x;original_y=circuit.parts[pressed_part].y;}
    } else if (code==LV_EVENT_PRESSING && pressed_part>=0) {
        if (!dragging && abs(sx-finger_x)+abs(sy-finger_y)>=8) {
            checkpoint(); dragging=true; pending_pin=-1;
        }
        if (dragging) {
            set_xy(&circuit.parts[pressed_part],original_x+x-start_x,original_y+y-start_y);
            lv_obj_invalidate(drawing);
        }
    } else if(code==LV_EVENT_PRESSING && !adding && !removing && !picking_parameter && pending_pin<0 &&
              terminal_at(start_x,start_y)<0 && abs(sx-finger_x)+abs(sy-finger_y)>=8) {
        panning=true;
        center_x=clamp(pan_x-(sx-finger_x)*100/zoom,-180,WIDTH+180);
        center_y=clamp(pan_y-(sy-finger_y)*100/zoom,-100,520);
        lv_obj_invalidate(drawing);
    } else if (code==LV_EVENT_RELEASED) {
        const char *hint=NULL;
        if (dragging) {
            LabPart p=circuit.parts[pressed_part];
            if(occupied(p.x,p.y,pressed_part)) {
                set_xy(&circuit.parts[pressed_part],original_x,original_y);
                hint="位置重叠，请换个位置";
            } else commit();
        } else if(!panning) hint=tap(x,y);
        dragging=false;panning=false;pressed_part=-1;refresh(hint);
    }
}

static lv_obj_t *panel(lv_obj_t *parent,int x,int y,int w,int h,uint32_t bg)
{
    lv_obj_t *obj=lv_obj_create(parent);
    lv_obj_remove_style_all(obj);
    lv_obj_set_pos(obj,x,y); lv_obj_set_size(obj,w,h);
    lv_obj_clear_flag(obj,LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_set_style_bg_color(obj,lv_color_hex(bg),0);
    lv_obj_set_style_bg_opa(obj,LV_OPA_COVER,0);
    lv_obj_set_style_text_font(obj,&board_font,0);
    return obj;
}

static lv_obj_t *text_at(lv_obj_t *parent,int x,int y,const char *s)
{
    lv_obj_t *obj=lv_label_create(parent);
    lv_label_set_text(obj,s); lv_obj_set_pos(obj,x,y);
    lv_obj_set_style_text_color(obj,lv_color_hex(INK),0);
    lv_obj_set_style_text_font(obj,&ui_small,0);
    return obj;
}

static void action(lv_event_t *event);

typedef struct {
    LabCircuit model;
    LabResult state;
    int direction[LAB_WIRES];
    int x0,x1,y0,y1;
    bool physical;
} ProposalPreview;

static void preview_event(lv_event_t *event)
{
    ProposalPreview *preview=lv_event_get_user_data(event);
    lv_event_code_t code=lv_event_get_code(event);
    if(code==LV_EVENT_DELETE) {lv_mem_free(preview);return;}
    if(code==LV_EVENT_VALUE_CHANGED) {
        preview->physical=*(const bool *)lv_event_get_param(event);
        lv_obj_invalidate(lv_event_get_target(event));return;
    }
    if(code!=LV_EVENT_DRAW_MAIN) return;
    lv_area_t area,clip;
    lv_obj_get_coords(lv_event_get_target(event),&area);
    lv_draw_ctx_t *ctx=lv_event_get_draw_ctx(event);
    const lv_area_t *original=ctx->clip_area;
    if(!_lv_area_intersect(&clip,&area,original)) return;
    int width=lv_area_get_width(&area),height=lv_area_get_height(&area);
    int scale=clamp(LV_MIN((width-10)*100/(preview->x1-preview->x0),
                           (height-10)*100/(preview->y1-preview->y0)),1,160);
    Pen pen={ctx,area.x1+width/2-(preview->x0+preview->x1)*scale/200,
             area.y1+height/2-(preview->y0+preview->y1)*scale/200,scale,preview->physical,area.x1,area.x2};
    ctx->clip_area=&clip;
    draw_scene(pen,&preview->model,&preview->state,preview->direction,true,-1);
    ctx->clip_area=original;
}

lv_obj_t *lab_preview_graph(lv_obj_t *parent,int x,int y,int w,int h,const LabCircuit *model)
{
    ProposalPreview *preview=lv_mem_alloc(sizeof(*preview));
    ESP_ERROR_CHECK(preview?ESP_OK:ESP_ERR_NO_MEM);
    memset(preview,0,sizeof(*preview));
    preview->model=*model;preview->state=lab_solve(model);preview->physical=true;
    preview->x0=WIDTH;preview->y0=HEIGHT;
    for(int i=0;i<LAB_PARTS;i++) if(model->parts[i].kind) {
        const LabPart *p=&model->parts[i];
        preview->x0=LV_MIN(preview->x0,p->x-56);preview->x1=LV_MAX(preview->x1,p->x+56);
        preview->y0=LV_MIN(preview->y0,p->y-48);preview->y1=LV_MAX(preview->y1,p->y+54);
    }
    ordered_path(model,&preview->state,preview->direction);
    lv_obj_t *object=panel(parent,x,y,w,h,WHITE);
    lv_obj_clear_flag(object,LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(object,preview_event,LV_EVENT_ALL,preview);
    return object;
}

static void change_preview_mode(lv_event_t *event)
{
    lv_obj_t *modes=lv_event_get_target(event);
    uint16_t selected=lv_btnmatrix_get_selected_btn(modes);
    if(selected>1) return;
    bool physical=selected==0;
    lv_event_send(lv_event_get_user_data(event),LV_EVENT_VALUE_CHANGED,&physical);
}

void lab_preview_modes(lv_obj_t *parent,int x,int y,int w,int h,lv_obj_t *graph)
{
    static const char *labels[]={"实物图","电路图",""};
    lv_obj_t *modes=lv_btnmatrix_create(parent);
    lv_obj_set_pos(modes,x,y);lv_obj_set_size(modes,w,h);
    lv_btnmatrix_set_map(modes,labels);
    lv_btnmatrix_set_btn_ctrl_all(modes,LV_BTNMATRIX_CTRL_CHECKABLE);
    lv_btnmatrix_set_one_checked(modes,true);lv_btnmatrix_set_btn_ctrl(modes,0,LV_BTNMATRIX_CTRL_CHECKED);
    lv_obj_set_style_pad_all(modes,2,0);lv_obj_set_style_pad_column(modes,2,0);
    lv_obj_set_style_radius(modes,7,0);lv_obj_set_style_bg_color(modes,lv_color_hex(PAPER),0);
    lv_obj_set_style_text_font(modes,&ui_small,LV_PART_ITEMS);
    lv_obj_set_style_radius(modes,6,LV_PART_ITEMS);lv_obj_set_style_shadow_width(modes,0,LV_PART_ITEMS);
    lv_obj_set_style_bg_color(modes,lv_color_hex(PAPER),LV_PART_ITEMS);
    lv_obj_set_style_bg_color(modes,lv_color_hex(WHITE),LV_PART_ITEMS|LV_STATE_CHECKED);
    lv_obj_set_style_text_color(modes,lv_color_hex(MUTED),LV_PART_ITEMS);
    lv_obj_set_style_text_color(modes,lv_color_hex(INK),LV_PART_ITEMS|LV_STATE_CHECKED);
    lv_obj_add_event_cb(modes,change_preview_mode,LV_EVENT_VALUE_CHANGED,graph);
}

bool lab_apply_proposal(const LabCircuit *model,char error[192])
{
    if(!lab_validate_proposal(model,error)) return false;
    for(int i=0;i<LAB_PARTS;i++) if(model->parts[i].kind) {
        LabPart p=model->parts[i];
        if(p.x<50 || p.x>WIDTH-50 || p.y<24 || p.y>HEIGHT-13-board_font.line_height) {
            snprintf(error,192,"生成的元件超出画布");return false;
        }
    }
    load_circuit();
    if(!memcmp(&circuit,model,sizeof(circuit))) return true;
    if(save_circuit(model)!=ESP_OK) {snprintf(error,192,"未能保存方案，原画布已保留");return false;}
    checkpoint();
    circuit=*model;result=solve(&circuit);
    pending_pin=pressed_part=-1;adding=0;removing=dragging=panning=picking_parameter=false;
    fit_view();
    if(surface) {
        if(overlay) {lv_obj_del(overlay);overlay=NULL;}
        refresh("已应用 AI 方案，可在画布工具中撤销。");
    }
    return true;
}

static bool undo_change(void)
{
    if(!can_undo || save_circuit(&previous)!=ESP_OK) return false;
    circuit=previous;result=solve(&circuit);can_undo=false;
    return true;
}

static lv_obj_t *button(lv_obj_t *parent,int x,int y,int w,int h,
                        int id,const char *s,uint32_t bg)
{
    lv_obj_t *obj=lv_btn_create(parent);
    lv_obj_remove_style_all(obj);
    lv_obj_set_pos(obj,x,y);lv_obj_set_size(obj,w,h);
    lv_obj_set_style_radius(obj,7,0);
    lv_obj_set_style_bg_color(obj,lv_color_hex(bg),0);
    lv_obj_set_style_bg_opa(obj,LV_OPA_COVER,0);
    lv_obj_set_style_border_color(obj,lv_color_hex(EDGE),0);
    lv_obj_set_style_border_width(obj,1,0);
    lv_obj_set_style_bg_color(obj,lv_color_hex(0xe8efff),LV_STATE_PRESSED);
    lv_obj_t *label=lv_label_create(obj);
    lv_obj_set_style_text_font(label,&ui_small,0);
    lv_obj_set_style_text_color(label,lv_color_hex(INK),0);
    lv_label_set_text(label,s); lv_obj_center(label);
    lv_obj_add_event_cb(obj,action,LV_EVENT_CLICKED,(void *)(intptr_t)id);
    return obj;
}

static void slider_changed(lv_event_t *event)
{
    lv_obj_t *label=lv_event_get_user_data(event);
    int setting=lv_slider_get_value(lv_event_get_target(event));
    char value[96];
    snprintf(value,sizeof(value),"滑片 %d%%    a 到滑片 %.3g Ω",setting,(double)lab_value(&circuit,editing_rp)*setting/100.0);
    lv_label_set_text(label,value);
}

static void edit_slider(int part)
{
    editing_rp=part;
    overlay=panel(surface,0,0,480,274,WHITE);
    char title[62];snprintf(title,sizeof(title),"Rp%u  滑动变阻器",circuit.parts[part].number);
    text_at(overlay,24,18,title);
    lv_obj_t *value=text_at(overlay,24,60,"");
    slider_control=lv_slider_create(overlay);
    lv_obj_set_pos(slider_control,44,116);lv_obj_set_size(slider_control,392,18);
    lv_obj_set_ext_click_area(slider_control,16);
    lv_slider_set_range(slider_control,0,100);
    lv_slider_set_value(slider_control,circuit.slider[part],LV_ANIM_OFF);
    lv_obj_add_event_cb(slider_control,slider_changed,LV_EVENT_VALUE_CHANGED,value);
    lv_event_send(slider_control,LV_EVENT_VALUE_CHANGED,NULL);
    text_at(overlay,29,151,"a · 0%");text_at(overlay,386,151,"b · 100%");
    button(overlay,20,207,116,48,CANCEL,"取消",WHITE);
    button(overlay,332,207,128,48,SET_SLIDER,"应用",WHITE);
}

static void show_parameter_value(bool use_default)
{
    LabCircuit displayed=circuit;
    if(use_default) displayed.value[editing_part]=0;
    default_parameter=displayed.value[editing_part]==0;
    char value[32];
    if(default_parameter && displayed.parts[editing_part].kind==VOLTMETER) snprintf(value,sizeof(value),"∞");
    else snprintf(value,sizeof(value),"%.7g",(double)lab_value(&displayed,editing_part));
    lv_textarea_set_text(parameter_entry,value);
    replace_number=true;
}

static void number_key(lv_event_t *event)
{
    lv_obj_t *keys=lv_event_get_target(event);
    uint16_t id=lv_btnmatrix_get_selected_btn(keys);
    if(id==LV_BTNMATRIX_BTN_NONE) return;
    const char *key=lv_btnmatrix_get_btn_text(keys,id);
    if(replace_number) lv_textarea_set_text(parameter_entry,"");
    replace_number=false;default_parameter=false;
    lv_label_set_text(parameter_message,"");
    if(!strcmp(key,"退格")) lv_textarea_del_char(parameter_entry);
    else if(strcmp(key,".") || !strchr(lv_textarea_get_text(parameter_entry),'.'))
        lv_textarea_add_text(parameter_entry,key);
}

static void edit_parameter(int part)
{
    static const char *keys[]={"1","2","3","\n","4","5","6","\n","7","8","9","\n",".","0","退格",""};
    int kind=circuit.parts[part].kind;
    LabParameter field=lab_parameter(kind);editing_part=part;
    overlay=panel(surface,0,0,480,274,WHITE);
    char title[80];snprintf(title,sizeof(title),"%s%u  %s（%s）",lab_kind_code(kind),circuit.parts[part].number,field.name,field.unit);
    text_at(overlay,14,11,title);
    parameter_entry=lv_textarea_create(overlay);
    lv_obj_set_pos(parameter_entry,14,47);lv_obj_set_size(parameter_entry,218,52);
    lv_obj_set_style_text_font(parameter_entry,&board_font,0);
    lv_textarea_set_one_line(parameter_entry,true);lv_textarea_set_max_length(parameter_entry,12);
    lv_obj_clear_flag(parameter_entry,LV_OBJ_FLAG_CLICKABLE);
    show_parameter_value(false);
    char range[80];snprintf(range,sizeof(range),"范围  %.4g 至 %.7g %s",(double)field.min,(double)field.max,field.unit);
    text_at(overlay,16,109,range);
    button(overlay,15,138,116,40,RESET_PARAMETER,"恢复默认",WHITE);
    if(kind==VOLTMETER || kind==AMMETER) text_at(overlay,138,150,kind==VOLTMETER?"理想 ∞ Ω":"理想 0 Ω");
    lv_obj_t *grid=lv_btnmatrix_create(overlay);lv_btnmatrix_set_map(grid,keys);
    lv_obj_set_pos(grid,246,7);lv_obj_set_size(grid,226,201);
    lv_obj_set_style_text_font(grid,&ui_small,LV_PART_ITEMS);
    lv_obj_add_event_cb(grid,number_key,LV_EVENT_VALUE_CHANGED,NULL);
    parameter_message=text_at(overlay,15,188,"");
    lv_obj_set_style_text_color(parameter_message,lv_color_hex(RED),0);
    button(overlay,14,219,110,47,CANCEL,"取消",WHITE);
    button(overlay,342,219,130,47,SAVE_PARAMETER,"应用",WHITE);
}

static bool save_parameter(void)
{
    float value=0;
    if(!default_parameter) {
        const char *text=lv_textarea_get_text(parameter_entry);char *end;
        double parsed=strtod(text,&end);
        if(end==text || *end || !lab_parameter_in_range(circuit.parts[editing_part].kind,parsed)) {
            lv_label_set_text(parameter_message,"请输入范围内的数值。");return false;
        }
        value=(float)parsed;
    }
    if(circuit.value[editing_part]!=value) {
        LabCircuit updated=circuit;updated.value[editing_part]=value;
        if(save_circuit(&updated)!=ESP_OK) {lv_label_set_text(parameter_message,"保存失败，请重试。");return false;}
        checkpoint();circuit=updated;result=solve(&circuit);
    }
    return true;
}

static void append(char **out,size_t *remaining,const char *format,...);

static void show_checks(void)
{
    LabWiring check=lab_inspect_wiring(&circuit,&result);
    static const char *const states[]={"画布中还没有电源。","电源两极已短接。请检查跨接导线和电流表的位置。",
        "开关断开，当前没有形成电源回路。","电源两极之间尚无闭合通路。","电源回路已闭合。"};
    char report[1360],*at=report;size_t left=sizeof(report);report[0]=0;
    append(&at,&left,"%s",states[check.status]);
    for(int i=0;i<LAB_PARTS;i++) {
        LabPart p=circuit.parts[i];if(!p.kind) continue;
        int used=0;
        for(int t=0;t<lab_pin_count(p.kind);t++) used+=check.connected[lab_pin(i,t)];
        if(used<2) append(&at,&left,"\n%s%u  %s",lab_kind_code(p.kind),p.number,used?"只接了一个端子":"尚未接线");
        else if(p.kind==SWITCH) append(&at,&left,"\nS%u  %s",p.number,p.closed?"闭合":"断开");
        else if((p.kind==AMMETER || p.kind==VOLTMETER) && check.status!=LAB_SHORTED) {
            bool a=p.kind==AMMETER,known=a?result.amps_known[i]:result.volts_known[i];
            if(known) append(&at,&left,"\n%s%u  %.4g %s",lab_kind_code(p.kind),p.number,(double)(a?result.amps[i]:result.volts[i]),a?"A":"V");
            else append(&at,&left,"\n%s%u  当前接线无法确定读数",lab_kind_code(p.kind),p.number);
        } else if(p.kind==LAMP) append(&at,&left,"\nL%u  %s",p.number,
                                         (p.reserved&LAB_DETACHED)?"已取下":result.current[i]?"亮":"灭");
    }
    overlay=panel(surface,0,0,480,274,WHITE);
    text_at(overlay,15,10,"检查接线");
    lv_obj_t *scroll=panel(overlay,14,42,452,166,WHITE);
    lv_obj_add_flag(scroll,LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_t *label=text_at(scroll,2,0,report);lv_obj_set_width(label,438);
    lv_label_set_long_mode(label,LV_LABEL_LONG_WRAP);
    lv_obj_set_style_text_line_space(label,5,0);
    button(overlay,339,217,128,47,CANCEL,"返回画布",WHITE);
}

static void workspace_list(void)
{
    overlay=panel(surface,0,0,480,274,WHITE);
    text_at(overlay,14,11,"我的画布");
    for(int i=0;i<spaces.count;i++) {
        char title[80];
        snprintf(title,sizeof(title),"%s%s",i==spaces.active?"当前 · ":"",spaces.names[i]);
        lv_obj_t *tile=button(overlay,14+230*(i%2),47+57*(i/2),220,49,FIRST_SPACE+i,title,
                              i==spaces.active?0xeaf0ff:WHITE);
        lv_obj_t *name=lv_obj_get_child(tile,0);
        lv_obj_set_width(name,202);lv_label_set_long_mode(name,LV_LABEL_LONG_DOT);
        lv_obj_set_style_text_align(name,LV_TEXT_ALIGN_CENTER,0);
    }
    space_notice=text_at(overlay,16,171,"");
    if(spaces.count==LAB_SPACES) lv_label_set_text(space_notice,"四张画布已全部建立。");
    else button(overlay,10,211,113,48,NEW_SPACE,"+ 新建画布",WHITE);
    button(overlay,128,211,109,48,RENAME_SPACE,"重命名",WHITE);
    button(overlay,242,211,111,48,COMPARE_SPACES,"对比实验",WHITE);
    button(overlay,358,211,112,48,CANCEL,"返回画布",WHITE);
}

static void compare_picker(void)
{
    overlay=panel(surface,0,0,480,274,WHITE);
    text_at(overlay,14,12,"选择一张画布与当前画布对比");
    space_notice=text_at(overlay,14,51,spaces.count<2?"先新建另一张画布，再进行对比。":"");
    int j=0;
    for(int i=0;i<spaces.count;i++) if(i!=spaces.active) {
        lv_obj_t *tile=button(overlay,14+230*(j%2),65+57*(j/2),220,49,FIRST_COMPARE+i,spaces.names[i],WHITE);
        lv_obj_t *name=lv_obj_get_child(tile,0);lv_obj_set_width(name,202);
        lv_label_set_long_mode(name,LV_LABEL_LONG_DOT);lv_obj_set_style_text_align(name,LV_TEXT_ALIGN_CENTER,0);j++;
    }
    button(overlay,334,214,130,46,MY_SPACES,"我的画布",WHITE);
}

static void comparison_pane(int x,int width,int slot,const LabCircuit *model,bool single)
{
    char title[82];snprintf(title,sizeof(title),"%s · %s",slot==spaces.active?"当前":"对照",spaces.names[slot]);
    lv_obj_t *label=text_at(overlay,x+5,8,title);
    lv_obj_set_width(label,width-10);lv_label_set_long_mode(label,LV_LABEL_LONG_DOT);
    int parts=0,supply=-1;
    for(int i=0;i<LAB_PARTS;i++) if(model->parts[i].kind) {
        parts++;if(model->parts[i].kind==CELL || model->parts[i].kind==AC_SOURCE) supply=i;
    }
    if(parts) lab_preview_graph(overlay,x+2,35,width-4,139,model);
    else text_at(overlay,x+width/2-30,95,"空白画布");
    char metric[110];LabResult reading=solve(model);
    if(reading.shorted) snprintf(metric,sizeof(metric),"电源短路");
    else if(supply>=0 && reading.amps_known[supply])
        snprintf(metric,sizeof(metric),"电源电流  %.3g A",fabs((double)reading.amps[supply]));
    else snprintf(metric,sizeof(metric),"%d 个元件 · %d 根导线",parts,model->wire_count);
    text_at(overlay,x+5,single?176:181,metric);
}

static void comparison_view(int mode)
{
    overlay=panel(surface,0,0,480,274,WHITE);
    if(mode==PAIR_BOTH) {
        comparison_pane(8,228,spaces.active,&circuit,false);
        panel(overlay,239,6,1,196,EDGE);
        comparison_pane(245,228,compared_slot,&compared_model,false);
    } else {
        bool current=mode==PAIR_CURRENT;
        comparison_pane(8,464,current?spaces.active:compared_slot,current?&circuit:&compared_model,true);
    }
    button(overlay,6,219,94,46,COMPARE_SPACES,"换对照",WHITE);
    button(overlay,104,219,111,46,mode==PAIR_CURRENT?PAIR_BOTH:PAIR_CURRENT,
           mode==PAIR_CURRENT?"并排查看":"放大当前",WHITE);
    button(overlay,219,219,112,46,mode==PAIR_OTHER?PAIR_BOTH:PAIR_OTHER,
           mode==PAIR_OTHER?"并排查看":"放大对照",WHITE);
    button(overlay,335,219,139,46,MY_SPACES,"返回我的画布",WHITE);
}

static void workspace_name_form(void)
{
    overlay=panel(surface,0,0,480,274,WHITE);
    space_notice=text_at(overlay,10,14,"画布名称");
    button(overlay,302,3,76,42,MY_SPACES,"取消",WHITE);
    button(overlay,385,3,88,42,SAVE_SPACE_NAME,"保存",WHITE);
    space_name=lv_textarea_create(overlay);lv_textarea_set_one_line(space_name,true);
    lv_obj_set_pos(space_name,5,49);lv_obj_set_size(space_name,379,44);
    lv_textarea_set_max_length(space_name,48+BOARD_PINYIN_PREEDIT_MAX);
    lv_obj_set_style_text_font(space_name,&board_font,0);
    lv_textarea_set_text(space_name,spaces.names[spaces.active]);
    button(overlay,391,49,82,44,CLEAR_SPACE_NAME,"清空",WHITE);
    lv_obj_t *kb=lv_keyboard_create(overlay);
    lv_obj_set_pos(kb,1,133);lv_obj_set_size(kb,478,140);
    lv_obj_set_style_text_font(kb,&board_font,LV_PART_ITEMS);
    lv_obj_t *choices=board_pinyin_attach(kb,space_name);
    lv_obj_set_pos(choices,2,94);lv_obj_set_size(choices,476,37);
    lv_obj_set_style_text_font(choices,&board_font,LV_PART_ITEMS);
}

static void workspace_action(int id)
{
    if(id==CLEAR_SPACE_NAME) {lv_textarea_set_text(space_name,"");return;}
    if(id>=FIRST_COMPARE && id<FIRST_COMPARE+LAB_SPACES) {
        int slot=id-FIRST_COMPARE;
        if(lab_space_read(&spaces,slot,&compared_model)!=ESP_OK) {lv_label_set_text(space_notice,"未能读取对照画布");return;}
        compared_slot=slot;id=PAIR_BOTH;
    }
    if(id==SAVE_SPACE_NAME) {
        esp_err_t e=lab_space_rename(&spaces,lv_textarea_get_text(space_name));
        if(e!=ESP_OK) {
            lv_label_set_text(space_notice,e==ESP_ERR_INVALID_STATE?"已有同名画布":
                e==ESP_ERR_INVALID_SIZE?"名称限 1 至 48 字节":e==ESP_ERR_INVALID_ARG?"请输入画布名称":"保存失败，请重试。");
            return;
        }
        id=MY_SPACES;
    }
    int old=spaces.active;
    if(id==NEW_SPACE || (id>=FIRST_SPACE && id<FIRST_SPACE+LAB_SPACES)) {
        esp_err_t e=id==NEW_SPACE?lab_space_create(&spaces,&circuit):lab_space_select(&spaces,id-FIRST_SPACE,&circuit);
        if(e!=ESP_OK) {lv_label_set_text(space_notice,"未能打开画布，请重试。");return;}
    }
    if(overlay) {lv_obj_del(overlay);overlay=NULL;}
    pending_pin=pressed_part=-1;adding=0;removing=dragging=panning=picking_parameter=false;
    if(id==MY_SPACES) {workspace_list();return;}
    if(id==COMPARE_SPACES) {compare_picker();return;}
    if(id>=PAIR_BOTH && id<=PAIR_OTHER) {comparison_view(id);return;}
    if(id==RENAME_SPACE) {workspace_name_form();return;}
    if(old!=spaces.active) {
        slot_can_undo[old]=can_undo;slot_previous[old]=previous;
        can_undo=slot_can_undo[spaces.active];previous=slot_previous[spaces.active];
        result=solve(&circuit);fit_view();
    }
    refresh(NULL);
}

static void menu(int which)
{
    overlay=panel(surface,0,0,480,274,WHITE);
    lv_obj_set_style_bg_opa(overlay,LV_OPA_TRANSP,0);
    lv_obj_add_event_cb(overlay,action,LV_EVENT_CLICKED,(void *)(intptr_t)CANCEL);
    lv_obj_t *row=panel(overlay,0,0,480,52,WHITE);
    lv_obj_set_style_border_width(row,1,0);
    lv_obj_set_style_border_color(row,lv_color_hex(EDGE),0);
    lv_obj_set_style_border_side(row,LV_BORDER_SIDE_BOTTOM,0);
    if(which==SAMPLE) {
        button(row,5,3,106,44,SINGLE,"点亮灯泡",WHITE);
        button(row,115,3,94,44,SERIES,"串联双灯",WHITE);
        button(row,213,3,94,44,PARALLEL,"并联双灯",WHITE);
        button(row,311,3,90,44,CLEAR,"空白画布",WHITE);
        button(row,405,3,70,44,CANCEL,"收起",WHITE);
    } else {
        lv_obj_t *add=button(row,3,3,90,44,which==ADD?CANCEL:ADD,"+ 添加元件",WHITE);
        if(which==ADD) lv_obj_set_style_border_color(add,lv_color_hex(BLUE),0);
        button(row,96,3,83,44,SAMPLE,"示例电路",WHITE);
        button(row,182,3,83,44,ARRANGE,"整理布局",WHITE);
        button(row,268,3,83,44,FIT,"适合窗口",WHITE);
        button(row,354,3,60,44,UNDO,"撤销",WHITE);
        button(row,417,3,60,44,REMOVE,"拆除",WHITE);
    }
    if(which==ADD) {
        lv_obj_t *tray=panel(overlay,8,52,464,220,WHITE);
        lv_obj_set_style_border_color(tray,lv_color_hex(EDGE),0);
        lv_obj_set_style_border_width(tray,1,0);lv_obj_set_style_radius(tray,12,0);
        lv_obj_set_style_shadow_color(tray,lv_color_hex(0x142534),0);
        lv_obj_set_style_shadow_opa(tray,LV_OPA_20,0);lv_obj_set_style_shadow_width(tray,12,0);
        const int kinds[]={CELL,SWITCH,LAMP,RESISTOR,AMMETER,VOLTMETER,RHEOSTAT,AC_SOURCE,MICROWAVE,FRIDGE,TV,FAN,WASHER};
        const lv_img_dsc_t *icons[]={&web_battery,&web_switch_open,&web_lamp_off,&web_resistor,&web_ammeter,&web_voltmeter,&web_rheostat,
                                      &web_ac,&web_microwave,&web_fridge,&web_tv,&web_fan,&web_washer};
        for(unsigned i=0;i<sizeof(kinds)/sizeof(kinds[0]);i++) {
            int kind=kinds[i];
            lv_obj_t *tile=button(tray,9+89*(i%5),8+63*(i/5),85,60,100+kind,names[kind],WHITE);
            lv_obj_t *label=lv_obj_get_child(tile,0);
            lv_obj_align(label,LV_ALIGN_BOTTOM_MID,0,-3);
            lv_obj_t *icon=lv_img_create(tile);
            lv_img_set_src(icon,icons[i]);lv_img_set_zoom(icon,155);
            lv_obj_align(icon,LV_ALIGN_TOP_MID,0,-12);
            lv_obj_clear_flag(icon,LV_OBJ_FLAG_CLICKABLE);
        }
        lv_obj_t *help=text_at(tray,12,198,"点选元件添加到画布。");
        lv_obj_set_style_text_color(help,lv_color_hex(MUTED),0);
    } else if(which==0) {
        lv_obj_t *more=panel(overlay,3,52,310,52,WHITE);
        button(more,2,3,96,44,PARAMETER,"参数设置",WHITE);
        button(more,102,3,98,44,CHECK_WIRING,"检查接线",WHITE);
        button(more,203,3,100,44,MY_SPACES,"我的画布",WHITE);
    }
}

void lab_tools(void)
{
    if(!surface) return;
    if(overlay){lv_obj_del(overlay);overlay=NULL;return;}
    menu(0);
}

static void action(lv_event_t *event)
{
    int id=(intptr_t)lv_event_get_user_data(event);
    if((id>=MY_SPACES && id<=COMPARE_SPACES) || (id>=FIRST_SPACE && id<FIRST_SPACE+LAB_SPACES) ||
       (id>=FIRST_COMPARE && id<FIRST_COMPARE+LAB_SPACES) || (id>=PAIR_BOTH && id<=PAIR_OTHER)) {
        workspace_action(id);return;
    }
    if(id==RESET_PARAMETER) {show_parameter_value(true);lv_label_set_text(parameter_message,"");return;}
    if(id==SAVE_PARAMETER && !save_parameter()) return;
    int setting=id==SET_SLIDER?lv_slider_get_value(slider_control):0;
    if (overlay) {lv_obj_del(overlay);overlay=NULL;}
    if(id==CANCEL) return;
    picking_parameter=false;
    if(id==SAVE_PARAMETER) {refresh(NULL);return;}
    if(id==CHECK_WIRING) {show_checks();return;}
    if(id==PARAMETER) {
        adding=0;removing=false;pending_pin=-1;picking_parameter=true;
        if(!lab_has_parts()) {picking_parameter=false;refresh("先添加需要设置的元件。");return;}
        refresh(NULL);return;
    }
    if(id>=PHYSICAL && id<=COMPARE) {
        if(view!=id) {view=id;fit_view();}
        refresh(NULL);return;
    }
    if(id==PLUS || id==MINUS || id==FIT) {
        if(id==FIT) fit_view();
        else zoom=clamp(zoom+(id==PLUS?20:-20),32,220);
        refresh(NULL);return;
    }
    pending_pin=-1; adding=0;
    if (id==ADD || id==SAMPLE) {
        removing=false;menu(id);return;
    }
    if (id==REMOVE) {
        removing=!removing;
    } else {
        removing=false;
        if (id==UNDO) {
            if (!can_undo) {refresh("没有可撤销的操作");return;}
            if(!undo_change()) {refresh("保存失败，当前画布已保留");return;}
        } else if(id==SET_SLIDER) {
            if(circuit.slider[editing_rp]!=setting) {checkpoint();circuit.slider[editing_rp]=setting;commit();}
        } else if(id==ARRANGE) {
            LabCircuit arranged=circuit;lab_arrange_graph(&arranged);
            if(memcmp(&circuit,&arranged,sizeof(circuit))) {
                if(save_circuit(&arranged)!=ESP_OK) {refresh("保存失败，当前画布已保留");return;}
                checkpoint();circuit=arranged;result=solve(&circuit);
            }
            fit_view();refresh("已整理布局");return;
        } else if (id==SERIES || id==PARALLEL || id==CLEAR || id==SINGLE) {
            checkpoint();sample(id);commit();fit_view();
        } else if (id>=100+CELL && id<100+LAB_KIND_COUNT) {
            adding=id-100;
            if (lab_is_source(adding) && result.has_cell) {
                adding=0;refresh("已有电源，可拖动或拆除");return;
            }
            static const Point positions[]={{181,88},{299,88},{74,88},{403,88},
                {181,34},{299,34},{74,34},{403,34},{181,148},{299,148},{74,148},{403,148}};
            for(size_t i=0;i<sizeof(positions)/sizeof(positions[0]);i++) {
                Point p=positions[i];
                if(occupied(p.x,p.y,-1)) continue;
                const char *message=place(p.x,p.y);
                fit_view();refresh(message);return;
            }
        }
    }
    refresh(NULL);
}

static void left_canvas(lv_event_t *event)
{
    if(lv_event_get_target(event)==surface) {surface=NULL;overlay=NULL;}
}

void lab_show(lv_obj_t *parent)
{
    load_circuit();
    pending_pin=-1;adding=0;removing=false;dragging=false;panning=false;picking_parameter=false;pressed_part=-1;overlay=NULL;
    surface=panel(parent,0,0,480,274,WHITE);
    lv_obj_add_flag(surface,LV_OBJ_FLAG_IGNORE_LAYOUT);
    lv_obj_add_event_cb(surface,left_canvas,LV_EVENT_DELETE,NULL);
    drawing=panel(surface,0,0,WIDTH,274,WHITE);
    lv_obj_add_flag(drawing,LV_OBJ_FLAG_CLICKABLE|LV_OBJ_FLAG_PRESS_LOCK);
    lv_obj_add_event_cb(drawing,draw,LV_EVENT_DRAW_MAIN,NULL);
    lv_obj_add_event_cb(drawing,input,LV_EVENT_ALL,NULL);
    toolbar=panel(surface,0,0,480,46,WHITE);
    lv_obj_t *group=panel(toolbar,4,4,183,40,PAPER);
    lv_obj_set_style_radius(group,9,0);
    lv_obj_set_style_border_width(group,1,0);
    lv_obj_set_style_border_color(group,lv_color_hex(EDGE),0);
    view_buttons[0]=button(group,0,0,55,38,PHYSICAL,"实物图",WHITE);
    view_buttons[1]=button(group,55,0,55,38,SCHEMATIC,"电路图",PAPER);
    view_buttons[2]=button(group,110,0,71,38,COMPARE,"双图对照",PAPER);
    for(int i=0;i<3;i++) lv_obj_set_style_border_width(view_buttons[i],0,0);
    lv_obj_t *minus=button(toolbar,395,2,42,42,MINUS,"−",WHITE);
    lv_obj_t *plus=button(toolbar,437,2,42,42,PLUS,"+",WHITE);
    lv_obj_set_style_border_width(minus,0,0);lv_obj_set_style_border_width(plus,0,0);
    guide=text_at(surface,0,240,"");
    lv_obj_set_size(guide,480,34);
    lv_obj_set_style_border_width(guide,1,0);lv_obj_set_style_border_color(guide,lv_color_hex(EDGE),0);
    lv_obj_set_style_border_side(guide,LV_BORDER_SIDE_TOP,0);
    lv_obj_set_style_pad_left(guide,12,0);lv_obj_set_style_pad_top(guide,7,0);
    refresh(NULL);
}

static void append(char **out,size_t *remaining,const char *format,...)
{
    if (*remaining<=1) return;
    va_list args;va_start(args,format);
    int n=vsnprintf(*out,*remaining,format,args);
    va_end(args);
    if (n<0) return;
    size_t used=LV_MIN((size_t)n,*remaining-1);
    *out+=used;*remaining-=used;
}

void lab_describe_model(const LabCircuit *model,char *out,size_t capacity)
{
    if (!capacity) return;
    LabResult state_result=solve(model);
    out[0]=0;
    append(&out,&capacity,state_result.ac?"交流模拟画布，有效值，端子 a 为 L，b 为 N。元件 ":"直流模拟画布，电源端子 a 正 b 负。元件 ");
    for(int i=0;i<LAB_PARTS;++i) {
        LabPart p=model->parts[i];
        if(!p.kind) continue;
        const char *state="";
        if(p.kind==SWITCH) state=p.closed?"闭合":"断开";
        if(p.kind==LAMP) state=(p.reserved&LAB_DETACHED)?"已取下":(state_result.current[i]?"亮":"灭");
        if(lab_is_appliance(p.kind)) state=state_result.overvoltage[i]?"过压保护":state_result.current[i]?"通电":"关闭";
        append(&out,&capacity,"%s%u(%s%s",lab_kind_code(p.kind),p.number,names[p.kind],state);
        if(p.kind==RHEOSTAT) append(&out,&capacity," %.4gΩ，滑片%u%%",(double)lab_value(model,i),model->slider[i]);
        if(lab_is_source(p.kind) || p.kind==LAMP || p.kind==RESISTOR || lab_is_appliance(p.kind))
            append(&out,&capacity," %.4g%s",(double)lab_value(model,i),lab_is_source(p.kind)?"V":lab_is_appliance(p.kind)?"W":"Ω");
        if(p.kind==AMMETER && state_result.amps_known[i]) append(&out,&capacity," %.4gA",(double)state_result.amps[i]);
        if(p.kind==VOLTMETER && state_result.volts_known[i]) append(&out,&capacity," %.4gV",(double)state_result.volts[i]);
        append(&out,&capacity,") ");
    }
    append(&out,&capacity,"；接线 ");
    for(int w=0;w<model->wire_count;++w) {
        LabWire wire=model->wires[w];
        LabPart a=model->parts[lab_pin_part(wire.a)],b=model->parts[lab_pin_part(wire.b)];
        const char *const sides[]={"左","右","滑片"};
        append(&out,&capacity,"%s%u%s-%s%u%s ",lab_kind_code(a.kind),a.number,sides[lab_pin_side(wire.a)],
               lab_kind_code(b.kind),b.number,sides[lab_pin_side(wire.b)]);
    }
    append(&out,&capacity,"；%s，%u盏灯亮。",state_result.shorted?"电源短路":"无电源短路",state_result.lit);
}

void lab_describe(char *out,size_t capacity)
{
    load_circuit();
    lab_describe_model(&circuit,out,capacity);
}
