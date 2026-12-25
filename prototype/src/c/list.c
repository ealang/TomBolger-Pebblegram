#include "compose.h"
#include "media.h"
// Adapted from Pebblegram's conversation list. No transport or cache logic.
#include "list.h"
#include <string.h>

#define BW_UI PBL_PLATFORM_SWITCH(PBL_PLATFORM_TYPE_CURRENT, 0, 0, 0, 1, 0, 1, 0)
#define ROUND_UI PBL_PLATFORM_SWITCH(PBL_PLATFORM_TYPE_CURRENT, 0, 0, 0, 0, 0, 0, 1)
#define PG_MIN(a, b) ((a) < (b) ? (a) : (b))
#define PG_MAX(a, b) ((a) > (b) ? (a) : (b))

#define TG_HEADER PBL_IF_COLOR_ELSE(GColorCobaltBlue, GColorBlack)
#define TG_LIST_BG GColorWhite
#define TG_LIST_SELECTED PBL_IF_COLOR_ELSE(GColorVividCerulean, GColorBlack)
#define TG_TEXT GColorBlack
#define TG_SUBTEXT PBL_IF_COLOR_ELSE(GColorDarkGray, GColorBlack)
#define TG_SEPARATOR PBL_IF_COLOR_ELSE(GColorLightGray, GColorBlack)
#define TG_LINK TG_HEADER
#define TG_BADGE PBL_IF_COLOR_ELSE(GColorMayGreen, GColorBlack)
#define TG_BADGE_MUTED TG_SEPARATOR
#define TG_OUT_ACCENT PBL_IF_COLOR_ELSE(GColorIslamicGreen, GColorBlack)
#define TG_ON_SELECTED GColorWhite
#define TG_ON_BADGE GColorWhite
#define CHAT_AVATAR_R PBL_PLATFORM_SWITCH(PBL_PLATFORM_TYPE_CURRENT, 15, 15, 15, 15, 19, 15, 16)
#ifdef PBL_COLOR
static const uint8_t TG_AVATAR_COLORS[7] = {
  GColorSunsetOrangeARGB8, GColorRajahARGB8, GColorLavenderIndigoARGB8, GColorMayGreenARGB8,
  GColorCadetBlueARGB8, GColorPictonBlueARGB8, GColorBrilliantRoseARGB8
};
#endif

// Round screens need a narrower central column so rows stay clear of corners.
static GRect round_safe_rect(GRect bounds) {
  if (!ROUND_UI) {
    return bounds;
  }
  int inset = bounds.size.w >= 180 ? 28 : 22;
  return GRect(inset, bounds.origin.y, bounds.size.w - (inset * 2), bounds.size.h);
}

static int round_isqrt(int value) {
  int root = value;
  for (int next = (root + 1) / 2; value > 0 && next < root; next = (root + value / root) / 2) {
    root = next;
  }
  return value > 0 ? root : 0;
}

// Round screens: the x range inside the circle, shrunk by `inset` px, for the
// rows y0..y1 of the layer being drawn (the row nearest the bezel counts).
// Callers set s_round_org to that layer's screen position first, so what is
// drawn follows the curve as the layer scrolls or slides.
static GPoint s_round_org;

static void round_span(int y0, int y1, int inset, int *left, int *right) {
  int r = PBL_DISPLAY_WIDTH / 2 - inset;
  int mid = PBL_DISPLAY_HEIGHT / 2 - s_round_org.y;
  int dy = PG_MAX(PG_MAX(y0, y1) - mid, mid - PG_MIN(y0, y1));
  int half = dy < r ? round_isqrt(r * r - dy * dy) : 0;
  *left = PBL_DISPLAY_WIDTH / 2 - s_round_org.x - half;
  *right = *left + half * 2;
}

static __attribute__((unused)) uint32_t tg_hash(const char *text) {
  uint32_t hash = 5381;
  while (text && *text) {
    hash = ((hash << 5) + hash) + (uint8_t)*text++;
  }
  return hash;
}

static GColor tg_avatar_color(const char *key) {
  return PBL_IF_COLOR_ELSE((GColor){.argb = TG_AVATAR_COLORS[tg_hash(key) % 7]}, GColorBlack);
}

static char upper_ascii(char c) {
  return (c >= 'a' && c <= 'z') ? (char)(c - 'a' + 'A') : c;
}

static void chat_initials(const char *title, char *initials, size_t initials_size) {
  initials[0] = '\0';
  if (!title || !title[0] || initials_size < 2) {
    return;
  }
  initials[0] = upper_ascii(title[0]);
  initials[1] = '\0';
  for (int i = 1; title[i] && initials_size > 2; i++) {
    if (title[i - 1] == ' ' && title[i] != ' ') {
      initials[1] = upper_ascii(title[i]);
      initials[2] = '\0';
      return;
    }
  }
}

static GFont font_bold18(void) { return fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD); }
static GFont font_18(void) { return fonts_get_system_font(FONT_KEY_GOTHIC_18); }
static GFont font_bold14(void) { return fonts_get_system_font(FONT_KEY_GOTHIC_14_BOLD); }
static GFont font_14(void) { return fonts_get_system_font(FONT_KEY_GOTHIC_14); }

static int text_width(const char *text, GFont font) {
  if (!text || !text[0]) {
    return 0;
  }
  return graphics_text_layout_get_content_size(text, font, GRect(0, 0, 400, 40),
                                               GTextOverflowModeTrailingEllipsis,
                                               GTextAlignmentLeft).w;
}

static void fill_polygon(GContext *ctx, GPoint *points, int count, GColor color) {
  GPathInfo info = {(uint32_t)count, points};
  GPath *path = gpath_create(&info);
  if (!path) {
    return;
  }
  graphics_context_set_fill_color(ctx, color);
  gpath_draw_filled(ctx, path);
  gpath_destroy(path);
}

// The paper plane from the Telegram logo, drawn in a (16 * scale / 4) box.
static void draw_paper_plane(GContext *ctx, GPoint origin, int scale, GColor color, GColor fold) {
  #define PP(px, py) GPoint(origin.x + ((px) * scale) / 4, origin.y + ((py) * scale) / 4)
  GPoint body[4] = {PP(0, 7), PP(16, 0), PP(12, 15), PP(7, 10)};
  fill_polygon(ctx, body, 4, color);
  graphics_context_set_stroke_color(ctx, fold);
  graphics_draw_line(ctx, PP(7, 10), PP(15, 1));
  graphics_draw_line(ctx, PP(7, 10), PP(7, 14));
  #undef PP
}

// Telegram read receipts: one tick = sent, two = read.
static void draw_ticks(GContext *ctx, int x, int y, int count, GColor color) {
  graphics_context_set_stroke_color(ctx, color);
  for (int i = 0; i < count; i++) {
    int ox = x + i * 4;
    graphics_draw_line(ctx, GPoint(ox, y + 4), GPoint(ox + 2, y + 6));
    graphics_draw_line(ctx, GPoint(ox + 2, y + 6), GPoint(ox + 7, y + 1));
  }
}

static int ticks_width(int count) {
  return count <= 0 ? 0 : (count == 1 ? 8 : 12);
}

static void draw_avatar(GContext *ctx, GPoint center, int radius, const char *key, const char *title) {
  char initials[3];
  chat_initials(title, initials, sizeof(initials));
  graphics_context_set_fill_color(ctx, tg_avatar_color(key && key[0] ? key : title));
  graphics_fill_circle(ctx, center, radius);
  if (BW_UI) {
    graphics_context_set_stroke_color(ctx, GColorWhite);
    graphics_draw_circle(ctx, center, radius - 1);
  }
  GFont font = radius >= 16 ? font_bold18() : font_bold14();
  int font_h = radius >= 16 ? 18 : 14;
  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, initials, font,
                     GRect(center.x - radius, center.y - (font_h / 2) - (radius >= 16 ? 4 : 3),
                           radius * 2, font_h + 4),
                     GTextOverflowModeFill, GTextAlignmentCenter, NULL);
}

// Rounded count badge ("12", "99+"), or a dot when there's no count.
static int draw_badge(GContext *ctx, int right, int center_y, int count, GColor fill, GColor text) {
  graphics_context_set_fill_color(ctx, fill);
  if (count <= 0) {
    graphics_fill_circle(ctx, GPoint(right - 5, center_y), 5);
    return 10;
  }
  char label[8];
  if (count > 999) {
    strcpy(label, "1k+");
  } else {
    snprintf(label, sizeof(label), "%d", count);
  }
  int w = PG_MAX(20, text_width(label, font_bold14()) + 11);
  GRect pill = GRect(right - w, center_y - 10, w, 20);
  graphics_fill_rect(ctx, pill, 10, GCornersAll);
  graphics_context_set_text_color(ctx, text);
  graphics_draw_text(ctx, label, font_bold14(), GRect(pill.origin.x, pill.origin.y + 1, w, 18),
                     GTextOverflowModeFill, GTextAlignmentCenter, NULL);
  return w;
}


static char s_notice[120];
static uint8_t *s_qr;
static int s_modules;

void list_notice(const char *message, int modules, const Tuple *qr) {
  if (s_qr) free(s_qr);
  s_qr = NULL;
  snprintf(s_notice, sizeof(s_notice), "%s", message ? message : "");
  if (modules < 21 || modules > 73 || !qr || qr->type != TUPLE_BYTE_ARRAY) return;
  size_t bytes = (modules * modules + 7) / 8;
  if (qr->length != bytes) return;
  s_qr = malloc(bytes);
  if (s_qr) {
    memcpy(s_qr, qr->value->data, bytes);
    s_modules = modules;
  }
}

static void draw_notice(GContext *ctx, GRect bounds, bool ready) {
  int w = bounds.size.w, h = bounds.size.h;
  if (s_qr) {
    int side = ROUND_UI ? w * 2 / 3 : PG_MIN(w, h);
    int scale = side / (s_modules + 8);
    int x = (w - s_modules * scale) / 2;
    int y = (h - s_modules * scale - (ROUND_UI ? HEADER_H : 0)) / 2;
    graphics_context_set_fill_color(ctx, GColorWhite);
    graphics_fill_rect(ctx, bounds, 0, GCornerNone);
    graphics_context_set_fill_color(ctx, GColorBlack);
    for (int i = 0; i < s_modules * s_modules; i++) {
      if (s_qr[i / 8] & (1 << (i % 8)))
        graphics_fill_rect(ctx, GRect(x + i % s_modules * scale, y + i / s_modules * scale,
            scale, scale), 0, GCornerNone);
    }
    return;
  }
  const char *message = s_notice[0] ? s_notice : ready ? "No chats" : "Connecting...";
  int pad = ROUND_UI ? w / 7 : 6;
  GFont font = font_bold18();
  GRect box = GRect(pad, 0, w - pad * 2, h);
  GSize size = graphics_text_layout_get_content_size(message, font, box,
      GTextOverflowModeWordWrap, GTextAlignmentCenter);
  box.origin.y = PG_MAX(0, (h - size.h - (ROUND_UI ? HEADER_H : 0)) / 2);
  graphics_context_set_text_color(ctx, TG_TEXT);
  graphics_draw_text(ctx, message, font, box, GTextOverflowModeWordWrap, GTextAlignmentCenter, NULL);
}

void draw_header(Layer *layer, GContext *ctx) {
  GRect b = layer_get_bounds(layer);
  graphics_context_set_fill_color(ctx, TG_HEADER);
  graphics_fill_rect(ctx, b, 0, GCornerNone);
  const char *title = compose_status();
  if (!title) title = !strncmp(s_notice, "Refresh failed", 14) ? "Offline" :
#ifdef LAB_SIMULATOR
    ROUND_UI ? "Gram Lab" : "Pebblegram Lab";
#else
    ROUND_UI ? "Gram" : "Pebblegram";
#endif
  int x = ROUND_UI ? (b.size.w - text_width(title, font_bold18()) - 22) / 2 : 8;
  int y = ROUND_UI ? 10 : b.size.h / 2 - 12;
  draw_paper_plane(ctx, GPoint(x, y + 6), 4, GColorWhite, TG_HEADER);
  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, title, font_bold18(), GRect(x + 22, y, b.size.w - x - 22, 24),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
}

void draw_row(GContext *ctx, const Layer *cell_layer, MenuIndex *cell_index, void *data) {
  const PgModel *model = data;
  GRect bounds = layer_get_bounds(cell_layer);
  GRect safe = round_safe_rect(bounds);
  bool selected = menu_cell_layer_is_highlighted(cell_layer);
  if (ROUND_UI) {
    s_round_org = layer_convert_point_to_screen(cell_layer, GPointZero);
  }

  graphics_context_set_fill_color(ctx, TG_LIST_BG);
  graphics_fill_rect(ctx, bounds, 0, GCornerNone);

  if (!model->list.count) {
    draw_notice(ctx, bounds, model->list.ready);
    return;
  }
  if (cell_index->row >= model->list.count) return;
  const PgChat *chat = &model->chats[cell_index->row];
  int receipt = chat->flags & PG_OUTGOING ? (chat->flags & PG_READ ? 2 : 1) : 0;
  time_t timestamp = chat->time;
  char stamp[8] = "";
  if (timestamp) strftime(stamp, sizeof(stamp), "%H:%M", localtime(&timestamp));
  GColor row_bg = selected ? TG_LIST_SELECTED : TG_LIST_BG;
  GColor on_selected = TG_ON_SELECTED;
  GColor title_color = selected ? on_selected : TG_TEXT;
  GColor sub_color = selected ? on_selected : TG_SUBTEXT;
  if (selected) {
    // Edge to edge (a round screen trims the ends); a 1px gap above the
    // highlight and above the separator line.
    graphics_context_set_fill_color(ctx, row_bg);
    graphics_fill_rect(ctx, GRect(0, 1, bounds.size.w, bounds.size.h - 3), 0, GCornerNone);
  }

  int avatar_r = CHAT_AVATAR_R;
  GPoint avatar_c = GPoint(safe.origin.x + avatar_r + 4, bounds.size.h / 2);
  int line1_y = PBL_IF_ROUND_ELSE(-1, 1);
  int line2_y = line1_y + 21;
  int right = safe.origin.x + safe.size.w - 5;
  int right2 = right;
  if (ROUND_UI) {
    // Each avatar's left side sits a small gap from the screen edge at the
    // avatar's own height, so avatars trace the screen's own curve. Text follows
    // the avatar; each line ends at the circle's right edge at its own middle height.
    int left;
    round_span(avatar_c.y, avatar_c.y, 0, &left, &right);
    avatar_c.x = left + avatar_r + 3;
    round_span(line1_y + 10, line1_y + 10, 6, &left, &right);
    round_span(line2_y + 10, line2_y + 10, 6, &left, &right2);
  }
  GBitmap *photo = media_get(chat->avatar);
  if (photo) {
    graphics_context_set_compositing_mode(ctx, GCompOpSet);
    graphics_draw_bitmap_in_rect(ctx, photo, GRect(avatar_c.x - 15, avatar_c.y - 15, 30, 30));
    graphics_context_set_compositing_mode(ctx, GCompOpAssign);
  } else draw_avatar(ctx, avatar_c, avatar_r, chat->id, chat->title);
  if (selected && BW_UI) {
    graphics_context_set_stroke_color(ctx, on_selected);
    graphics_draw_circle(ctx, avatar_c, avatar_r);
  }

  int text_x = avatar_c.x + avatar_r + 7;

  // Line 1: title, then receipt ticks + time on the right.
  int time_w = stamp[0] ? text_width(stamp, font_14()) : 0;
  int meta_w = time_w + (receipt ? ticks_width(receipt) + 3 : 0);
  if (time_w) {
    graphics_context_set_text_color(ctx, sub_color);
    graphics_draw_text(ctx, stamp, font_14(), GRect(right - time_w - 1, line1_y + 3, time_w + 2, 16),
                       GTextOverflowModeFill, GTextAlignmentRight, NULL);
  }
  if (receipt) {
    draw_ticks(ctx, right - meta_w, line1_y + 8, receipt,
               selected ? on_selected : TG_OUT_ACCENT);
  }
  int title_w = PG_MAX(0, right - text_x - (meta_w ? meta_w + 4 : 0));
  graphics_context_set_text_color(ctx, title_color);
  graphics_draw_text(ctx, chat->title, font_bold18(), GRect(text_x, line1_y - 2, title_w, 22),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

  // Line 2: preview (group sender in the link colour), unread badge on the right.
  int badge_w = 0;
  if (chat->unread || (chat->flags & PG_UNREAD_MARK)) {
    bool muted = chat->flags & PG_MUTED;
    GColor fill = selected ? on_selected : (muted ? TG_BADGE_MUTED : TG_BADGE);
    GColor text = selected ? TG_LIST_SELECTED : TG_ON_BADGE;
    badge_w = draw_badge(ctx, right2, line2_y + 11, chat->unread, fill, text) + 5;
  }
  int preview_x = text_x;
  int preview_w = PG_MAX(0, right2 - text_x - badge_w);
  const char *preview = chat->preview;
  const char *colon = NULL;
  if (chat->flags & PG_GROUP) {
    for (const char *c = preview; *c && !colon; c++) {
      colon = (c[0] == ':' && c[1] == ' ') ? c : NULL;
    }
  }
  if (colon && colon - preview > 0 && colon - preview < 24) {
    char sender[26];
    size_t len = (size_t)(colon - preview) + 1;
    memcpy(sender, preview, len);
    sender[len] = '\0';
    int sender_w = PG_MIN(preview_w / 2, text_width(sender, font_18()));
    graphics_context_set_text_color(ctx, selected ? on_selected : TG_LINK);
    graphics_draw_text(ctx, sender, font_18(), GRect(preview_x, line2_y - 2, sender_w + 2, 22),
                       GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);
    preview_x += sender_w + 4;
    preview_w = PG_MAX(0, preview_w - sender_w - 4);
    preview = colon + 2;
  }
  graphics_context_set_text_color(ctx, sub_color);
  graphics_draw_text(ctx, preview, font_18(), GRect(preview_x, line2_y - 2, preview_w, 22),
                     GTextOverflowModeTrailingEllipsis, GTextAlignmentLeft, NULL);

  if (!ROUND_UI) {
    graphics_context_set_stroke_color(ctx, TG_SEPARATOR);
    graphics_draw_line(ctx, GPoint(text_x, bounds.size.h - 1), GPoint(bounds.size.w, bounds.size.h - 1));
  }
}
