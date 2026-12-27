#pragma once
#include <pebble.h>

// Overlay the live banner on the open message reader.
bool quote_open(void);
bool quote_active(void);
void quote_layout(void);
void quote_limit_reached(void);
void quote_preview(const char *delta);
void quote_close(void);   // Dismiss without interrupting voice completion.
void quote_detach(void);  // Cancel voice and remove the banner, not the reader.
