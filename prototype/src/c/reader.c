#include "reader.h"
#include "long_text_window.h"
#include "message_keys.auto.h"
#include <string.h>

// The shared window owns display and input. Keep just enough information
// to fetch the next range even if the active conversation changes.
static AppTimer *s_timer;
static char s_chat[24];
static uint32_t s_id, s_used, s_total;
static int s_tries;

static LongTextLayer *s_target;

void reader_detach(void) {
  s_target = NULL;
  if (s_timer) app_timer_cancel(s_timer);
  s_timer = NULL;
}

static void closed(void *context) { reader_detach(); }

static void show_error(const char *message) {
  if (s_target) {
    long_text_layer_set_text(s_target, message);
    return;
  }
  if (!long_text_window_set_text(message)) {
    // If the old document filled the heap, release it before retrying.
    long_text_window_close();
    long_text_window_open(message, NULL, NULL, NULL);
  }
}

static void request(void *context) {
  s_timer = NULL;
  if (s_used >= s_total) return;
  if (++s_tries > 4) {
    show_error("Could not finish loading. Go back and reopen the message.");
    return;
  }
  DictionaryIterator *out;
  if (app_message_outbox_begin(&out) == APP_MSG_OK) {
    dict_write_cstring(out, MESSAGE_KEY_Command, "get_text");
    dict_write_cstring(out, MESSAGE_KEY_ChatId, s_chat);
    dict_write_uint32(out, MESSAGE_KEY_MessageId, s_id);
    dict_write_uint32(out, MESSAGE_KEY_Index, s_used);
    app_message_outbox_send();
    s_timer = app_timer_register(3500, request, NULL);
  } else {
    s_timer = app_timer_register(250, request, NULL);
  }
}

bool reader_receive(DictionaryIterator *in) {
  Tuple *type = dict_find(in, MESSAGE_KEY_Type);
  if (!type || strcmp(type->value->cstring, "body")) return false;
  Tuple *chat = dict_find(in, MESSAGE_KEY_ChatId);
  Tuple *id = dict_find(in, MESSAGE_KEY_MessageId);
  Tuple *offset = dict_find(in, MESSAGE_KEY_Index);
  Tuple *total = dict_find(in, MESSAGE_KEY_SyncBytes);
  Tuple *chunk = dict_find(in, MESSAGE_KEY_Text);
  if (!s_timer || !chat || !id || !offset || !total || !chunk ||
      strcmp(chat->value->cstring, s_chat) || id->value->uint32 != s_id ||
      offset->value->uint32 != s_used) return true;
  app_timer_cancel(s_timer);
  s_timer = NULL;
  const char *body = (const char *)chunk->value;
  if (total->value->uint32 != s_total || chunk->type != TUPLE_CSTRING ||
      chunk->length < 2 || chunk->length > s_total - s_used + 1 ||
      body[chunk->length - 1] ||
      strlen(body) + 1 != chunk->length) {
    show_error("Message changed. Go back and reopen it.");
    return true;
  }
  if (!(s_target ? long_text_layer_append(s_target, body) : long_text_window_append(body))) {
    show_error("Could not display the entire message.");
    return true;
  }
  s_used += chunk->length - 1;
  s_tries = 0;
  request(NULL);
  return true;
}

void reader_open(const char *chat, const PgMessage *message, GFont font) {
  if (message->text_bytes > 16384) {
    long_text_window_open("Message exceeds 16 KiB.", font, NULL, NULL);
    return;
  }
  if (!long_text_window_open(message->text, font, closed, NULL)) {
    long_text_window_open("Could not open message.", NULL, NULL, NULL);
    return;
  }
  reader_fetch(chat, message, NULL);
}

void reader_fetch(const char *chat, const PgMessage *message, LongTextLayer *target) {
  reader_detach();
  s_target = target;
  strcpy(s_chat, chat);
  s_id = message->id;
  s_used = strlen(message->text);
  s_total = message->text_bytes;
  s_tries = 0;
  request(NULL);
}
