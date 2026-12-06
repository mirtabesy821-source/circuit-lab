#pragma once

typedef struct {
    const char *action;
    const char *prompt;
    const char *observation;
} board_inquiry_step_t;

/* IDs match cloud_lesson_title(). Steps start at zero. Returned data lives in flash. */
unsigned board_inquiry_count(unsigned lesson_id);
const board_inquiry_step_t *board_inquiry_step(unsigned lesson_id, unsigned step_index);
const char *board_inquiry_conclusion(unsigned lesson_id);
