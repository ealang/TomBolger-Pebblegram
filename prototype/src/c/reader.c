#include "reader.h"
#include "long_text_layer.h"
#include "message_keys.auto.h"
#include <string.h>

static Window *s_window;
static LongTextLayer *s_reader;
static GFont s_font;
static TextLayer *s_error;
static AppTimer *s_timer;
static char s_prefix[sizeof(((PgMessage *)0)->text)], s_chat[24];
static uint32_t s_id, s_used, s_total;
static int s_tries;

static void show_error(const char *message) {
  if (s_reader) {
    ScrollLayer *scroll = long_text_layer_get_scroll_layer(s_reader);
    layer_set_hidden(scroll_layer_get_layer(scroll), true);
  }
  Layer *root = window_get_root_layer(s_window);
  GRect b = layer_get_bounds(root);
  s_error = text_layer_create(GRect(8, b.size.h / 3, b.size.w - 16, b.size.h * 2 / 3));
  if (!s_error) return;
  text_layer_set_text_alignment(s_error, GTextAlignmentCenter);
  text_layer_set_font(s_error, fonts_get_system_font(FONT_KEY_GOTHIC_18));
  text_layer_set_text(s_error, message);
  layer_add_child(root, text_layer_get_layer(s_error));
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
  if (!long_text_layer_append(s_reader, body)) {
    show_error("Could not display the entire message.");
    return true;
  }
  s_used += chunk->length - 1;
  s_tries = 0;
  request(NULL);
  return true;
}

static void load(Window *window) {
  if (s_total > 16384) {
    show_error("Message exceeds 16 KiB.");
    return;
  }
  GRect bounds = layer_get_bounds(window_get_root_layer(window));
  s_reader = long_text_layer_create(window, bounds, s_font, s_prefix, 2);
  if (!s_reader) {
    show_error("Could not open message.");
    return;
  }
  request(NULL);
}

static void unload(Window *window) {
  if (s_timer) app_timer_cancel(s_timer);
  s_timer = NULL;
  window_set_click_config_provider(window, NULL);
  if (s_error) text_layer_destroy(s_error);
  s_error = NULL;
  long_text_layer_destroy(s_reader);
  s_reader = NULL;
}

void reader_set_font(GFont font) {
  if (s_reader && !s_error) long_text_layer_set_font(s_reader, font);
}

void reader_open(const char *chat, const PgMessage *message, GFont font) {
  s_font = font;
  if (!s_window) {
    s_window = window_create();
    if (!s_window) return;
    window_set_background_color(s_window, GColorWhite);
    window_set_window_handlers(s_window, (WindowHandlers){.load = load, .unload = unload});
  }
  strcpy(s_chat, chat);
  s_id = message->id;
  s_used = strlen(message->text);
  s_total = message->text_bytes;
  s_tries = 0;
  memcpy(s_prefix, message->text, s_used + 1);
  window_stack_push(s_window, false);
}

void reader_destroy(void) {
  if (s_window) window_destroy(s_window);
}
