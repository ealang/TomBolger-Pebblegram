// Replay real JS packets in the native receiver without the SDK or a phone.
#include "pg_model.h"
#include "message_keys.auto.h"
#include <stdio.h>
#include <assert.h>

static PgModel model;
static DictionaryIterator dict;

static void navigate(const char *id, int through, bool restart, int view) {
  dict.count = 0;
  assert(pg_request(&model, &dict, id, through, restart));
  assert(!strcmp(dict_find(&dict, MESSAGE_KEY_Command)->value->cstring,
                 restart ? "sync_start" : "sync_view"));
  assert(!strcmp(dict_find(&dict, MESSAGE_KEY_ChatId)->value->cstring, id));
  assert(dict_find(&dict, MESSAGE_KEY_SyncView)->value->int32 == view);
  assert(dict_find(&dict, MESSAGE_KEY_MessageId)->value->int32 == through);
}

int main(void) {
  printf("PgModel: %zu bytes\n", sizeof(model));
  #include "trace.inc"
  return 0;
}
