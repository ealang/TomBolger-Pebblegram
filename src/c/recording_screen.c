// Reusable watch-only Recording window: no microphone or AppMessage ownership.
#include <pebble.h>
#include "recording_screen.h"

#define TRANSCRIPT_LIMIT (16 * 1024)
#define PREVIEW_SIZE 1024
#define ROUND_INSET 8

static Window *s_window;
static TextLayer *s_live_layer;
static RecordingText s_text;
static size_t s_preview_start;
static char s_preview[PREVIEW_SIZE];
static char s_hint[120];
static RecordingDone s_done;
static void *s_context;

bool recording_text_append(RecordingText *text, const char *delta) {
  size_t add = strlen(delta);
  size_t need = text->length + add + 1;
  if (!add) return true;
  if (need > TRANSCRIPT_LIMIT) return false;
  if (need > text->capacity) {
    size_t capacity = text->capacity ? text->capacity : 512;
    while (capacity < need) capacity *= 2;
    char *next = realloc(text->data, capacity);
    if (!next) return false;
    text->data = next;
    text->capacity = capacity;
  }
  memcpy(text->data + text->length, delta, add + 1);
  text->length += add;
  return true;
}

void recording_text_clear(RecordingText *text) {
  free(text->data);
  *text = (RecordingText){0};
}

static GRect prv_live_frame(void) {
  Layer *root = window_get_root_layer(s_window);
  GRect frame = layer_get_unobstructed_bounds(root);
  // The firmware keeps the entire mic strip outside this rectangle, even
  // after its icon shrinks. Use the rectangle rather than lay out a notch.
  const int side = 5;
  frame.origin.x += side;
  frame.origin.y += 2;
  const int inset = side * 2;
  frame.size.w = frame.size.w > inset ? frame.size.w - inset : 1;
  frame.size.h = frame.size.h > 4 ? frame.size.h - 4 : 1;
  return frame;
}

static void prv_advance_preview(size_t bytes) {
  s_preview_start += bytes;
  // Offset must land at a UTF-8 character boundary. Prefer the next space,
  // but don't skip a whole long word or a language written without spaces.
  while ((s_text.data[s_preview_start] & 0xc0) == 0x80) {
    s_preview_start++;
  }
  for (size_t i = s_preview_start; i < s_text.length && i < s_preview_start + 24; i++) {
    if (s_text.data[i] == ' ' || s_text.data[i] == '\n') {
      s_preview_start = i + 1;
      break;
    }
  }
}

void recording_screen_layout(void) {
  if (!s_live_layer) return;
  Layer *layer = text_layer_get_layer(s_live_layer);
  GRect frame = prv_live_frame();
  layer_set_frame(layer, frame);
  if (!s_text.length) {
    text_layer_set_text(s_live_layer, s_hint);
    return;
  }

  // Let Pebble measure with the same font and circular flow used for
  // drawing. Briefly give it extra height so overflow is measurable.
  GSize measure = GSize(frame.size.w, frame.size.h + 48);
  text_layer_set_size(s_live_layer, measure);
  for (;;) {
    size_t remaining = s_text.length - s_preview_start;
    if (remaining >= sizeof(s_preview) - 5) {
      prv_advance_preview(remaining / 3);
      continue;
    }
    snprintf(s_preview, sizeof(s_preview), "%s%s", s_preview_start ? "... " : "",
             s_text.data + s_preview_start);
    text_layer_set_text(s_live_layer, s_preview);
    if (remaining <= 4 || text_layer_get_content_size(s_live_layer).h <= frame.size.h) {
      break;
    }
    prv_advance_preview(remaining / 3);
  }
  layer_set_frame(layer, frame);
}

void recording_screen_append(const char *delta) {
  if (!s_window) return;
  if (!recording_text_append(&s_text, delta)) {
    recording_screen_finish(RecordingError, "Transcript is full.");
    return;
  }
  recording_screen_layout();
}

void recording_screen_set_hint(const char *hint) {
  if (!s_window) return;
  snprintf(s_hint, sizeof(s_hint), "%s", hint ? hint : "");
  recording_screen_layout();
}

static void prv_select(ClickRecognizerRef recognizer, void *context) {
  recording_screen_finish(RecordingSuccess, NULL);
}

static void prv_back(ClickRecognizerRef recognizer, void *context) {
  recording_screen_finish(RecordingCancelled, NULL);
}

static void prv_click_config(void *context) {
  window_single_click_subscribe(BUTTON_ID_SELECT, prv_select);
  window_single_click_subscribe(BUTTON_ID_BACK, prv_back);
}

static void prv_load(Window *window) {
  s_live_layer = text_layer_create(prv_live_frame());
  text_layer_set_font(s_live_layer,
      fonts_get_system_font(PBL_IF_BW_ELSE(FONT_KEY_GOTHIC_18_BOLD, FONT_KEY_GOTHIC_24_BOLD)));
  text_layer_set_background_color(s_live_layer, GColorClear);
  text_layer_set_text_alignment(s_live_layer, PBL_IF_ROUND_ELSE(GTextAlignmentCenter, GTextAlignmentLeft));
  layer_add_child(window_get_root_layer(window), text_layer_get_layer(s_live_layer));
#if defined(PBL_ROUND)
  text_layer_enable_screen_text_flow_and_paging(s_live_layer, ROUND_INSET);
#endif
  recording_screen_layout();
}

static void prv_unload(Window *window) {
  text_layer_destroy(s_live_layer);
  s_live_layer = NULL;
}

bool recording_screen_open(RecordingDone done, void *context) {
  if (s_window || !done) return false;
  s_window = window_create();
  if (!s_window) return false;
  s_done = done;
  s_context = context;
  s_preview_start = 0;
  s_hint[0] = '\0';
  window_set_window_handlers(s_window, (WindowHandlers){.load = prv_load, .unload = prv_unload});
  window_set_click_config_provider(s_window, prv_click_config);
  window_stack_push(s_window, true);
  return true;
}

void recording_screen_destroy(void) {
  if (s_window) {
    window_stack_remove(s_window, false);
    window_destroy(s_window);
    s_window = NULL;
  }
  recording_text_clear(&s_text);
}

void recording_screen_finish(RecordingStatus status, const char *error) {
  if (!s_window) return;
  RecordingDone done = s_done;
  void *context = s_context;
  RecordingResult result = {.status = status, .text = s_text, .error = error};
  s_text = (RecordingText){0};
  recording_screen_destroy();
  if (status == RecordingCancelled) recording_text_clear(&result.text);
  done(result, context);
}
