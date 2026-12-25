#pragma once
#include "pg_model.h"
#include "long_text_layer.h"

// Fetch the rest of a message into a host-owned layer until detached.
void reader_fetch(const char *chat, const PgMessage *message, LongTextLayer *target);
void reader_detach(void);

void reader_open(const char *chat, const PgMessage *message, GFont font);
bool reader_receive(DictionaryIterator *in);
