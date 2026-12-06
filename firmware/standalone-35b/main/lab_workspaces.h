#pragma once
#include "esp_err.h"
#include "lab_circuit.h"

enum { LAB_SPACES=4, LAB_NAME_BYTES=49 };
typedef struct {
    uint8_t version,count,active;
    char names[LAB_SPACES][LAB_NAME_BYTES];
} LabWorkspaces;

esp_err_t lab_spaces_open(LabWorkspaces *spaces,LabCircuit *model);
esp_err_t lab_space_save(const LabWorkspaces *spaces,const LabCircuit *model);
esp_err_t lab_space_read(const LabWorkspaces *spaces,int slot,LabCircuit *model);
esp_err_t lab_space_create(LabWorkspaces *spaces,LabCircuit *model);
esp_err_t lab_space_select(LabWorkspaces *spaces,int slot,LabCircuit *model);
esp_err_t lab_space_rename(LabWorkspaces *spaces,const char *name);
