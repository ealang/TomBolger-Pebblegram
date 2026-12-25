#pragma once
#include "pg_model.h"

void reader_open(const char *chat, const PgMessage *message, GFont font, bool quote);
void reader_set_font(GFont font);
#ifdef _PBL_API_EXISTS_touch_service_subscribe
void reader_resume(void);
void reader_touch(const TouchEvent *event);
#endif
bool reader_receive(DictionaryIterator *in);
