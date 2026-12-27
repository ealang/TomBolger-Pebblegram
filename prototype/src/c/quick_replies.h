#pragma once
#include <pebble.h>

#define QUICK_REPLY_BYTES 80

void quick_replies_set(const char *lines);
bool quick_replies_available(void);
bool quick_replies_open(void (*selected)(const char *text));
bool confirm_reply_open(void (*selected)(const char *text));
