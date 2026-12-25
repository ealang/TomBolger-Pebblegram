#pragma once
#include "pg_model.h"

typedef void (*QuoteDone)(bool submit, const char *error);
// Add recording and review to the open message reader.
void quote_open(GFont font, QuoteDone done);
bool quote_active(void);
void quote_layout(void);
void quote_detach(void);
