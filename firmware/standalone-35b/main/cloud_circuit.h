#pragma once
#include "cloud.h"
#include "cJSON.h"

// Consume the terminal/case subset of the React compose_circuit tool, or its textbook command.
bool cloud_decode_circuit(const cJSON *input,const cJSON *previous_cases,
                          char graph[CLOUD_CIRCUIT_CAP],char error[192]);
unsigned cloud_lesson_count(void);
const char *cloud_lesson_title(unsigned id);
bool cloud_lesson_graph(unsigned id,char graph[CLOUD_CIRCUIT_CAP]);
bool cloud_appliance_graph(const char *const appliance_ids[],unsigned count,char graph[CLOUD_CIRCUIT_CAP]);
// With both output buffers NULL this only tests whether the entire request names a local lesson.
bool cloud_local_lesson(const char *question,char *answer,size_t capacity,
                        char graph[CLOUD_CIRCUIT_CAP]);
