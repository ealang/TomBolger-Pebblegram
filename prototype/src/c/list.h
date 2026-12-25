#pragma once
#include "pg_model.h"
#define HEADER_H PBL_PLATFORM_SWITCH(PBL_PLATFORM_TYPE_CURRENT, 26, 26, 26, 26, 32, 26, 34)
#define CHAT_ROW_H PBL_PLATFORM_SWITCH(PBL_PLATFORM_TYPE_CURRENT, 44, 44, 44, 44, 48, 44, 46)

void draw_header(Layer *layer, GContext *ctx);
void draw_row(GContext *ctx, const Layer *cell, MenuIndex *index, void *data);
void list_notice(const char *message, int modules, const Tuple *qr);
