#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "lab_circuit.h"
#ifdef __cplusplus
extern "C" {
#endif
typedef struct {
    bool online, provisioning, busy, has_chat_key, has_speech_key, has_proposal;
    uint32_t revision, reply_revision;
    char wifi[128], status[192], question[512], answer[4096];
    char ap_ssid[33], ap_password[20], ap_ip[16];
    LabCircuit proposal;
} net_snapshot_t;
void net_init(void);
void net_set_provisioning(bool enabled);
bool net_save_wifi(const char *ssid, const char *password, char error[128]);
bool net_save_key(const char *key, char error[128]);
void net_poll(net_snapshot_t *out);
bool net_ask(const char *question, const char *circuit);
unsigned net_read_history(unsigned age,char *out,size_t capacity);
bool net_ask_photo(const char *question,const char *circuit,const uint8_t *jpeg,size_t length);
typedef void (*net_probe_done_t)(const LabCircuit *proposal, const char *error);
bool net_generation_probe(net_probe_done_t done);
bool net_measurement_probe(net_probe_done_t done);
bool net_photo_probe(const uint8_t *jpeg,size_t bytes,void (*done)(bool ok));
bool net_speech_probe(const int8_t *audio,size_t samples,const char *expected,void (*done)(bool ok));
bool net_is_local_lesson(const char *question);
unsigned net_lesson_count(void);
const char *net_lesson_title(unsigned id);
bool net_load_lesson(unsigned id,LabCircuit *out,char error[192]);
bool net_transcribe(const int16_t *pcm, size_t samples);
bool net_take_transcript(char *out, size_t capacity);
bool net_take_phone_question(char *out, size_t capacity);
#ifdef __cplusplus
}
#endif
