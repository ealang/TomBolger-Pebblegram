#pragma once
#include "pg_model.h"

#if !defined(LAB_SIMULATOR) && (defined(PBL_PLATFORM_EMERY) || defined(PBL_PLATFORM_GABBRO))
#define LIVE_MIC
void compose_quote(const char *chat, const PgMessage *message, GFont font);
#endif

void compose_init(void (*redraw)(void));
void compose_start(const char *chat, uint32_t reply);
void compose_options(const char *chat);
bool compose_receive(DictionaryIterator *in);
bool compose_failed(DictionaryIterator *out, AppMessageResult result);
const char *compose_status(void);
void compose_deinit(void);
