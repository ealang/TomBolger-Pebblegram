#include "recent.h"
#include <string.h>

typedef struct {
  char chat[sizeof(((PgChat *)0)->id)];
  uint32_t visit;
  int count;
  Bubble rows[RECENT_ROWS];
} Recent;

static Recent s_recent[3];
static uint32_t s_visit;

// On a miss choose an unused slot (visit zero) or the least recent peer.
// Do not evict anything until a complete, current page has arrived.
static Recent *slot(const char *chat) {
  Recent *oldest = s_recent;
  for (size_t i = 0; i < sizeof(s_recent) / sizeof(*s_recent); ++i) {
    Recent *r = &s_recent[i];
    if (!strcmp(chat, r->chat)) return r;
    if (r->visit < oldest->visit) oldest = r;
  }
  return oldest;
}

int recent_restore(const char *chat, Bubble *rows) {
  Recent *r = slot(chat);
  if (strcmp(chat, r->chat) || !r->count) return 0;
  r->visit = ++s_visit;
  memcpy(rows, r->rows, r->count * sizeof(*rows));
  return r->count;
}

void recent_save(const char *chat, const PgWindow *window, const Bubble *rows) {
  if (!window->ready || window->newer) return;
  Recent *r = slot(chat);
  if (!window->count) {
    if (!strcmp(chat, r->chat)) memset(r, 0, sizeof(*r));
    return;
  }
  strcpy(r->chat, chat);
  r->visit = ++s_visit;
  r->count = window->count < RECENT_ROWS ? window->count : RECENT_ROWS;
  memcpy(r->rows, rows + window->count - r->count, r->count * sizeof(*rows));
}

void recent_clear(void) {
  memset(s_recent, 0, sizeof(s_recent));
  s_visit = 0;
}
