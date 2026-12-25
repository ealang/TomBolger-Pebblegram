#include "quick_replies.h"
#include <string.h>

#define MAX_REPLIES 12
#define MARGIN PBL_IF_ROUND_ELSE(24, 8)

static char *s_lines;
static const char *s_items[MAX_REPLIES];
static int16_t s_heights[MAX_REPLIES];
static uint16_t s_count;
static Window *s_window;
static MenuLayer *s_menu;
static void (*s_selected)(const char *);

void quick_replies_close(void) {
  if (s_window) window_stack_remove(s_window, false);
}

void quick_replies_set(const char *lines) {
  // Never change the meaning of a selection underneath the user's finger.
  quick_replies_close();
  free(s_lines);
  s_lines = NULL;
  s_count = 0;
  if (!lines || !*lines) return;
  size_t bytes = strlen(lines) + 1;
  if (bytes > MAX_REPLIES * (QUICK_REPLY_BYTES + 1)) return;
  s_lines = malloc(bytes);
  if (!s_lines) return;
  memcpy(s_lines, lines, bytes);
  char *item = s_lines;
  while (item) {
    char *next = strchr(item, '\n');
    if (next) *next++ = 0;
    if (!*item || strlen(item) > QUICK_REPLY_BYTES || s_count == MAX_REPLIES) {
      s_count = 0;
      return;
    }
    s_items[s_count++] = item;
    item = next;
  }
}

bool quick_replies_available(void) { return s_count != 0; }

static uint16_t rows(MenuLayer *menu, uint16_t section, void *context) { return s_count; }

static int16_t height(MenuLayer *menu, MenuIndex *index, void *context) {
  return s_heights[index->row];
}

static GFont font(void) { return fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD); }

static void draw(GContext *ctx, const Layer *cell, MenuIndex *index, void *context) {
  GRect r = layer_get_bounds(cell);
  graphics_draw_text(ctx, s_items[index->row], font(),
      GRect(MARGIN, 7, r.size.w - 2 * MARGIN, r.size.h - 7),
      GTextOverflowModeWordWrap, GTextAlignmentCenter, NULL);
}

static void choose(MenuLayer *menu, MenuIndex *index, void *context) {
  if (index->row >= s_count) return;
  const char *text = s_items[index->row];
  void (*selected)(const char *) = s_selected;
  s_selected = NULL;
  quick_replies_close();
  selected(text);
}

static void unload(Window *window) {
  menu_layer_destroy(s_menu);
  window_destroy(window);
  s_window = NULL;
  if (s_selected) s_selected(NULL);
}

bool quick_replies_open(void (*selected)(const char *)) {
  if (s_window || !s_count) return false;
  s_window = window_create();
  if (!s_window) return false;
  Layer *root = window_get_root_layer(s_window);
  GRect bounds = layer_get_bounds(root);
  s_menu = menu_layer_create(bounds);
  if (!s_menu) {
    window_destroy(s_window);
    s_window = NULL;
    return false;
  }
  s_selected = selected;
  for (int i = 0; i < s_count; i++) {
    GSize size = graphics_text_layout_get_content_size(s_items[i], font(),
        GRect(0, 0, bounds.size.w - 2 * MARGIN, 512), GTextOverflowModeWordWrap, GTextAlignmentCenter);
    s_heights[i] = size.h + 18;
  }
  menu_layer_set_center_focused(s_menu, PBL_IF_ROUND_ELSE(true, false));
  menu_layer_set_callbacks(s_menu, NULL, (MenuLayerCallbacks){
    .get_num_rows = rows, .get_cell_height = height, .draw_row = draw, .select_click = choose
  });
  menu_layer_set_click_config_onto_window(s_menu, s_window);
  layer_add_child(root, menu_layer_get_layer(s_menu));
  window_set_window_handlers(s_window, (WindowHandlers){.unload = unload});
  window_stack_push(s_window, false);
  return true;
}
