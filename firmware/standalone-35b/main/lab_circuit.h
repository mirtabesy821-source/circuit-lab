#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

enum { LAB_PARTS = 12, LAB_PINS = 3 * LAB_PARTS, LAB_WIRES = 30 };
enum { EMPTY, CELL, LAMP, SWITCH, RESISTOR, AMMETER, VOLTMETER, RHEOSTAT,
       AC_SOURCE, MICROWAVE, FRIDGE, TV, FAN, WASHER, LAB_KIND_COUNT };
enum { LAB_DETACHED = 1, LAB_FLIPPED = 2 };

typedef struct {
    int16_t x, y;
    uint8_t kind, number, closed, reserved;
} LabPart;

typedef struct { uint8_t a, b; } LabWire;

typedef struct {
    LabPart parts[LAB_PARTS];
    LabWire wires[LAB_WIRES];
    uint8_t wire_count;
    uint8_t legacy_padding;
    float value[LAB_PARTS];
    uint8_t slider[LAB_PARTS];
} LabCircuit;

enum { LAB_LEGACY_CIRCUIT_BYTES = offsetof(LabCircuit, legacy_padding) + 1 };

typedef struct {
    bool has_cell, shorted, ac;
    bool current[LAB_PARTS];
    bool overvoltage[LAB_PARTS];
    unsigned lit;
    float amps[LAB_PARTS], volts[LAB_PARTS];
    bool amps_known[LAB_PARTS], volts_known[LAB_PARTS];
    float wire_amps[LAB_WIRES];
    bool wire_known[LAB_WIRES];
} LabResult;

static inline bool lab_is_source(int kind) { return kind==CELL || kind==AC_SOURCE; }
static inline bool lab_is_appliance(int kind) { return kind>=MICROWAVE && kind<=WASHER; }

static inline const char *lab_kind_code(int kind)
{
    static const char *const ids[LAB_KIND_COUNT]={"","E","L","S","R","A","V","Rp","AC","MW","FR","TV","FAN","WM"};
    return ids[kind];
}

static inline int pin_root(int *group, int p)
{
    while (group[p] != p) {
        group[p] = group[group[p]];
        p = group[p];
    }
    return p;
}

static inline void join_pins(int *group, int a, int b)
{
    group[pin_root(group, a)] = pin_root(group, b);
}

// Keep the original two-terminal wire IDs stable across firmware updates.
static inline int lab_pin(int part, int side)
{
    return side == 2 ? 2 * LAB_PARTS + part : 2 * part + side;
}

static inline int lab_pin_part(int pin)
{
    return pin >= 2 * LAB_PARTS ? pin - 2 * LAB_PARTS : pin / 2;
}

static inline int lab_pin_side(int pin)
{
    return pin >= 2 * LAB_PARTS ? 2 : pin % 2;
}

static inline int lab_pin_count(int kind)
{
    return kind == EMPTY ? 0 : kind == RHEOSTAT ? 3 : 2;
}

static inline bool lab_valid_pin(const LabCircuit *c, int pin)
{
    return pin >= 0 && pin < LAB_PINS &&
           lab_pin_side(pin) < lab_pin_count(c->parts[lab_pin_part(pin)].kind);
}

#ifdef __cplusplus
extern "C" {
#endif
float lab_value(const LabCircuit *c, int part);
LabResult lab_solve(const LabCircuit *c);
#ifdef __cplusplus
}
#endif
