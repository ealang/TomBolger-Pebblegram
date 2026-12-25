#pragma once
#include "pg_model.h"

// One image for the open message. The reader owns the scrollable header.
void photo_open(const PgMessage *message);
void photo_redraw(void);
void photo_close(void);
void photo_reset(void);
bool photo_receive(DictionaryIterator *in, const char *type);
