#include "compose.h"
#include "media.h"
#include "message_keys.auto.h"
#include "thread.h"
#include "reader.h"
#include "long_text_window.h"
#include "recent.h"
#include "list.h"
#include <string.h>

static PgModel *s_model;
static Navigate s_navigate;
static Window *s_window;
static Layer *s_header;
static MenuLayer *s_menu;
static char s_title[48], s_chat[24];
static bool s_group, s_follow, s_reloading, s_older, s_newer, s_changed;
static int s_count;
static bool s_free_scroll;
static AppTimer *s_settle;

// A preview is display-only until the phone supplies the new active window.
static bool s_preview, s_failed;
static uint32_t s_pending_open;
static bool s_pending_quote;
static Bubble s_rows[9];
static uint8_t s_bubble_size = 1, s_reader_size = 2;

static bool s_bubble_bold, s_reader_bold = true;

static GFont message_font(uint8_t size, bool bold) {
  static const char *const regular[] = {
    FONT_KEY_GOTHIC_14, FONT_KEY_GOTHIC_18, FONT_KEY_GOTHIC_24, FONT_KEY_GOTHIC_28
  };
  static const char *const heavy[] = {
    FONT_KEY_GOTHIC_14_BOLD, FONT_KEY_GOTHIC_18_BOLD,
    FONT_KEY_GOTHIC_24_BOLD, FONT_KEY_GOTHIC_28_BOLD
  };
  return fonts_get_system_font(bold ? heavy[size] : regular[size]);
}

void thread_set_fonts(uint8_t bubbles, bool bubble_bold, uint8_t reader, bool reader_bold) {
  if (reader <= 3 && (reader != s_reader_size || reader_bold != s_reader_bold)) {
    s_reader_size = reader;
    s_reader_bold = reader_bold;
    reader_set_font(message_font(reader, reader_bold));
  }
  if (bubbles > 3 || (bubbles == s_bubble_size && bubble_bold == s_bubble_bold)) return;
  s_bubble_size = bubbles;
  s_bubble_bold = bubble_bold;
  // Recent previews cache dimensions, not just strings. Invalidate those
  // dimensions; the active thread reuses the usual anchored update path.
  recent_clear();
  if (s_menu) {
    s_changed = true;
    thread_update();
  }
}

void thread_redraw(void) {
  if (!s_menu) return;
  layer_mark_dirty(s_header);
  layer_mark_dirty(menu_layer_get_layer(s_menu));
}

#define COMPOSE_H 38
static bool can_compose(void) {
#ifdef LAB_SIMULATOR
  return false;
#else
  return !s_newer && (s_count || (!s_changed && !s_failed));
#endif
}

#ifndef LAB_SIMULATOR
static AppTimer *s_read;
static uint32_t s_seen;

static void mark_read(void *ctx) {
  s_read = NULL;
  if (!s_menu || window_stack_get_top_window() != s_window || !s_count || s_preview ||
      !s_follow || s_newer || !s_model->thread.ready || strcmp(s_model->chat_id, s_chat)) return;
  uint32_t last = s_rows[s_count - 1].id;
  if (last <= s_seen) return;
  DictionaryIterator *out;
  if (app_message_outbox_begin(&out) != APP_MSG_OK) {
    s_read = app_timer_register(250, mark_read, NULL);
    return;
  }
  dict_write_cstring(out, MESSAGE_KEY_Command, "read");
  dict_write_cstring(out, MESSAGE_KEY_ChatId, s_chat);
  dict_write_uint32(out, MESSAGE_KEY_MessageId, last);
  if (app_message_outbox_send() == APP_MSG_OK) s_seen = last;
}
#endif

static void appeared(Window *window) {
#ifndef LAB_SIMULATOR
  if (!s_read) s_read = app_timer_register(450, mark_read, NULL);
#endif
}

#define SIDE PBL_IF_ROUND_ELSE(32, 10)
#define BG PBL_IF_COLOR_ELSE(GColorMayGreen, GColorWhite)
#define BUBBLE_R 8
#define TG_IN_BUBBLE GColorWhite
#define TG_OUT_BUBBLE GColorMintGreen
#define TG_SELECT_RING GColorBlack
#define TG_BUBBLE_SHADOW GColorDarkGreen
#define TG_TEXT GColorBlack
static void draw_ticks(GContext *ctx, int x, int y, int count, GColor color) {
  graphics_context_set_stroke_color(ctx, color);
  for (int i = 0; i < count; i++) {
    int ox = x + i * 4;
    graphics_draw_line(ctx, GPoint(ox, y + 4), GPoint(ox + 2, y + 6));
    graphics_draw_line(ctx, GPoint(ox + 2, y + 6), GPoint(ox + 7, y + 1));
  }
}
#ifdef PBL_COLOR
static void draw_bubble_shape(GContext *ctx, GRect r, bool outgoing, GColor fill, bool outline) {
  graphics_context_set_fill_color(ctx, fill);
  if (outline) r = grect_inset(r, GEdgeInsets(-2));
  GCornerMask corners = GCornersAll & ~(outgoing ? GCornerBottomRight : GCornerBottomLeft);
  graphics_fill_rect(ctx, r, BUBBLE_R, corners);

  // Mirror the tail around the bubble edge. Lift the outline's diagonal
  // so expanding the bottom edge doesn't leave the tip exposed.
  int edge = outgoing ? r.origin.x + r.size.w - 1 : r.origin.x;
  int dir = outgoing ? 1 : -1;
  int bottom = r.origin.y + r.size.h - 1;
  int lift = outline ? 3 : 0;
  GPoint pts[] = {
    {edge + 2 * dir, bottom - 3 - lift},
    {edge - dir, bottom - 9 - lift},
    {edge - dir, bottom},
    {edge + 6 * dir, bottom},
    {edge + 6 * dir, bottom - lift},
  };
  GPathInfo info = {outline ? 5 : 4, pts};
  GPath *path = gpath_create(&info);
  if (path) {
    gpath_draw_filled(ctx, path);
    gpath_destroy(path);
  }
}
#endif

static void draw_bubble(GContext *ctx, GRect r, bool outgoing, bool selected) {
#ifdef PBL_COLOR
  if (selected) {
    draw_bubble_shape(ctx, r, outgoing, TG_SELECT_RING, true);
  } else {
    // A 1px darker edge under each bubble, like Telegram's soft shadow.
    draw_bubble_shape(ctx, GRect(r.origin.x, r.origin.y + 1, r.size.w, r.size.h), outgoing,
                      TG_BUBBLE_SHADOW, false);
  }
  draw_bubble_shape(ctx, r, outgoing, outgoing ? TG_OUT_BUBBLE : TG_IN_BUBBLE, false);
#else
  graphics_context_set_fill_color(ctx, TG_IN_BUBBLE);
  graphics_fill_rect(ctx, r, BUBBLE_R, GCornersAll);
  graphics_context_set_stroke_color(ctx, TG_TEXT);
  graphics_draw_round_rect(ctx, r, BUBBLE_R);
  if (selected) {
    graphics_draw_round_rect(ctx, GRect(r.origin.x + 1, r.origin.y + 1, r.size.w - 2, r.size.h - 2),
                             BUBBLE_R - 1);
    graphics_draw_round_rect(ctx, GRect(r.origin.x + 2, r.origin.y + 2, r.size.w - 4, r.size.h - 4),
                             BUBBLE_R - 2);
  }
#endif
}

static int quote_height(const Bubble *b) {
  return b->quote_text[0] ? 36 : b->quote_name[0] ? 20 : 0;
}

static void draw_quote(GContext *ctx, const Bubble *b, int x, int y, bool out) {
  int width = b->width - 14, height = quote_height(b) - 3;
#ifdef PBL_COLOR
  GColor accent = out ? GColorIslamicGreen : GColorCobaltBlue;
  graphics_context_set_fill_color(ctx, out ? GColorWhite : GColorCeleste);
  graphics_fill_rect(ctx, GRect(x, y, width, height), 4, GCornersAll);
#else
  GColor accent = GColorBlack;
#endif
  graphics_context_set_fill_color(ctx, accent);
  graphics_fill_rect(ctx, GRect(x, y, 3, height), 1, GCornersLeft);
  graphics_context_set_text_color(ctx, accent);
  graphics_draw_text(ctx, b->quote_name, fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
      GRect(x + 7, y - 1, width - 9, 16), GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  if (b->quote_text[0]) {
    graphics_context_set_text_color(ctx, GColorBlack);
    graphics_draw_text(ctx, b->quote_text, fonts_get_system_font(FONT_KEY_GOTHIC_14),
        GRect(x + 7, y + 14, width - 9, 17), GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  }
}

static void make_bubble(Bubble *b, const PgMessage *m, int width) {
  b->id = m->id;
  strcpy(b->image, m->image);
  strcpy(b->quote_name, m->reply_to ? (m->reply_sender[0] ? m->reply_sender : "Reply") : "");
  strcpy(b->quote_text, m->reply_to ? m->reply_text : "");
  b->flags = m->flags;
  time_t timestamp = m->time;
  strftime(b->stamp, sizeof(b->stamp), "%H:%M", localtime(&timestamp));
  strcpy(b->name, s_group && !(m->flags & PG_OUTGOING) ? m->sender : "");
  // Keep a readable number of lines even at the largest size.
  static const uint8_t limits[][2] = {{60,104}, {44,80}, {32,54}, {24,40}};
  int limit = limits[s_bubble_size][width > 144];
  int n = strlen(m->text);
  if (n > limit) n = limit;
  while (n && (m->text[n] & 0xc0) == 0x80) n--;
  memcpy(b->preview, m->text, n);
  strcpy(b->preview + n, (uint32_t)n < m->text_bytes ? "..." : "");
  int inner = width - 2 * SIDE - 28;
  GSize text = graphics_text_layout_get_content_size(b->preview,
      message_font(s_bubble_size, s_bubble_bold), GRect(0, 0, inner, 400),
      GTextOverflowModeWordWrap, GTextAlignmentLeft);
  int w = text.w < 57 ? 57 : text.w;
  if (b->image[0] && w < 72) w = 72;
  if (b->name[0] && w < 84) w = 84;
  if (b->quote_text[0]) w = inner;
  b->width = (w < inner ? w : inner) + 14;
  int max_text = (width <= 144 ? 90 : 116) - (b->image[0] ? 46 : 0);
  int extras = quote_height(b) + (b->image[0] ? 50 : 0) + (b->name[0] ? 15 : 0);
  if (b->quote_name[0]) {
    // Leave space for the quote and timestamp on smaller menus. Keep
    // at least one body line even in a photo reply with a sender name.
    int room = layer_get_bounds(menu_layer_get_layer(s_menu)).size.h - extras - 32;
    if (max_text > room) max_text = room < 30 ? 30 : room;
  }
  b->height = (text.h < max_text ? text.h : max_text) + extras + 26;
}

static void header(Layer *layer, GContext *ctx) {
  GRect r = layer_get_bounds(layer);
  graphics_context_set_fill_color(ctx, PBL_IF_COLOR_ELSE(GColorCobaltBlue, GColorBlack));
  graphics_fill_rect(ctx, r, 0, GCornerNone);
  graphics_context_set_text_color(ctx, GColorWhite);
  int pad = PBL_IF_ROUND_ELSE(66, 8);
  const char *status = compose_status();
  graphics_draw_text(ctx, status ? status : s_failed ? "Offline" : s_title, fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
      GRect(pad, PBL_IF_ROUND_ELSE(10, 3), r.size.w - 2 * pad, 23),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  if (s_newer) {
    graphics_context_set_fill_color(ctx, GColorWhite);
    graphics_fill_circle(ctx, GPoint(r.size.w - pad - 2, r.size.h / 2 + 3), 3);
  }
}

static void draw(GContext *ctx, const Layer *cell, MenuIndex *index, void *data) {
  GRect r = layer_get_bounds(cell);
  graphics_context_set_fill_color(ctx, BG);
  graphics_fill_rect(ctx, r, 0, GCornerNone);
  if (index->row == s_count && can_compose()) {
    bool selected = menu_cell_layer_is_highlighted(cell);
    GRect bar = GRect(SIDE, 3, r.size.w - 2 * SIDE, COMPOSE_H - 7);
    if (selected) {
      graphics_context_set_fill_color(ctx, TG_SELECT_RING);
      graphics_fill_rect(ctx, grect_inset(bar, GEdgeInsets(-2)), 16, GCornersAll);
    }
    graphics_context_set_fill_color(ctx, selected ? PBL_IF_COLOR_ELSE(GColorBlueMoon, GColorBlack) : GColorWhite);
    graphics_fill_rect(ctx, bar, 14, GCornersAll);
    graphics_context_set_text_color(ctx, selected ? GColorWhite : GColorBlack);
    graphics_draw_text(ctx, "Reply", fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
        GRect(SIDE, 6, bar.size.w, 24), GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
    return;
  }
  if (index->row >= s_count) {
    graphics_context_set_text_color(ctx, GColorBlack);
    graphics_draw_text(ctx, s_failed ? "Back to retry" : s_changed ? "Loading..." : "No messages", fonts_get_system_font(FONT_KEY_GOTHIC_18),
        GRect(0, 28, r.size.w, 25), GTextOverflowModeFill, GTextAlignmentCenter, NULL);
    return;
  }
  Bubble *b = &s_rows[index->row];
  bool out = b->flags & PG_OUTGOING;
  int x = out ? r.size.w - SIDE - b->width : SIDE;
  draw_bubble(ctx, GRect(x, 3, b->width, b->height), out, menu_cell_layer_is_highlighted(cell));
  int y = 3;
  if (b->name[0]) {
    graphics_context_set_text_color(ctx, PBL_IF_COLOR_ELSE(GColorCobaltBlue, GColorBlack));
    graphics_draw_text(ctx, b->name, fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD),
        GRect(x + 7, y, b->width - 14, 17), GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
    y += 15;
  }
  if (b->quote_name[0]) {
    draw_quote(ctx, b, x + 7, y + 3, out);
    y += quote_height(b);
  }
  graphics_context_set_text_color(ctx, GColorBlack);
  if (b->image[0]) {
    GBitmap *photo = media_get(b->image);
    if (photo) {
      GSize sz = gbitmap_get_bounds(photo).size;
      graphics_context_set_compositing_mode(ctx, GCompOpSet);
      graphics_draw_bitmap_in_rect(ctx, photo, GRect(x + (b->width - sz.w) / 2,
          y + 2 + (48 - sz.h) / 2, sz.w, sz.h));
      graphics_context_set_compositing_mode(ctx, GCompOpAssign);
    }
    y += 50;
  }
  graphics_draw_text(ctx, b->preview, message_font(s_bubble_size, s_bubble_bold),
      GRect(x + 7, y, b->width - 14, b->height - y - 10),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
  GColor meta = PBL_IF_COLOR_ELSE(out ? GColorIslamicGreen : GColorDarkGray, GColorBlack);
  graphics_context_set_text_color(ctx, meta);
  graphics_draw_text(ctx, b->stamp, fonts_get_system_font(FONT_KEY_GOTHIC_14),
      GRect(x, b->height - 15, b->width - (out ? 22 : 7), 18),
      GTextOverflowModeFill, GTextAlignmentRight, NULL);
  if (out) draw_ticks(ctx, x + b->width - 18, b->height - 10, b->flags & PG_READ ? 2 : 1, meta);
}

static uint16_t rows(MenuLayer *menu, uint16_t section, void *data) {
  return can_compose() ? s_count + 1 : s_count ? s_count : 1;
}

static int16_t height(MenuLayer *menu, MenuIndex *index, void *data) {
  return index->row < s_count ? s_rows[index->row].height + 6 : can_compose() ? COMPOSE_H : 100;
}

static void open_by_id(uint32_t id, bool quote) {
  if (window_stack_get_top_window() != s_window || strcmp(s_chat, s_model->chat_id)) return;
  for (int i = 0; i < s_model->thread.count; i++) {
    PgMessage *m = &s_model->messages[i];
    if (m->id == id) {
      reader_open(s_chat, m, message_font(s_reader_size, s_reader_bold), quote);
      return;
    }
  }
}

static void open_row(int row, bool quote) {
  uint32_t id = s_rows[row].id;
#ifndef LIVE_MIC
  if (quote) {
    compose_start(s_chat, id);
    return;
  }
#endif
  if (s_preview) {
    s_pending_open = id;
    s_pending_quote = quote;
  } else open_by_id(id, quote);
}

static void hold_row(MenuLayer *menu, MenuIndex *index, void *data) {
  if (index->row < s_count) open_row(index->row, true);
  else if (index->row == s_count && can_compose()) compose_options(s_chat);
}

static void open_message(MenuLayer *menu, MenuIndex *index, void *data) {
  if (index->row == s_count && can_compose()) {
    compose_start(s_chat, 0);
    return;
  }
  if (index->row >= s_count) return;
  open_row(index->row, false);
}

static int row_top(int index) {
  int y = 0;
  for (int i = 0; i < index; ++i) y += s_rows[i].height + 6;
  return y;
}

static int viewport_height(void) {
  return layer_get_frame(menu_layer_get_layer(s_menu)).size.h;
}

static int scroll_y(void) {
  return -scroll_layer_get_content_offset(menu_layer_get_scroll_layer(s_menu)).y;
}

static int middle_row(int top) {
  int middle = top + viewport_height() / 2;
  int row = 0;
  while (row + 1 < s_count && row_top(row + 1) <= middle) ++row;
  return row;
}

static void cancel_settle(void) {
  if (s_settle) app_timer_cancel(s_settle);
  s_settle = NULL;
}

#ifdef _PBL_API_EXISTS_touch_service_subscribe
// Plain menus scroll freely on touch. Unlike the round, center-focused
// carousel, a pan does not fire selection_changed. Observe the system pan
// without replacing native touch handling, including its inertial scrolling.
static int s_last_y;

static void settled(void *context) {
  s_settle = NULL;
  if (!s_menu || !s_count || !s_free_scroll || window_stack_get_top_window() != s_window) return;
  if (s_preview) return;
  int top = scroll_y();
  if (s_last_y != top) {
    s_last_y = top;
    s_settle = app_timer_register(100, settled, NULL);
    return;
  }
  int bottom = row_top(s_count) + (can_compose() ? COMPOSE_H : 0) - viewport_height();
  if (top <= 1 && s_older) {
    s_navigate(s_chat, s_rows[s_count / 2].id, false);
  } else if (top >= bottom - 1) {
    s_follow = !s_newer;
    s_free_scroll = !s_follow;
    s_navigate(s_chat, s_newer ? s_rows[s_count - 1].id : 0, s_newer);
  }
}

// The touched row need not be selected. Recheck its message ID after
// the hold so an incoming update cannot silently retarget a reply.
static uint32_t s_held_id;
static AppTimer *s_hold;
static GPoint s_start;

static void cancel_hold(void) {
  if (s_hold) app_timer_cancel(s_hold);
  s_hold = NULL;
}

static int touched_row(void) {
  if (!s_menu || s_start.y < HEADER_H || window_stack_get_top_window() != s_window) return -1;
  int y = s_start.y - HEADER_H + scroll_y();
  if (y < 0) return -1;
  for (int i = 0; i < s_count; ++i) {
    y -= s_rows[i].height + 6;
    if (y < 0) return i;
  }
  return can_compose() && y < COMPOSE_H ? s_count : -1;
}

static void held(void *context) {
  s_hold = NULL;
  int row = touched_row();
  if (row < 0) return;
  if (!s_held_id && row == s_count) compose_options(s_chat);
  else if (row < s_count && s_rows[row].id == s_held_id) open_row(row, true);
}

static void observe_touch(const TouchEvent *event, void *context) {
#ifdef LIVE_MIC
  reader_touch(event);
#endif
  if (event->type == TouchEvent_Touchdown) {
    cancel_hold();
    s_start = GPoint(event->x, event->y);
    int row = touched_row();
    if (!event->non_navigational && row >= 0) {
      s_held_id = row == s_count ? 0 : s_rows[row].id;
      s_hold = app_timer_register(550, held, NULL);
    }
  } else if (event->type == TouchEvent_Liftoff ||
             abs(event->x - s_start.x) > 8 || abs(event->y - s_start.y) > 8) {
    cancel_hold();
  }
  if (PBL_IF_ROUND_ELSE(true, false)) return;
  static bool down, dragging;
  if (event->type == TouchEvent_Touchdown) {
    down = !event->non_navigational && window_stack_get_top_window() == s_window && s_count;
    dragging = false;
    return;
  }
  if (!down || !s_menu || !s_count || window_stack_get_top_window() != s_window) return;
  if (event->type == TouchEvent_PositionUpdate && !dragging &&
      abs(event->y - s_start.y) > 8) {
    dragging = true;
    cancel_settle();
    s_free_scroll = true;
    s_pending_open = 0;
    if (s_follow) {
      s_follow = false;
      // Never pin history to a possibly stale preview ID.
      if (!s_preview) s_navigate(s_chat, s_rows[s_count - 1].id, false);
    }
  }
  if (event->type == TouchEvent_Liftoff) {
    down = false;
    if (dragging) {
      s_last_y = scroll_y();
      s_settle = app_timer_register(130, settled, NULL);
    }
  }
}
#endif

static void changed(MenuLayer *menu, MenuIndex index, MenuIndex old, void *data) {
  if (s_reloading || !s_count || index.row > s_count) return;
  if (index.row == s_count) {
    cancel_settle();
    s_pending_open = 0;
    if (can_compose() && !s_follow) {
      s_follow = true;
      s_free_scroll = false;
      if (!s_preview) s_navigate(s_chat, 0, false);
    }
    return;
  }
  cancel_settle();
  s_free_scroll = false;
  s_pending_open = 0;
  if (s_preview) {
    s_follow = !can_compose() && index.row == s_count - 1;
    return;
  }
  uint32_t end = s_rows[s_count - 1].id;
  if (!index.row && s_older) {
    s_follow = false;
    s_navigate(s_chat, s_rows[s_count / 2].id, false);
  } else if (index.row == s_count - 1 && !can_compose()) {
    s_follow = !s_newer;
    s_navigate(s_chat, s_newer ? end : 0, s_newer);
  } else if (s_follow) {
    s_follow = false;
    s_navigate(s_chat, end, false);
  }
}

void thread_follow(const char *chat) {
  if (!s_menu || strcmp(chat, s_chat)) return;
  cancel_settle();
  s_follow = true;
  s_free_scroll = false;
  s_navigate(s_chat, 0, false);
}

void thread_failed(void) {
  if (!s_menu) return;
  s_failed = true;
  s_pending_open = 0;
  layer_mark_dirty(s_header);
  layer_mark_dirty(menu_layer_get_layer(s_menu));
}

void thread_update(void) {
  if (!s_menu || strcmp(s_chat, s_model->chat_id)) return;
  if (!s_model->thread.ready) {
    s_changed = true;
    return;
  }
  s_failed = false;
  appeared(s_window);
  // An arrival while pinned changes whether the compose row exists.
  if (s_newer != s_model->thread.newer) s_changed = true;
  s_older = s_model->thread.older;
  s_newer = s_model->thread.newer;
  layer_mark_dirty(s_header);
  // Do not re-anchor for a sync with no row changes.
  if (!s_changed) return;
  s_changed = false;
  bool was_preview = s_preview;
  s_preview = false;
  // Keep the same bubble at the same pixel when a page is added above
  // or below. The selected item can be nowhere near the visible rows.
  int y = scroll_y();
  int old = s_free_scroll ? middle_row(y) : menu_layer_get_selected_index(s_menu).row;
  int relative = row_top(old < s_count ? old : 0) - y;
  uint32_t anchor = old < s_count ? s_rows[old].id : 0;
  s_count = s_model->thread.count;
  int select = s_count ? s_count - 1 : 0;
  int width = layer_get_bounds(menu_layer_get_layer(s_menu)).size.w;
  for (int i = 0; i < s_count; i++) {
    make_bubble(&s_rows[i], &s_model->messages[i], width);
    if (!s_follow && s_rows[i].id == anchor) select = i;
  }
  recent_save(s_chat, &s_model->thread, s_rows);
  // A burst or deletion may have displaced every cached bubble.
  if (!s_count || (was_preview && s_rows[select].id != anchor)) {
    s_follow = true;
    s_free_scroll = false;
  }
  if (s_follow && can_compose()) select = s_count;
  s_reloading = true;
  menu_layer_reload_data(s_menu);
  if (s_free_scroll) {
    menu_layer_set_selected_index(s_menu, MenuIndex(0, select), MenuRowAlignNone, false);
    scroll_layer_set_content_offset(menu_layer_get_scroll_layer(s_menu),
        GPoint(0, relative - row_top(select)), false);
  } else {
    menu_layer_set_selected_index(s_menu, MenuIndex(0, select),
        s_follow && PBL_IF_ROUND_ELSE(false, true) ? MenuRowAlignBottom : MenuRowAlignCenter, false);
  }
  s_reloading = false;
  if (was_preview && !s_follow && s_count) {
    s_navigate(s_chat, s_rows[s_count - 1].id, false);
  }
  if (s_pending_open) {
    uint32_t id = s_pending_open;
    s_pending_open = 0;
    open_by_id(id, s_pending_quote);
  }
}

static void load(Window *window) {
  window_set_background_color(window, BG);
  Layer *root = window_get_root_layer(window);
  GRect b = layer_get_bounds(root);
  s_header = layer_create(GRect(0, 0, b.size.w, HEADER_H));
  layer_set_update_proc(s_header, header);
  layer_add_child(root, s_header);
  s_menu = menu_layer_create(GRect(0, HEADER_H, b.size.w, b.size.h - HEADER_H));
  menu_layer_set_center_focused(s_menu, PBL_IF_ROUND_ELSE(true, false));
  menu_layer_set_normal_colors(s_menu, BG, GColorBlack);
  menu_layer_set_highlight_colors(s_menu, BG, GColorBlack);
  s_reloading = true;
  menu_layer_set_callbacks(s_menu, NULL, (MenuLayerCallbacks){
    .get_num_rows = rows, .get_cell_height = height, .draw_row = draw,
    .select_click = open_message, .select_long_click = hold_row, .selection_changed = changed,
  });
  menu_layer_set_click_config_onto_window(s_menu, window);
  layer_add_child(root, menu_layer_get_layer(s_menu));
  if (s_preview) {
    menu_layer_set_selected_index(s_menu, MenuIndex(0, can_compose() ? s_count : s_count - 1),
        PBL_IF_ROUND_ELSE(MenuRowAlignCenter, MenuRowAlignBottom), false);
  }
  s_reloading = false;
#ifdef _PBL_API_EXISTS_touch_service_subscribe
  touch_service_subscribe(observe_touch, NULL);
#endif
}

static void unload(Window *window) {
  cancel_settle();
#ifndef LAB_SIMULATOR
  if (s_read) app_timer_cancel(s_read);
  s_read = NULL;
  s_seen = 0;
#endif
#ifdef _PBL_API_EXISTS_touch_service_subscribe
  cancel_hold();
  touch_service_unsubscribe();
#endif
  menu_layer_destroy(s_menu);
  s_menu = NULL;
  layer_destroy(s_header);
  s_navigate("", 0, false);
}

void thread_open(PgModel *model, PgChat *chat, Navigate navigate) {
  if (!s_window) {
    s_window = window_create();
    window_set_window_handlers(s_window, (WindowHandlers){.load = load, .appear = appeared, .unload = unload});
  }
  s_failed = false;
  s_group = (chat->flags & PG_GROUP) != 0;
  s_model = model;
  s_navigate = navigate;
  strcpy(s_title, chat->title);
  strcpy(s_chat, chat->id);
  s_follow = true;
  s_free_scroll = false;
  s_pending_open = 0;
  s_count = recent_restore(s_chat, s_rows);
  s_preview = s_count > 0;
  s_changed = true;
  s_newer = s_older = false;
  window_stack_push(s_window, false);
  s_navigate(s_chat, 0, false);
}

void thread_destroy(void) {
  long_text_window_close();
  if (s_window) window_destroy(s_window);
}
