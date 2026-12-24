#pragma once
#include "pg_model.h"

void reader_open(const char *chat, const PgMessage *message);
bool reader_receive(DictionaryIterator *in);
void reader_destroy(void);
