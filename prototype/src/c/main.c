#include "list.h"
#include "message_keys.auto.h"
#include <string.h>

static Window *s_window;
static Layer *s_header;
static MenuLayer *s_menu;
static PgModel s_model;
static AppTimer *s_timeout;
static char s_restore[sizeof(s_model.chats[0].id)];

static uint16_t rows(MenuLayer *menu, uint16_t section, void *data) {
  return s_model.list.count ? s_model.list.count : 1;
}

static int16_t height(MenuLayer *menu, MenuIndex *index, void *data) {
  return s_model.list.count ? CHAT_ROW_H : layer_get_bounds(menu_layer_get_layer(menu)).size.h;
}

static void restart(void *context);

static void deadline(int ms) {
  if (s_timeout) app_timer_cancel(s_timeout);
  s_timeout = ms ? app_timer_register(ms, restart, NULL) : NULL;
}

static void restart(void *context) {
  s_timeout = NULL;
  DictionaryIterator *out;
  if (app_message_outbox_begin(&out) == APP_MSG_OK &&
      pg_request(&s_model, out, NULL, 0, true)) {
    app_message_outbox_send();
  }
  deadline(5000);
}

// Only the lab sends this command. The mock data itself lives on the phone.
static void simulate(MenuIndex *index, int count) {
  if (!s_model.list.count) {
    deadline(1);
    return;
  }
  if (index->row >= s_model.list.count) return;
  DictionaryIterator *out;
  if (app_message_outbox_begin(&out) != APP_MSG_OK) return;
  dict_write_cstring(out, MESSAGE_KEY_Command, "simulate");
  dict_write_cstring(out, MESSAGE_KEY_ChatId, s_model.chats[index->row].id);
  dict_write_uint32(out, MESSAGE_KEY_Count, count);
  app_message_outbox_send();
}

static void select_row(MenuLayer *menu, MenuIndex *index, void *data) {
  simulate(index, 1);
}

static void burst(MenuLayer *menu, MenuIndex *index, void *data) {
  simulate(index, 12);
}

static void receive(DictionaryIterator *in, void *context) {
  if (!s_menu) return;
  int before = s_model.list.count;
  int row = menu_layer_get_selected_index(s_menu).row;
  char selected[sizeof(s_restore)] = "";
  if (row < before) strcpy(selected, s_model.chats[row].id);
  PgChange change = pg_apply(&s_model, in);
  if (change == PG_RESYNC) {
    deadline(200);
    return;
  }
  if (change != PG_LIST) return;
  deadline(s_model.list.ready ? 0 : 5000);
  int count = s_model.list.count;
  if (before && !count && !s_restore[0]) strcpy(s_restore, selected);
  if (count != before) menu_layer_reload_data(s_menu);
  // The selected conversation follows its ID through reorders, not its index.
  const char *target = s_restore[0] ? s_restore : selected;
  for (int i = 0; i < count; i++) {
    if (!strcmp(s_model.chats[i].id, target)) {
      if (i != row) menu_layer_set_selected_index(s_menu, MenuIndex(0, i), MenuRowAlignCenter, false);
      s_restore[0] = 0;
      break;
    }
  }
  if (s_model.list.ready) s_restore[0] = 0;
  layer_mark_dirty(menu_layer_get_layer(s_menu));
}

static void dropped(AppMessageResult reason, void *context) {
  deadline(200);
}

static void load(Window *window) {
  Layer *root = window_get_root_layer(window);
  GRect bounds = layer_get_bounds(root);
  s_header = layer_create(GRect(0, 0, bounds.size.w, HEADER_H));
  layer_set_update_proc(s_header, draw_header);
  layer_add_child(root, s_header);
  s_menu = menu_layer_create(GRect(0, HEADER_H, bounds.size.w, bounds.size.h - HEADER_H));
  menu_layer_set_center_focused(s_menu, false);
  menu_layer_set_callbacks(s_menu, &s_model, (MenuLayerCallbacks){
    .get_num_rows = rows, .get_cell_height = height, .draw_row = draw_row,
    .select_click = select_row, .select_long_click = burst,
  });
  menu_layer_set_click_config_onto_window(s_menu, window);
  layer_add_child(root, menu_layer_get_layer(s_menu));
}

static void unload(Window *window) {
  deadline(0);
  menu_layer_destroy(s_menu);
  s_menu = NULL;
  layer_destroy(s_header);
}

int main(void) {
  s_window = window_create();
  window_set_window_handlers(s_window, (WindowHandlers){ .load = load, .unload = unload });
  window_stack_push(s_window, true);
#ifdef _PBL_API_EXISTS_app_touch_navigation_enable
  app_touch_navigation_enable(true);
#endif
  app_message_register_inbox_received(receive);
  app_message_register_inbox_dropped(dropped);
  app_message_open(2048, 256);
  deadline(5000);
  app_event_loop();
  window_destroy(s_window);
}
