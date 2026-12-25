#include "reader.h"
#include "photo.h"
#include "compose.h"
#ifdef LIVE_MIC
#include "quote.h"
#endif
#include "long_text_window.h"
#include "message_keys.auto.h"
#include <string.h>

// The shared window owns display and input. Keep just enough information
// to fetch the next range even if the active conversation changes.
static AppTimer *s_timer;
static char s_chat[24];
static uint32_t s_id, s_used, s_total;
static int s_tries;

void reader_set_font(GFont font) {
  long_text_window_set_font(font);
}

#ifdef LIVE_MIC
static Window *s_reader;
static AppTimer *s_hold;
static GPoint s_down;

static bool reading(void) {
  return s_reader && window_stack_get_top_window() == s_reader && !quote_active();
}

static void cancel_hold(void) {
  if (s_hold) app_timer_cancel(s_hold);
  s_hold = NULL;
}

static void reply(void *context) {
  s_hold = NULL;
  if (reading()) compose_start(s_chat, s_id);
}

static void held(ClickRecognizerRef recognizer, void *context) {
  cancel_hold();
  reply(NULL);
}

static void back_click(ClickRecognizerRef recognizer, void *context) {
  long_text_window_close();
}

static void clicks(void *context) {
  // The window still overrides Back after the dictation controls are removed.
  window_single_click_subscribe(BUTTON_ID_BACK, back_click);
  window_long_click_subscribe(BUTTON_ID_SELECT, 550, held, NULL);
}

// Reuse the same document, including any loaded photo and current offset.
void reader_resume(void) {
  LongTextLayer *reader = long_text_window_get_layer();
  ScrollLayer *scroll = long_text_layer_get_scroll_layer(reader);
  Layer *layer = scroll_layer_get_layer(scroll);
  GRect frame = layer_get_frame(layer);
  frame.origin.y = 0;
  layer_set_frame(layer, frame);
  long_text_layer_set_height(reader, layer_get_bounds(window_get_root_layer(s_reader)).size.h);
  scroll_layer_set_callbacks(scroll, (ScrollLayerCallbacks){.click_config_provider = clicks});
  scroll_layer_set_click_config_onto_window(scroll, s_reader);
}

// Only a fresh stationary press qualifies. Once a drag starts, pausing
// mid-scroll cannot rearm the hold until the finger lifts and touches again.
void reader_touch(const TouchEvent *event) {
  if (event->type == TouchEvent_Touchdown) {
    cancel_hold();
    if (!reading() || event->non_navigational) return;
    s_down = GPoint(event->x, event->y);
    s_hold = app_timer_register(750, reply, NULL);
  } else if (s_hold && (event->type == TouchEvent_Liftoff || event->non_navigational ||
             abs(event->x - s_down.x) > 8 || abs(event->y - s_down.y) > 8)) {
    cancel_hold();
  }
}
#endif

static void closed(void *context) {
  photo_close();
#ifdef LIVE_MIC
  cancel_hold();
  s_reader = NULL;
  quote_detach();
#endif
  if (s_timer) app_timer_cancel(s_timer);
  s_timer = NULL;
}

static void show_error(const char *message) {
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
  if (!long_text_window_append(body)) {
    show_error("Could not display the entire message.");
    return true;
  }
  s_used += chunk->length - 1;
  s_tries = 0;
  request(NULL);
  return true;
}

void reader_open(const char *chat, const PgMessage *message, GFont font, bool quote) {
  if (message->text_bytes > 16384) {
    long_text_window_open("Message exceeds 16 KiB.", font, NULL, NULL);
    return;
  }
  if (!long_text_window_open(message->text, font, closed, NULL)) {
    long_text_window_open("Could not open message.", NULL, NULL, NULL);
    return;
  }
  strcpy(s_chat, chat);
  s_id = message->id;
  s_used = strlen(message->text);
  s_total = message->text_bytes;
  s_tries = 0;
#ifdef LIVE_MIC
  s_reader = window_stack_get_top_window();
  reader_resume();
#endif
  request(NULL);
  if (message->image[0]) photo_open(message);
#ifdef LIVE_MIC
  if (quote) reply(NULL);
#endif
}
