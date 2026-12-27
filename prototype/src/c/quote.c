#include "compose.h"
#ifdef LIVE_MIC
#include "quote.h"
#include "reader.h"
#include "long_text_window.h"
#include "list.h"
#include "voice.h"
#include <string.h>

// The phone keeps the complete draft. Only the rolling banner lives here.
static Window *s_window;
static Layer *s_title;
static const char *s_label;
static char s_preview[96];
static bool s_at_limit;
#define TITLE_PAD PBL_IF_ROUND_ELSE(66, 8)
#define TITLE_FONT fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD)
// Round text already has a top inset; put the header inside it.
#define TOP PBL_IF_ROUND_ELSE(0, HEADER_H)

static void header(Layer *layer, GContext *ctx) {
  GRect r = layer_get_bounds(layer);
  graphics_context_set_fill_color(ctx, GColorCobaltBlue);
  graphics_fill_rect(ctx, r, 0, GCornerNone);
  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, s_label, TITLE_FONT,
      GRect(TITLE_PAD, PBL_IF_ROUND_ELSE(10, 3), r.size.w - 2 * TITLE_PAD, 23),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
}

static void title(const char *label) {
  s_label = label;
  layer_mark_dirty(s_title);
}

// Keep only a single line here. Deltas can continue a word, so never
// insert a separator between them.
void quote_preview(const char *delta) {
  if (!s_window || s_at_limit) return;
  size_t used = strlen(s_preview), add = strlen(delta);
  if (add >= sizeof(s_preview)) {
    delta += add - (sizeof(s_preview) - 1);
    used = 0;
  } else if (used + add >= sizeof(s_preview)) {
    size_t keep = sizeof(s_preview) - 1 - add;
    memmove(s_preview, s_preview + used - keep, keep);
    used = keep;
  }
  strcpy(s_preview + used, delta);
  for (char *p = s_preview + used; *p; ++p) {
    if (*p == '\n' || *p == '\r' || *p == '\t') *p = ' ';
  }

  GFont font = TITLE_FONT;
  int width = layer_get_bounds(s_title).size.w - 2 * TITLE_PAD;
  char *start = s_preview;
  while ((*start & 0xc0) == 0x80 || *start == ' ') ++start;
  while (*start && graphics_text_layout_get_content_size(start, font, GRect(0, 0, 2048, 50),
      GTextOverflowModeWordWrap, GTextAlignmentLeft).w > width) {
    char *next = strchr(start, ' ');
    while (next && *next == ' ') ++next;
    if (next && *next) start = next;
    else do { ++start; } while ((*start & 0xc0) == 0x80);
  }
  memmove(s_preview, start, strlen(start) + 1);
  title(*s_preview ? s_preview : "Quote reply");
}

void quote_limit_reached(void) {
  if (!s_window) return;
  s_at_limit = true;  // Don't let the last transcript fragment replace the prompt.
  title("Select to send");
}

bool quote_active(void) { return s_window != NULL; }

static void remove_banner(void) {
  s_window = NULL;
  layer_destroy(s_title);
}

void quote_detach(void) {
  if (!s_window) return;
  // Back or an unexpected reader close is never permission to send.
  remove_banner();
  voice_cancel();
}

void quote_close(void) {
  if (!s_window) return;
  remove_banner();
  long_text_window_close();
}

void quote_layout(void) {
  if (!s_window) return;
  GRect clear = layer_get_unobstructed_bounds(window_get_root_layer(s_window));
  long_text_layer_set_height(long_text_window_get_layer(), clear.origin.y + clear.size.h - TOP);
}

static void select_click(ClickRecognizerRef recognizer, void *context) {
  // Return to chat now. The normal compose handler sends after the tail.
  quote_close();
  voice_stop();
}

static void back_click(ClickRecognizerRef recognizer, void *context) {
  quote_detach();
  reader_resume();
}

static void clicks(void *context) {
  window_single_click_subscribe(BUTTON_ID_BACK, back_click);
  window_single_click_subscribe(BUTTON_ID_SELECT, select_click);
}

bool quote_open(void) {
  LongTextLayer *reader = long_text_window_get_layer();
  if (!reader) return false;
  Window *window = window_stack_get_top_window();
  Layer *root = window_get_root_layer(window);
  s_title = layer_create(GRect(0, 0, layer_get_bounds(root).size.w, HEADER_H));
  if (!s_title) return false;
  s_window = window;
  s_preview[0] = 0;
  s_at_limit = false;
  layer_set_update_proc(s_title, header);
  layer_add_child(root, s_title);
  title("Quote reply");

  // Keep the original document, its fetch in progress and its scroll offset.
  ScrollLayer *scroll = long_text_layer_get_scroll_layer(reader);
  scroll_layer_set_callbacks(scroll, (ScrollLayerCallbacks){.click_config_provider = clicks});
  scroll_layer_set_click_config_onto_window(scroll, window);
  Layer *original = scroll_layer_get_layer(scroll);
  GRect frame = layer_get_frame(original);
  frame.origin.y = TOP;
  layer_set_frame(original, frame);
  quote_layout();
  return true;
}
#endif
