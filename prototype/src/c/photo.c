#include "photo.h"
#include "long_text_window.h"
#include "media.h"
#include "message_keys.auto.h"
#include <string.h>

static struct {
  Layer *header;
  char token[24];
  uint32_t id, budget, total, offset;
  GSize box, image;
  int top;
  uint8_t *bytes;
  GBitmap *bitmap;
  bool sent;
  uint8_t attempts;
} s;
static uint32_t s_serial;
static AppTimer *s_timer, *s_cancel_timer;
static uint32_t s_cancel_id;
static int s_cancel_tries;

static void cancel_timer(AppTimer **timer) {
  if (*timer) app_timer_cancel(*timer);
  *timer = NULL;
}

void photo_redraw(void) {
  if (s.header) layer_mark_dirty(s.header);
}

static void draw(Layer *layer, GContext *ctx) {
  GBitmap *bmp = s.bitmap ? s.bitmap : media_cached(s.token);
  int width = layer_get_bounds(layer).size.w;
  if (bmp) {
    GSize size = gbitmap_get_bounds(bmp).size;
    graphics_context_set_compositing_mode(ctx, GCompOpSet);
    graphics_draw_bitmap_in_rect(ctx, bmp, GRect((width - size.w) / 2,
        s.top + (s.box.h - size.h) / 2, size.w, size.h));
    graphics_context_set_compositing_mode(ctx, GCompOpAssign);
  } else {
    graphics_context_set_text_color(ctx, GColorBlack);
    graphics_draw_text(ctx, s.id ? "Loading..." : "Image unavailable",
        fonts_get_system_font(FONT_KEY_GOTHIC_14), GRect(0, s.top + s.box.h / 2 - 9, width, 20),
        GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
  }
}

static void cancel(void *context) {
  s_cancel_timer = NULL;
  DictionaryIterator *out;
  if (app_message_outbox_begin(&out) == APP_MSG_OK) {
    dict_write_cstring(out, MESSAGE_KEY_Command, "image_cancel");
    dict_write_uint32(out, MESSAGE_KEY_ImageTransferId, s_cancel_id);
    if (app_message_outbox_send() == APP_MSG_OK) return;
  }
  if (++s_cancel_tries < 8) s_cancel_timer = app_timer_register(125, cancel, NULL);
}

// Free the buffer immediately, regardless of whether the outbox is available.
static void abort_transfer(void) {
  cancel_timer(&s_timer);
  if (s.id && s.sent) {
    cancel_timer(&s_cancel_timer);
    s_cancel_id = s.id;
    s_cancel_tries = 0;
    cancel(NULL);
  }
  s.id = 0;
  if (s.bitmap) gbitmap_destroy(s.bitmap);
  s.bitmap = NULL;
  free(s.bytes);
  s.bytes = NULL;
}

void photo_close(void) {
  abort_transfer();
  memset(&s, 0, sizeof(s));
}

void photo_reset(void) {
  photo_close();
  cancel_timer(&s_cancel_timer);
}

static void fail(void *context) {
  s_timer = NULL;
  abort_transfer();
  photo_redraw();
}

static void request(void *context) {
  s_timer = NULL;
  DictionaryIterator *out;
  if (app_message_outbox_begin(&out) != APP_MSG_OK) {
    if (++s.attempts < 30 && (s_timer = app_timer_register(100, request, NULL))) return;
    fail(NULL);
    return;
  }
  dict_write_cstring(out, MESSAGE_KEY_Command, "image_open");
  dict_write_cstring(out, MESSAGE_KEY_ImageToken, s.token);
  dict_write_uint32(out, MESSAGE_KEY_ImageTransferId, s.id);
  dict_write_uint32(out, MESSAGE_KEY_ImageSize, s.budget);
  dict_write_uint16(out, MESSAGE_KEY_ImageWidth, s.box.w);
  dict_write_uint16(out, MESSAGE_KEY_ImageHeight, s.box.h);
  dict_write_uint8(out, MESSAGE_KEY_SyncFlags, PBL_IF_COLOR_ELSE(0, 1));
  s.sent = app_message_outbox_send() == APP_MSG_OK;
  if (!s.sent || !(s_timer = app_timer_register(22000, fail, NULL))) fail(NULL);
}

void photo_open(const PgMessage *m) {
  LongTextLayer *reader = long_text_window_get_layer();
  Layer *layer = scroll_layer_get_layer(long_text_layer_get_scroll_layer(reader));
  GSize screen = layer_get_bounds(layer).size;
  int width = PBL_IF_ROUND_ELSE(screen.w * 7 / 10, screen.w);
  int height = PBL_IF_ROUND_ELSE(width, screen.h);
  s.top = PBL_IF_ROUND_ELSE((screen.h - height) / 2, 0);
  // Reserve the final aspect ratio now: receiving pixels must not move the caption.
  if (m->width && m->height && m->width <= 1280 && m->height <= 1280) {
    if (width * m->height > height * m->width) width = height * m->width / m->height;
    else height = width * m->height / m->width;
  }
  s.box = GSize(width ? width : 1, height ? height : 1);
  strcpy(s.token, m->image);
  s.header = long_text_layer_add_header(reader, s.top + s.box.h + 4, draw);
  if (!s.header) return;
  // Preserve room for later text chunks, their index and the voice UI.
  int remaining = m->text_bytes - strlen(m->text);
  int available = (int)heap_bytes_free() - 9000 - 2 * remaining;
  if (available < 2048) return;
  s.budget = available >= 24576 ? 24576 : available / 1024 * 1024;
  if (++s_serial > INT32_MAX) s_serial = 1;
  s.id = s_serial;
  s_timer = app_timer_register(100, request, NULL);
  if (!s_timer) fail(NULL);
}

static uint32_t number(DictionaryIterator *in, uint32_t key) {
  Tuple *t = dict_find(in, key);
  if (!t || (t->type != TUPLE_UINT && t->type != TUPLE_INT)) return UINT32_MAX;
  if (t->length == 1) return t->value->uint8;
  if (t->length == 2) return t->value->uint16;
  return t->length == 4 ? t->value->uint32 : UINT32_MAX;
}

static uint32_t row_bytes(int width) {
  return PBL_IF_COLOR_ELSE((width + 1) / 2, (width + 31) / 32 * 4);
}

static bool accept(DictionaryIterator *in, const char *type) {
  if (!strcmp(type, "image_start")) {
    uint32_t w = number(in, MESSAGE_KEY_ImageWidth), h = number(in, MESSAGE_KEY_ImageHeight);
    uint32_t size = number(in, MESSAGE_KEY_ImageSize);
    if (s.bytes || !w || !h || w > (uint32_t)s.box.w || h > (uint32_t)s.box.h ||
        size > s.budget || size + 7000 > heap_bytes_free() ||
        size != PBL_IF_COLOR_ELSE(28, 12) + row_bytes(w) * h) return false;
    s.total = size;
    s.image = GSize(w, h);
    s.bytes = malloc(size);
    return s.bytes != NULL;
  }
  if (!s.bytes) return false;
  if (!strcmp(type, "image_chunk")) {
    Tuple *data = dict_find(in, MESSAGE_KEY_ImageData);
    if (!data || data->type != TUPLE_BYTE_ARRAY || !data->length ||
        number(in, MESSAGE_KEY_Index) != s.offset || data->length > s.total - s.offset) return false;
    memcpy(s.bytes + s.offset, data->value->data, data->length);
    s.offset += data->length;
    return true;
  }
  // Check the complete native PBI header before giving a pointer to the SDK.
  if (strcmp(type, "image_done") || s.offset != s.total) return false;
  const uint8_t header[12] = {row_bytes(s.image.w), 0, PBL_IF_COLOR_ELSE(8, 0), 16,
                              0, 0, 0, 0, s.image.w, 0, s.image.h, 0};
  if (memcmp(s.bytes, header, sizeof(header))) return false;
  s.bitmap = gbitmap_create_with_data(s.bytes);
  if (!s.bitmap) return false;
  s.id = 0;
  photo_redraw();
  return true;
}

bool photo_receive(DictionaryIterator *in, const char *type) {
  if (!s.id || !s.sent || number(in, MESSAGE_KEY_ImageTransferId) != s.id) return true;
  cancel_timer(&s_timer);
  if (!accept(in, type) || (s.id && !(s_timer = app_timer_register(10000, fail, NULL)))) fail(NULL);
  return true;
}
