#pragma once
#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>
#define CLOUD_CIRCUIT_CAP 4096
#define CLOUD_PHOTO_MAX (256u * 1024u)
typedef struct { char question[512], answer[4096]; } cloud_turn_t;
/* Previous completed turns are ordered oldest first. NULL is valid for zero turns. */
bool cloud_chat_history(const char *key,const cloud_turn_t *previous,size_t previous_count,
                        const char *question,const char *circuit,const uint8_t *jpeg,size_t length,
                        char *answer,size_t capacity,char graph[CLOUD_CIRCUIT_CAP],char error[192]);
bool cloud_chat(const char *key, const cloud_turn_t *previous, const char *question,
                const char *circuit, char *answer, size_t capacity,
                char circuit_json[CLOUD_CIRCUIT_CAP], char error[192]);
bool cloud_chat_image(const char *key,const cloud_turn_t *previous,const char *question,
                      const char *circuit,const uint8_t *jpeg,size_t length,char *answer,
                      size_t capacity,char graph[CLOUD_CIRCUIT_CAP],char error[192]);
bool cloud_transcribe(const char *key, const int16_t *pcm, size_t samples,
                      char *text, size_t capacity, char error[192]);
