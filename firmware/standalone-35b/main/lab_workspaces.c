#include "lab_workspaces.h"
#include "nvs.h"
#include <stdio.h>

static const char *const draft_keys[LAB_SPACES]={"draft_v1","drawing_2","drawing_3","drawing_4"};
static const char index_key[]="spaces_v1";

static esp_err_t write_blob(const char *key,const void *value,size_t size)
{
    nvs_handle_t nvs;
    esp_err_t e=nvs_open("circuit_lab",NVS_READWRITE,&nvs);
    if(e!=ESP_OK) return e;
    e=nvs_set_blob(nvs,key,value,size);
    if(e==ESP_OK) e=nvs_commit(nvs);
    nvs_close(nvs);return e;
}

static esp_err_t read_blob(const char *key,void *value,size_t *size)
{
    nvs_handle_t nvs;
    esp_err_t e=nvs_open("circuit_lab",NVS_READWRITE,&nvs);
    if(e!=ESP_OK) return e;
    e=nvs_get_blob(nvs,key,value,size);
    nvs_close(nvs);return e;
}

static esp_err_t load_slot(int slot,LabCircuit *model)
{
    LabCircuit next={0};
    size_t size=sizeof(next);
    esp_err_t e=read_blob(draft_keys[slot],&next,&size);
    if(slot==0 && e==ESP_ERR_NVS_NOT_FOUND) {*model=next;return ESP_OK;}
    if(e!=ESP_OK) return e;
    if((size!=sizeof(next) && !(slot==0 && size==LAB_LEGACY_CIRCUIT_BYTES)) || next.wire_count>LAB_WIRES)
        return ESP_ERR_INVALID_SIZE;
    for(int i=0;i<LAB_PARTS;i++) if(next.parts[i].kind>=LAB_KIND_COUNT) return ESP_ERR_INVALID_STATE;
    for(int i=0;i<next.wire_count;i++)
        if(!lab_valid_pin(&next,next.wires[i].a) || !lab_valid_pin(&next,next.wires[i].b)) return ESP_ERR_INVALID_STATE;
    *model=next;return ESP_OK;
}

esp_err_t lab_spaces_open(LabWorkspaces *spaces,LabCircuit *model)
{
    LabWorkspaces index={0};
    size_t size=sizeof(index);
    esp_err_t e=read_blob(index_key,&index,&size);
    if(e==ESP_ERR_NVS_NOT_FOUND) {
        index.version=1;index.count=1;strcpy(index.names[0],"画布 1");
    } else {
        if(e!=ESP_OK) return e;
        if(size!=sizeof(index) || index.version!=1 || index.count<1 || index.count>LAB_SPACES || index.active>=index.count)
            return ESP_ERR_INVALID_STATE;
        for(int i=0;i<index.count;i++) if(!index.names[i][0] || !memchr(index.names[i],0,LAB_NAME_BYTES))
            return ESP_ERR_INVALID_STATE;
    }
    e=load_slot(index.active,model);
    if(e==ESP_OK) *spaces=index;
    return e;
}

esp_err_t lab_space_save(const LabWorkspaces *spaces,const LabCircuit *model)
{
    return write_blob(draft_keys[spaces->active],model,sizeof(*model));
}

esp_err_t lab_space_read(const LabWorkspaces *spaces,int slot,LabCircuit *model)
{
    if(slot<0 || slot>=spaces->count) return ESP_ERR_INVALID_ARG;
    return load_slot(slot,model);
}

static esp_err_t publish(LabWorkspaces *spaces,const LabWorkspaces *next)
{
    esp_err_t e=write_blob(index_key,next,sizeof(*next));
    if(e==ESP_OK) *spaces=*next;
    return e;
}

esp_err_t lab_space_create(LabWorkspaces *spaces,LabCircuit *model)
{
    if(spaces->count==LAB_SPACES) return ESP_ERR_INVALID_SIZE;
    LabWorkspaces next=*spaces;
    next.active=next.count++;
    int number=next.count;
    bool taken;
    do {
        snprintf(next.names[next.active],LAB_NAME_BYTES,"画布 %d",number++);
        taken=false;
        for(int i=0;i<next.active;i++) if(!strcmp(next.names[i],next.names[next.active])) taken=true;
    } while(taken);
    // Publish the slot only after its complete draft is durable. A reset in
    // between leaves an unlisted slot that the next creation can safely reuse.
    LabCircuit blank={0};esp_err_t e=lab_space_save(&next,&blank);
    if(e==ESP_OK) e=publish(spaces,&next);
    if(e==ESP_OK) *model=blank;
    return e;
}

esp_err_t lab_space_select(LabWorkspaces *spaces,int slot,LabCircuit *model)
{
    if(slot<0 || slot>=spaces->count) return ESP_ERR_INVALID_ARG;
    if(slot==spaces->active) return ESP_OK;
    LabCircuit loaded;esp_err_t e=lab_space_read(spaces,slot,&loaded);
    if(e!=ESP_OK) return e;
    LabWorkspaces next=*spaces;next.active=slot;
    e=publish(spaces,&next);
    if(e==ESP_OK) *model=loaded;
    return e;
}

esp_err_t lab_space_rename(LabWorkspaces *spaces,const char *name)
{
    size_t n=strlen(name);
    if(!n || n>=LAB_NAME_BYTES) return ESP_ERR_INVALID_SIZE;
    bool visible=false;
    for(size_t i=0;i<n;i++) {
        unsigned char c=name[i];
        if(c<32 || c==127) return ESP_ERR_INVALID_ARG;
        if(c!=' ') visible=true;
    }
    if(!visible) return ESP_ERR_INVALID_ARG;
    for(int i=0;i<spaces->count;i++) if(i!=spaces->active && !strcmp(name,spaces->names[i]))
        return ESP_ERR_INVALID_STATE;
    LabWorkspaces next=*spaces;
    memset(next.names[next.active],0,LAB_NAME_BYTES);
    memcpy(next.names[next.active],name,n);
    return publish(spaces,&next);
}
