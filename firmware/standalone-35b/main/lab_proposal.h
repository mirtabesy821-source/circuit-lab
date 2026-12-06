#pragma once

#include "lab_circuit.h"
#include <stddef.h>
enum { LAB_METER_VERTICAL = 4 };

// Parsing and validation never modify the destination on failure.
bool lab_parse_proposal(const char *json, LabCircuit *out, char error[192]);
bool lab_validate_proposal(const LabCircuit *model, char error[192]);
void lab_arrange_graph(LabCircuit *model);
void lab_proposal_summary(const LabCircuit *model, char out[256]);
void lab_describe_model(const LabCircuit *model, char *out, size_t capacity);

// Only the explicit confirm action on the LVGL thread calls this function.
bool lab_apply_proposal(const LabCircuit *model, char error[192]);

struct _lv_obj_t;
struct _lv_obj_t *lab_preview_graph(struct _lv_obj_t *parent,int x,int y,int w,int h,
                                    const LabCircuit *model);
void lab_preview_modes(struct _lv_obj_t *parent,int x,int y,int w,int h,struct _lv_obj_t *graph);
