/* Host test. Link with main/lab_workspaces.c using the ESP-IDF NVS declarations. */
#include <assert.h>
#include <stdio.h>
#include "nvs.h"
#include "lab_workspaces.h"

typedef struct { char key[16];uint8_t data[512];size_t size; } Blob;
static Blob blobs[8],pending;
static int count;
static const char *fail_commit;

esp_err_t nvs_open(const char *name,nvs_open_mode_t mode,nvs_handle_t *out)
{
    assert(!strcmp(name,"circuit_lab") && mode==NVS_READWRITE);*out=1;return ESP_OK;
}
void nvs_close(nvs_handle_t handle) {assert(handle==1);memset(&pending,0,sizeof(pending));}
esp_err_t nvs_get_blob(nvs_handle_t h,const char *key,void *data,size_t *n)
{
    assert(h==1);
    for(int i=0;i<count;i++) if(!strcmp(blobs[i].key,key)) {
        if(*n<blobs[i].size) return ESP_ERR_INVALID_SIZE;
        *n=blobs[i].size;memcpy(data,blobs[i].data,*n);return ESP_OK;
    }
    return ESP_ERR_NVS_NOT_FOUND;
}
esp_err_t nvs_set_blob(nvs_handle_t h,const char *key,const void *data,size_t n)
{
    assert(h==1 && n<=sizeof(pending.data) && strlen(key)<sizeof(pending.key));
    strcpy(pending.key,key);memcpy(pending.data,data,n);pending.size=n;return ESP_OK;
}
esp_err_t nvs_commit(nvs_handle_t h)
{
    assert(h==1);
    if(fail_commit && !strcmp(fail_commit,pending.key)) {fail_commit=NULL;return ESP_FAIL;}
    int i=0;
    while(i<count && strcmp(blobs[i].key,pending.key)) i++;
    if(i==count) count++;
    blobs[i]=pending;return ESP_OK;
}

int main(void)
{
    LabCircuit old={0},model={0},reload={0};LabWorkspaces spaces={0},fresh={0};
    assert(lab_spaces_open(&spaces,&model)==ESP_OK && spaces.count==1 && !model.wire_count);
    old.parts[0]=(LabPart){120,40,CELL,1,0,0};old.parts[1]=(LabPart){209,82,LAMP,1,0,0};
    old.wires[0]=(LabWire){0,2};old.wires[1]=(LabWire){1,3};old.wire_count=2;
    nvs_set_blob(1,"draft_v1",&old,LAB_LEGACY_CIRCUIT_BYTES);nvs_commit(1);nvs_close(1);
    assert(lab_spaces_open(&spaces,&model)==ESP_OK && !memcmp(&old,&model,sizeof(old)));
    assert(lab_space_rename(&spaces,"测电阻")==ESP_OK);
    fail_commit="spaces_v1";
    assert(lab_space_create(&spaces,&model)==ESP_FAIL && spaces.count==1 && !memcmp(&old,&model,sizeof(old)));
    assert(lab_spaces_open(&fresh,&reload)==ESP_OK && fresh.count==1 && !memcmp(&old,&reload,sizeof(old)));
    assert(lab_space_create(&spaces,&model)==ESP_OK && spaces.active==1 && !model.wire_count);
    assert(lab_space_rename(&spaces,"测电阻")==ESP_ERR_INVALID_STATE);
    assert(lab_space_rename(&spaces,"   ")==ESP_ERR_INVALID_ARG);
    assert(lab_space_rename(&spaces,"并联课堂")==ESP_OK);
    model.parts[5]=(LabPart){200,30,RHEOSTAT,2,0,0};model.slider[5]=80;model.value[5]=100;
    assert(lab_space_save(&spaces,&model)==ESP_OK);
    LabCircuit compare;
    assert(lab_space_read(&spaces,0,&compare)==ESP_OK && !memcmp(&old,&compare,sizeof(old)) && spaces.active==1);
    assert(lab_space_read(&spaces,4,&compare)==ESP_ERR_INVALID_ARG && spaces.active==1);
    assert(lab_spaces_open(&fresh,&reload)==ESP_OK && fresh.active==1 && !memcmp(&model,&reload,sizeof(model)) &&
           !strcmp(fresh.names[0],"测电阻") && !strcmp(fresh.names[1],"并联课堂"));
    fail_commit="spaces_v1";
    assert(lab_space_select(&spaces,0,&model)==ESP_FAIL && spaces.active==1 && !memcmp(&model,&reload,sizeof(model)));
    assert(lab_space_select(&spaces,0,&model)==ESP_OK && !memcmp(&model,&old,sizeof(old)));
    assert(blobs[0].size==LAB_LEGACY_CIRCUIT_BYTES && !memcmp(blobs[0].data,&old,blobs[0].size));
    for(int i=2;i<LAB_SPACES;i++) assert(lab_space_create(&spaces,&model)==ESP_OK && spaces.active==i);
    assert(lab_space_create(&spaces,&model)==ESP_ERR_INVALID_SIZE);
    assert(lab_space_select(&spaces,1,&model)==ESP_OK && model.slider[5]==80 && model.value[5]==100);
    puts("PASS four independent circuits, UTF-8 names, reboot to active workspace, failed create/switch, original 158-byte draft preserved");
    return 0;
}
