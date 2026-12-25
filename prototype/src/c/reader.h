#pragma once
#include "pg_model.h"

void reader_open(const char *chat, const PgMessage *message, GFont font);
void reader_set_font(GFont font);
bool reader_receive(DictionaryIterator *in);
void reader_destroy(void);
