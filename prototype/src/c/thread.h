#pragma once
#include "pg_model.h"

typedef void (*Navigate)(const char *chat, uint32_t through, bool advance);
void thread_open(PgModel *model, PgChat *chat, Navigate navigate);
void thread_update(void);
void thread_follow(const char *chat);
void thread_destroy(void);
void thread_failed(void);
void thread_redraw(void);
void thread_set_fonts(uint8_t bubbles, bool bubble_bold, uint8_t reader, bool reader_bold);
