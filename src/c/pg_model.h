#pragma once

#include <pebble.h>

// The view owns selection, bitmaps and text layout. These records may move
// whenever a packet arrives: keep IDs, not pointers or row numbers.
enum {
  PG_PINNED = 1, PG_MUTED = 2, PG_GROUP = 4, PG_UNREAD_MARK = 8,
  PG_OUTGOING = 16, PG_READ = 32, PG_EDITED = 64
};

typedef struct {
  char id[24], title[48], preview[72], avatar[24];
  uint32_t last_id, time, unread;
  uint8_t flags;
} PgChat;

typedef struct {
  uint32_t id, time, text_bytes, reply_to, width, height;
  char sender[36], text[460], reactions[64], image[24];
  char reply_sender[36], reply_text[96], forward_sender[36], forward_text[96];
  uint8_t flags;
} PgMessage;

typedef struct {
  uint8_t count;
  bool ready, older, newer;
} PgWindow;

typedef struct {
  PgWindow list, thread;
  PgChat chats[20];
  PgMessage messages[9];
  char chat_id[24]; // empty when looking at the list
  uint32_t view;    // changes with every navigation; 0 on the wire means list
} PgModel;

typedef enum { PG_IGNORE, PG_LIST, PG_THREAD, PG_RESYNC } PgChange;

// Zero-initialize once. NULL chat selects the list. through=0 follows latest.
// Use restart on startup or when delivery/application of a packet is uncertain.
bool pg_request(PgModel *model, DictionaryIterator *out, const char *chat,
                uint32_t through, bool restart);
PgChange pg_apply(PgModel *model, DictionaryIterator *in);
