#pragma once
#include "pg_model.h"

typedef void (*QuoteDone)(bool submit, const char *error);
void quote_open(const char *chat, const PgMessage *message, GFont font, QuoteDone done);
void quote_layout(void);
void quote_close(void);
