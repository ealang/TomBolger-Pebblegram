#include "recent.h"
#include <assert.h>
#include <string.h>

int main(void) {
  PgWindow page = { .count = 9, .ready = true };
  Bubble src[9] = {0}, out[RECENT_ROWS];
  for (int i = 0; i < 9; ++i) src[i].id = i + 1;
  strcpy(src[8].preview, "First");
  assert(!recent_restore("g:1", out));
  recent_save("g:1", &page, src);
  strcpy(src[8].preview, "Second");
  recent_save("u:1", &page, src);
  assert(recent_restore("g:1", out) == 3);
  assert(out[0].id == 7 && out[1].id == 8 && out[2].id == 9);
  assert(!strcmp(out[2].preview, "First"));
  assert(recent_restore("u:1", out) == 3 && !strcmp(out[2].preview, "Second"));

  // A history page and a partially received replacement must not displace the tail.
  page.newer = true;
  recent_save("g:1", &page, src);
  page.newer = false;
  page.ready = false;
  recent_save("g:1", &page, src);
  assert(recent_restore("g:1", out) == 3 && !strcmp(out[2].preview, "First"));

  page.ready = true;
  page.count = 1;
  recent_save("g:2", &page, src);
  assert(recent_restore("u:1", out) == 3);
  assert(!recent_restore("g:3", out));
  recent_save("g:3", &page, src);
  assert(!recent_restore("g:1", out));
  assert(recent_restore("g:2", out) == 1 && out[0].id == 1);
  assert(recent_restore("u:1", out) == 3);
  assert(recent_restore("g:3", out) == 1);

  // A shorter or empty chat replaces all old previews, not just the first.
  recent_save("u:1", &page, src);
  assert(recent_restore("u:1", out) == 1 && out[0].id == 1);
  page.count = 0;
  recent_save("u:1", &page, src);
  assert(!recent_restore("u:1", out));
  assert(recent_restore("g:3", out) == 1);
  return 0;
}
