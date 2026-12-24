#include "reader.h"
#include "message_keys.auto.h"
#include <string.h>

static Window *s_window;
static ScrollLayer *s_scroll;
static TextLayer *s_layer;
static AppTimer *s_timer;
static char *s_text, s_chat[24];
static uint32_t s_id, s_used, s_total;
static int s_tries;

static void render(const char *text) {
  GRect frame = layer_get_frame(text_layer_get_layer(s_layer));
  // Never infer the full height from a clipped TextLayer draw.
  GSize used = graphics_text_layout_get_content_size(text,
      fonts_get_system_font(FONT_KEY_GOTHIC_18), GRect(0, 0, frame.size.w, 30000),
      GTextOverflowModeWordWrap, GTextAlignmentLeft);
  int height = used.h + 8;
  text_layer_set_text(s_layer, text);
  text_layer_set_size(s_layer, GSize(frame.size.w, height));
  int width = layer_get_bounds(scroll_layer_get_layer(s_scroll)).size.w;
  scroll_layer_set_content_size(s_scroll, GSize(width, height + 2 * frame.origin.y));
}

static void request(void *context) {
  s_timer = NULL;
  if (s_used >= s_total) return;
  if (++s_tries > 4) {
    render("Could not finish loading. Go back and reopen the message.");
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
  if (total->value->uint32 != s_total || chunk->type != TUPLE_CSTRING ||
      chunk->length < 2 || chunk->length > s_total - s_used + 1) {
    render("Message changed. Go back and reopen it.");
    return true;
  }
  memcpy(s_text + s_used, chunk->value->cstring, chunk->length);
  s_used += chunk->length - 1;
  s_tries = 0;
  render(s_text);
  request(NULL);
  return true;
}

static void load(Window *window) {
  Layer *root = window_get_root_layer(window);
  GRect b = layer_get_bounds(root);
  int x = PBL_IF_ROUND_ELSE(b.size.w / 8, 5);
  int y = PBL_IF_ROUND_ELSE(b.size.h / 5, 2);
  s_scroll = scroll_layer_create(b);
  scroll_layer_set_shadow_hidden(s_scroll, true);
  scroll_layer_set_click_config_onto_window(s_scroll, window);
  layer_add_child(root, scroll_layer_get_layer(s_scroll));
  s_layer = text_layer_create(GRect(x, y, b.size.w - 2 * x, b.size.h));
  text_layer_set_font(s_layer, fonts_get_system_font(FONT_KEY_GOTHIC_18));
  text_layer_set_overflow_mode(s_layer, GTextOverflowModeWordWrap);
  scroll_layer_add_child(s_scroll, text_layer_get_layer(s_layer));
  if (!s_text) {
    render("Not enough memory to open message.");
    return;
  }
  render(s_text);
  request(NULL);
}

static void unload(Window *window) {
  if (s_timer) app_timer_cancel(s_timer);
  s_timer = NULL;
  text_layer_destroy(s_layer);
  scroll_layer_destroy(s_scroll);
  free(s_text);
  s_text = NULL;
}

void reader_open(const char *chat, const PgMessage *message) {
  if (!s_window) {
    s_window = window_create();
    window_set_window_handlers(s_window, (WindowHandlers){.load = load, .unload = unload});
  }
  strcpy(s_chat, chat);
  s_id = message->id;
  s_used = strlen(message->text);
  s_total = message->text_bytes;
  s_tries = 0;
  s_text = s_total <= 16384 ? malloc(s_total + 1) : NULL;
  if (s_text) memcpy(s_text, message->text, s_used + 1);
  window_stack_push(s_window, false);
}

void reader_destroy(void) {
  if (s_window) window_destroy(s_window);
}
