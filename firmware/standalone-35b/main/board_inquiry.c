#include "board_inquiry.h"
#include <stddef.h>

/* Based on guidedInquiry.ts, the open_experiment fixtures and the curriculum's
   voltmeter/ammeter experiment. Readings refer to the unmodified lesson graph. */
static const board_inquiry_step_t external[] = {
    {"保持 S1 断开，从 V1 两端分别沿线追踪。", "电压表跨在哪个元件两端？",
     "V1 只跨在 R1 两端。流过 A1 的电流随后分到 R1 和 V1。"},
    {"点 Rp1，将滑片调到 100%，再闭合 S1。", "现在两表各读多少？",
     "接入的滑阻为 20 Ω。A1 读 0.10 A，V1 读 1.0 V。"},
    {"将滑片调到 50%，再读两表。", "两次的电压除以电流，结果相同吗？",
     "这次是 1.5 V、0.15 A。两次按 U/I 计算，R1 都为 10 Ω。"},
};
static const board_inquiry_step_t internal[] = {
    {"保持 S1 断开，从 V1 两端分别沿线追踪。", "电压表跨过了哪些元件？",
     "V1 跨过 A1 和 R1，A1 与 R1 在同一条无分叉的路径上。"},
    {"点 Rp1，将滑片调到 100%，再闭合 S1。", "A1 读的是哪一股电流？",
     "A1 读通过 R1 的电流 0.10 A；V1 读两元件的总压降 1.0 V。"},
    {"将滑片调到 50%，再读两表。", "用这组读数算出的电阻是多少？",
     "V1 读 1.5 V，A1 读 0.15 A。理想表条件下，U/I 为 10 Ω。"},
};
static const board_inquiry_step_t series[] = {
    {"保持 S1 断开，沿导线从 L1 追到 L2。", "经过两灯之间时，有没有分支点？",
     "L1 和 L2 之间只有一条路径，两灯都灭。"},
    {"闭合 S1。", "从电池出发，电流依次经过哪两盏灯？",
     "沿闭合回路依次经过 L1、L2，两盏灯都亮。"},
    {"保持 S1 闭合，轻点 L1 取下，再点一次装回。", "另一盏灯会怎样变化？",
     "取下 L1 时 L2 也灭，装回 L1 后两灯重新亮起。"},
};
static const board_inquiry_step_t parallel[] = {
    {"保持 S1 断开，从 L1、L2 的两端分别沿线追踪。", "这两条支路接在哪些节点之间？",
     "两个灯泡的支路跨接在同一对公共节点之间。"},
    {"闭合 S1，再轻点 L1 将它取下。", "两灯一起点亮后，取下一盏会怎样？",
     "两灯先一起亮。取下 L1 后，L2 仍有通路，继续发光。"},
    {"装回 L1，然后断开 S1。", "为什么这次两盏灯都会灭？",
     "S1 位于两支路共用的干路。断开后两条支路都失去通路。"},
};
static const board_inquiry_step_t branch_switches[] = {
    {"保持 S2 断开，只闭合 S1。", "从 S1 向外追线，它控制哪盏灯？",
     "S1 与 L1 在同一条支路上。L1 亮，L2 灭。"},
    {"保持 S1 闭合，再闭合 S2。", "增加一条通路后，L1 会熄灭吗？",
     "L2 也亮起，L1 保持点亮。"},
    {"保持 S2 闭合，只断开 S1。", "哪条支路还能从电源取得电流？",
     "L1 熄灭，S2 所在支路仍有通路，L2 继续亮。"},
};
static const board_inquiry_step_t all_switches[] = {
    {"只闭合共用干路上的 S3，保持 S1 和 S2 断开。", "两盏灯能亮吗？",
     "两灯都灭，两条支路各有一个断开的开关。"},
    {"保持 S3 闭合，先闭合 S1，再闭合 S2。", "每次操作使哪盏灯亮起？",
     "闭合 S1 后 L1 亮；再闭合 S2，L2 也亮。"},
    {"保持两个支路开关闭合，只断开 S3。", "两条支路各自闭合，两灯还会发光吗？",
     "两灯都灭。沿两支路回到电源时，都要经过 S3。"},
};
static const board_inquiry_step_t current_l1[] = {
    {"从 A1 的接线端向两边追线，到分支点就停下。", "哪盏灯与 A1 在同一条无分叉路径上？",
     "从 L1 到 A1 不经过分支点。A1 测 L1 支路电流。"},
    {"闭合 S1，读 A1，再轻点 L2 将它取下。", "另一支路断开后，A1 的读数怎样变化？",
     "两灯都亮时 A1 读 0.30 A；取下 L2 后，L1 仍亮，表仍读 0.30 A。"},
    {"装回 L2，改为取下 L1。", "A1 变为零时，哪盏灯仍然亮？",
     "L1 支路断开，A1 读 0 A。L2 的支路仍有通路。"},
};
static const board_inquiry_step_t current_l2[] = {
    {"从 A1 的接线端向两边追线，到分支点就停下。", "哪盏灯与 A1 在同一条无分叉路径上？",
     "从 L2 到 A1 不经过分支点。A1 测 L2 支路电流。"},
    {"闭合 S1，读 A1，再轻点 L1 将它取下。", "另一支路断开后，A1 的读数怎样变化？",
     "两灯都亮时 A1 读 0.30 A；取下 L1 后，L2 仍亮，表仍读 0.30 A。"},
    {"装回 L1，改为取下 L2。", "A1 变为零时，哪盏灯仍然亮？",
     "L2 支路断开，A1 读 0 A。L1 的支路仍有通路。"},
};
static const board_inquiry_step_t current_main[] = {
    {"从 A1 追到分支点，闭合 S1，读表。", "经过哪些灯的电流会经过 A1？",
     "两个支路的电流都经过 A1，每支 0.30 A，干路共 0.60 A。"},
    {"用「参数设置」将 L1 电阻改为 15 Ω，保留 L2 为 10 Ω。", "L1 电流为 0.20 A，干路读多少？",
     "干路读 0.50 A。用 0.50 A 减去 0.20 A，得出 L2 电流为 0.30 A。"},
    {"保持 S1 闭合，取下 L1，再装回。", "怎样用 A1 验证刚算出的 L2 电流？",
     "取下 L1，干路只剩 L2 的 0.30 A；装回 L1，读数恢复为 0.50 A。"},
};
static const board_inquiry_step_t home[] = {
    {"从 AC1 沿线找到 S4，再找到各家电的支路开关。", "S1、S2、S3 都已闭合，为什么家电没有工作？",
     "总开关 S4 断开，三条支路都没有闭合的供电路径。"},
    {"闭合 S4，再断开微波炉支路 S1。", "冰箱和电视的工作状态怎样变化？",
     "闭合 S4 后三台都工作。断开 S1 后只有微波炉停止，冰箱和电视继续工作。"},
    {"保持 S1 断开，再断开总开关 S4。", "还能从哪条支路追出闭合的供电路径？",
     "三台家电全部停止。各支路都要经过总开关才能与交流电源形成回路。"},
};

typedef struct {
    const board_inquiry_step_t *steps;
    unsigned count;
    const char *conclusion;
} Inquiry;

#define GUIDE(steps, conclusion) {steps, sizeof(steps) / sizeof((steps)[0]), conclusion}
static const Inquiry guides[] = {
    GUIDE(external, "外接法中，V1 只测 R1 电压。若电压表内阻有限，A1 包含它的分流，U/I 比 R1 实际阻值小。"),
    GUIDE(internal, "内接法中，A1 只测 R1 电流。若电流表有内阻，V1 还计入它的压降，U/I 比 R1 实际阻值大。"),
    GUIDE(series, "串联电路只有一条电流路径。取下任一灯泡，整个回路都会断开。"),
    GUIDE(parallel, "两盏灯分别接在并联支路上。取下一盏，另一支仍能工作；断开干路开关会切断两支路。"),
    GUIDE(branch_switches, "支路开关只控制本支路的灯泡，两支路可以独立工作。"),
    GUIDE(all_switches, "总开关控制所有支路。要点亮某盏灯，总开关和这盏灯的支路开关都要闭合。"),
    GUIDE(current_l1, "电流表与 L1 串联，读出 L1 支路电流。判断时应沿导线追到分支点。"),
    GUIDE(current_l2, "电流表与 L2 串联，读出 L2 支路电流。判断时应沿导线追到分支点。"),
    GUIDE(current_main, "干路电流等于各支路电流之和。知道干路和一条支路的电流，可以求出另一支路的电流。"),
    GUIDE(home, "家电并联在电源两端，工作时各支路都得到 220 V。支路开关单独控制家电，总开关同时控制各条支路。"),
};
#undef GUIDE

unsigned board_inquiry_count(unsigned lesson_id)
{
    return lesson_id < sizeof(guides) / sizeof(guides[0]) ? guides[lesson_id].count : 0;
}

const board_inquiry_step_t *board_inquiry_step(unsigned lesson_id, unsigned step_index)
{
    return step_index < board_inquiry_count(lesson_id) ? &guides[lesson_id].steps[step_index] : NULL;
}

const char *board_inquiry_conclusion(unsigned lesson_id)
{
    return board_inquiry_count(lesson_id) ? guides[lesson_id].conclusion : NULL;
}
