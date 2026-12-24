#include "pg_model.h"
#include "message_keys.auto.h"
#include <string.h>

bool pg_request(PgModel *m, DictionaryIterator *out, const char *chat,
                uint32_t through, bool restart) {
  if (!chat) chat = "";
  if (strlen(chat) >= sizeof(m->chat_id)) return false;
  uint32_t view = m->view >= 0x7fffffff ? 1 : m->view + 1;
  if (dict_write_cstring(out, MESSAGE_KEY_Command, restart ? "sync_start" : "sync_view") ||
      dict_write_cstring(out, MESSAGE_KEY_ChatId, chat) ||
      dict_write_uint32(out, MESSAGE_KEY_SyncView, view) ||
      dict_write_uint32(out, MESSAGE_KEY_MessageId, through)) return false;
  if (strcmp(chat, m->chat_id)) {
    m->thread = (PgWindow){0};
    strcpy(m->chat_id, chat);
  }
  m->view = view;
  return true;
}

static const char *string_field(DictionaryIterator *in, uint32_t key) {
  Tuple *t = dict_find(in, key);
  if (!t || t->type != TUPLE_CSTRING || !t->length) return NULL;
  // The SDK declares the trailing cstring as char[0]. Validate the payload
  // using its actual tuple length before passing it to any string function.
  const char *text = (const char *)t->value;
  return text[t->length - 1] == 0 ? text : NULL;
}

static int32_t number_field(DictionaryIterator *in, uint32_t key) {
  Tuple *t = dict_find(in, key);
  if (!t || (t->type != TUPLE_UINT && t->type != TUPLE_INT)) return -1;
  switch (t->length) {
    case 1: return t->type == TUPLE_UINT ? t->value->uint8 : t->value->int8;
    case 2: return t->type == TUPLE_UINT ? t->value->uint16 : t->value->int16;
    case 4: return t->value->int32;
    default: return -1;
  }
}

#define STR(k) string_field(in, MESSAGE_KEY_##k)
#define NUM(k) number_field(in, MESSAGE_KEY_##k)
#define COPY(field, k) do { \
  const char *s = STR(k); \
  if (!s || strlen(s) >= sizeof(field)) return false; \
  strcpy(field, s); \
} while (0)
#define GET(field, k) do { \
  int32_t n = NUM(k); \
  if (n < 0) return false; \
  field = n; \
} while (0)

static bool read_chat(PgChat *c, DictionaryIterator *in) {
  COPY(c->id, ChatId);
  COPY(c->title, Sender);
  COPY(c->preview, Text);
  COPY(c->avatar, ImageToken);
  GET(c->unread, UnreadCount);
  GET(c->last_id, MessageId);
  GET(c->time, SyncTime);
  GET(c->flags, SyncFlags);
  return true;
}

static bool read_message(PgMessage *m, DictionaryIterator *in) {
  GET(m->id, MessageId);
  GET(m->time, SyncTime);
  GET(m->flags, SyncFlags);
  GET(m->text_bytes, SyncBytes);
  GET(m->reply_to, ReplyTo);
  GET(m->width, ImageWidth);
  GET(m->height, ImageHeight);
  COPY(m->sender, Sender);
  COPY(m->text, Text);
  COPY(m->reactions, Reactions);
  COPY(m->image, ImageToken);
  COPY(m->reply_sender, ReplySender);
  COPY(m->reply_text, ReplyText);
  COPY(m->forward_sender, ForwardSender);
  COPY(m->forward_text, ForwardText);
  return m->text_bytes >= strlen(m->text);
}

// Move/replace by identity. Removal of a missing row and replay of the same
// upsert are harmless. Validate first, so bad input never half-writes a row.
static bool splice_row(PgWindow *w, void *base, size_t size, int capacity,
                       int old, int index, const void *row) {
  int count = w->count - (old >= 0);
  if (row && (index < 0 || index > count || count >= capacity)) return false;
  char *p = base;
  if (old >= 0) {
    memmove(p + old * size, p + (old + 1) * size, (count - old) * size);
  }
  if (row) {
    memmove(p + (index + 1) * size, p + index * size, (count - index) * size);
    memcpy(p + index * size, row, size);
    count++;
  }
  w->count = count;
  w->ready = false;
  return true;
}

PgChange pg_apply(PgModel *m, DictionaryIterator *in) {
  int32_t view = NUM(SyncView);
  if (view < 0) return PG_IGNORE;
  const char *type = STR(Type), *chat = STR(ChatId);
  if (!type || !chat) return PG_RESYNC;
  if (view && ((uint32_t)view != m->view || !*m->chat_id || strcmp(chat, m->chat_id)))
    return PG_IGNORE;
  PgWindow *w = view ? &m->thread : &m->list;
  if (!strcmp(type, "reset")) {
    *w = (PgWindow){0};
  } else if (!strcmp(type, "done")) {
    int flags = NUM(SyncFlags);
    if (NUM(Count) != w->count || flags < 0 || flags > 3) return PG_RESYNC;
    w->older = flags & 1;
    w->newer = flags & 2;
    w->ready = true;
  } else {
    bool put = !strcmp(type, "put");
    if (!*chat || (!put && strcmp(type, "remove"))) return PG_RESYNC;
    int old = -1, index = NUM(Index);
    if (view) {
      int32_t id = NUM(MessageId);
      PgMessage row;
      if (id <= 0 || (put && !read_message(&row, in))) return PG_RESYNC;
      for (int i = 0; i < w->count; i++)
        if (m->messages[i].id == (uint32_t)id) old = i;
      if (!splice_row(w, m->messages, sizeof(row), 9, old, index, put ? &row : NULL))
        return PG_RESYNC;
    } else {
      PgChat row;
      if (put && !read_chat(&row, in)) return PG_RESYNC;
      for (int i = 0; i < w->count; i++)
        if (!strcmp(m->chats[i].id, chat)) old = i;
      if (!splice_row(w, m->chats, sizeof(row), 20, old, index, put ? &row : NULL))
        return PG_RESYNC;
    }
  }
  return view ? PG_THREAD : PG_LIST;
}
