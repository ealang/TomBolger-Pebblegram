#pragma once
#include "pg_model.h"

// Renderable previews only. Full prefixes and sync state stay in PgModel.
typedef struct {
  uint32_t id;
  char preview[112], name[36], stamp[8], image[24];
  uint8_t flags;
  int16_t height, width;
} Bubble;

enum { RECENT_ROWS = 3 };

// Copy the last complete tail for this peer into rows; zero if not cached.
int recent_restore(const char *chat, Bubble *rows);
void recent_save(const char *chat, const PgWindow *window, const Bubble *rows);
void recent_clear(void);
