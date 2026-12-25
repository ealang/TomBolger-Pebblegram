#pragma once
#include <pebble.h>
void media_init(void (*redraw)(void));
void media_clear(void);
GBitmap *media_cached(const char *token);
GBitmap *media_get(const char *token);
bool media_receive(DictionaryIterator *in);
