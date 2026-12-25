#include "compose.h"
#include "media.h"
#include "list.h"
#include "thread.h"
#include "reader.h"
#include "recent.h"
#include "message_keys.auto.h"
#include <string.h>

static Window *s_window;
static Layer *s_header;
static MenuLayer *s_menu;
static PgModel s_model;
static AppTimer *s_timeout, *s_send;
static char s_target[24];
static uint32_t s_through;
static bool s_forward, s_restart, s_waiting, s_exiting;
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

static void send_view(void *context) {
  s_send = NULL;
  DictionaryIterator *out;
  if (app_message_outbox_begin(&out) != APP_MSG_OK) {
    s_send = app_timer_register(100, send_view, NULL);
    return;
  }
  if (pg_request(&s_model, out, s_target, s_through, s_restart)) {
    if (s_forward) dict_write_uint32(out, MESSAGE_KEY_Index, 1);
    app_message_outbox_send();
  }
  s_waiting = s_target[0] != 0;
  deadline(s_waiting || s_restart ? 5000 : 0);
}

static void restart(void *context) {
  s_timeout = NULL;
  s_restart = true;
  if (!s_send) send_view(NULL);
}

static void navigate(const char *chat, uint32_t through, bool forward) {
  if (s_exiting) return;
  strcpy(s_target, chat);
  s_through = through;
  s_forward = forward;
  s_restart = false;
  if (s_send) app_timer_cancel(s_send);
  send_view(NULL);
}

static void failed(DictionaryIterator *out, AppMessageResult result, void *ctx) {
  if (compose_failed(out, result)) return;
  if (dict_find(out, MESSAGE_KEY_ImageToken) || dict_find(out, MESSAGE_KEY_ImageTransferId)) return;
  deadline(300);
}

#ifdef LAB_SIMULATOR
// Only the simulator sends this command. The mock data itself lives on the phone.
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

#endif

static void select_row(MenuLayer *menu, MenuIndex *index, void *data) {
  if (index->row < s_model.list.count)
    thread_open(&s_model, &s_model.chats[index->row], navigate);
  else deadline(1);
}

static void burst(MenuLayer *menu, MenuIndex *index, void *data) {
#ifdef LAB_SIMULATOR
  simulate(index, 12);
#else
  deadline(1);
#endif
}

#ifndef LAB_SIMULATOR
static uint8_t setting(DictionaryIterator *in, uint32_t key, uint8_t fallback) {
  Tuple *t = dict_find(in, key);
  return t && (t->type == TUPLE_UINT || t->type == TUPLE_INT) ? t->value->uint8 : fallback;
}
#endif

static void receive(DictionaryIterator *in, void *context) {
  if (!s_menu || compose_receive(in) || media_receive(in) || reader_receive(in)) return;
  Tuple *type = dict_find(in, MESSAGE_KEY_Type);
  if (!type || type->type != TUPLE_CSTRING) return;
#ifndef LAB_SIMULATOR
  if (dict_find(in, MESSAGE_KEY_BubbleSize)) {
    thread_set_fonts(setting(in, MESSAGE_KEY_BubbleSize, 1), setting(in, MESSAGE_KEY_BubbleBold, 0),
                     setting(in, MESSAGE_KEY_TextSize, 2), setting(in, MESSAGE_KEY_TextBold, 1));
  }
  if (!strcmp(type->value->cstring, "settings")) return;
#endif
  if (!strcmp(type->value->cstring, "login")) {
    // A logout must also clear the watch's recent, account-specific previews.
    while (window_stack_get_top_window() && window_stack_get_top_window() != s_window)
      window_stack_pop(false);
    deadline(0);
    if (s_send) app_timer_cancel(s_send);
    s_send = NULL;
    s_target[0] = s_restore[0] = 0;
    s_through = 0;
    s_waiting = s_forward = false;
    memset(&s_model, 0, sizeof(s_model));
    recent_clear();
    media_clear();
    Tuple *text = dict_find(in, MESSAGE_KEY_Text);
    Tuple *count = dict_find(in, MESSAGE_KEY_Count);
    Tuple *qr = dict_find(in, MESSAGE_KEY_ImageData);
    list_notice(text && text->type == TUPLE_CSTRING ? text->value->cstring : "",
                count ? count->value->uint8 : 0, qr);
    menu_layer_reload_data(s_menu);
    layer_mark_dirty(menu_layer_get_layer(s_menu));
    return;
  }
  if (!strcmp(type->value->cstring, "failed")) {
    Tuple *view = dict_find(in, MESSAGE_KEY_SyncView);
    Tuple *chat = dict_find(in, MESSAGE_KEY_ChatId);
    if (chat && chat->type == TUPLE_CSTRING && !strcmp(chat->value->cstring, s_target)) {
      if (s_target[0] && (!view || view->value->uint32 != s_model.view)) return;
      deadline(0);
      s_waiting = false;
      if (s_target[0]) thread_failed();
      else {
        list_notice("Refresh failed. Select to retry.", 0, NULL);
        layer_mark_dirty(s_header);
        layer_mark_dirty(menu_layer_get_layer(s_menu));
      }
    }
    return;
  }
  int before = s_model.list.count;
  int row = menu_layer_get_selected_index(s_menu).row;
  char selected[sizeof(s_restore)] = "";
  if (row < before) strcpy(selected, s_model.chats[row].id);
  // A plain MenuLayer pan moves the viewport, not the selection. Anchor on
  // a visible chat other than the one being promoted. Keep the very top fixed.
  ScrollLayer *scroll = menu_layer_get_scroll_layer(s_menu);
  GPoint offset = scroll_layer_get_content_offset(scroll);
  int first = offset.y < 0 ? -offset.y / CHAT_ROW_H : 0;
  char anchor[sizeof(s_restore)] = "";
  if (first > 0 && first < before) {
    Tuple *moving = dict_find(in, MESSAGE_KEY_ChatId);
    if (moving && !strcmp(s_model.chats[first].id, moving->value->cstring)) first++;
    if (first < before) strcpy(anchor, s_model.chats[first].id);
  }
  PgChange change = pg_apply(&s_model, in);
  if (change == PG_RESYNC) {
    deadline(200);
    return;
  }
  if (change == PG_THREAD) {
    s_waiting = !s_model.thread.ready;
    deadline(s_waiting ? 5000 : 0);
    thread_update();
    return;
  }
  if (change != PG_LIST) return;
  list_notice(NULL, 0, NULL);
  layer_mark_dirty(s_header);
  if (!s_waiting) deadline(s_model.list.ready ? 0 : 5000);
  int count = s_model.list.count;
  if (before && !count && !s_restore[0]) strcpy(s_restore, selected);
  if (count != before) menu_layer_reload_data(s_menu);
  // Do not let a stale highlight pull the viewport back across the list.
  const char *target = s_restore[0] ? s_restore : selected;
  for (int i = 0; i < count; i++) {
    if (anchor[0] && i != first && !strcmp(s_model.chats[i].id, anchor)) {
      offset.y += (first - i) * CHAT_ROW_H;
      scroll_layer_set_content_offset(scroll, offset, false);
    }
    if (!strcmp(s_model.chats[i].id, target)) {
      if (i != row) menu_layer_set_selected_index(s_menu, MenuIndex(0, i), MenuRowAlignNone, false);
      s_restore[0] = 0;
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
  list_notice(NULL, 0, NULL);
  menu_layer_destroy(s_menu);
  s_menu = NULL;
  layer_destroy(s_header);
}

static void redraw(void) {
  if (!s_menu) return;
  layer_mark_dirty(s_header);
  layer_mark_dirty(menu_layer_get_layer(s_menu));
  thread_redraw();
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
  app_message_register_outbox_failed(failed);
  app_message_open(2048, 512);
  media_init(redraw);
  compose_init(redraw);
  deadline(5000);
  app_event_loop();
  s_exiting = true;
  if (s_send) app_timer_cancel(s_send);
  compose_deinit();
  thread_destroy();
  media_clear();
  window_destroy(s_window);
}
