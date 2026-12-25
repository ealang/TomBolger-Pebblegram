#include "media.h"
#include "photo.h"
#include "message_keys.auto.h"
#include <string.h>

// Keep avatars independent so scrolling through photos cannot evict them.
// Keep the backing bytes until after destroying the non-owning GBitmap.
typedef struct {
  char token[24];
  uint32_t age;
  GBitmap *bitmap;
  uint8_t *bytes;
} Entry;

#if defined(PBL_PLATFORM_EMERY) || defined(PBL_PLATFORM_GABBRO)
enum { AVATARS = 20, THUMBS = 8 };
#else
enum { AVATARS = 6, THUMBS = 3 };
#endif
static Entry s_cache[AVATARS + THUMBS], *s_pending;
static AppTimer *s_timer;
static uint32_t s_age;
static void (*s_redraw)(void);

static void discard(Entry *e) {
  if (e->bitmap) gbitmap_destroy(e->bitmap);
  free(e->bytes);
  *e = (Entry){0};
}

void media_init(void (*redraw)(void)) { s_redraw = redraw; }

void media_clear(void) {
  photo_reset();
  if (s_timer) app_timer_cancel(s_timer);
  s_timer = NULL;
  s_pending = NULL;
  for (unsigned i = 0; i < sizeof(s_cache) / sizeof(*s_cache); i++) discard(&s_cache[i]);
}

static void finish(void *context) {
  s_timer = NULL;
  s_pending = NULL;
  photo_redraw();
  s_redraw();
}

static void request(void *context) {
  DictionaryIterator *out;
  if (app_message_outbox_begin(&out) != APP_MSG_OK) {
    s_timer = app_timer_register(200, request, NULL);
    if (!s_timer) s_pending = NULL;
    return;
  }
  dict_write_cstring(out, MESSAGE_KEY_Command, "image");
  dict_write_cstring(out, MESSAGE_KEY_ImageToken, s_pending->token);
  dict_write_uint8(out, MESSAGE_KEY_SyncFlags, PBL_IF_COLOR_ELSE(0, 1));
  bool ok = app_message_outbox_send() == APP_MSG_OK;
  s_timer = app_timer_register(ok ? 16000 : 50, finish, NULL);
  if (!s_timer) s_pending = NULL;
}

static GBitmap *lookup(const char *token, bool fetch) {
  if (!token[0]) return NULL;
  bool avatar = token[0] == 'a';
  Entry *first = s_cache + (avatar ? 0 : AVATARS), *old = first;
  for (Entry *e = first; e < first + (avatar ? AVATARS : THUMBS); ++e) {
    if (!strcmp(e->token, token)) {
      e->age = ++s_age;
      return e->bitmap;
    }
    if (e->age < old->age) old = e;
  }
  if (fetch && !s_pending && heap_bytes_free() > 8500) {
    discard(old);
    strcpy(old->token, token);
    old->age = ++s_age;
    s_pending = old;
    s_timer = app_timer_register(100, request, NULL);
    if (!s_timer) s_pending = NULL;
  }
  return NULL;
}

GBitmap *media_get(const char *token) { return lookup(token, true); }
GBitmap *media_cached(const char *token) { return lookup(token, false); }

static bool valid(const uint8_t *d, size_t size, bool avatar) {
  if (size < 12 || d[1] || d[3] != 16 || d[4] || d[5] || d[6] || d[7] || d[9] || d[11]) return false;
  int w = d[8], h = d[10];
  if (!w || !h || w > 72 || h > 48 || (avatar && (w != 30 || h != 30))) return false;
  if (d[2] == 8 && d[0] == (w + 1) / 2) return size == 28u + d[0] * h;
  return d[2] == 0 && d[0] == (w + 31) / 32 * 4 && size == 12u + d[0] * h;
}

bool media_receive(DictionaryIterator *in) {
  Tuple *type = dict_find(in, MESSAGE_KEY_Type);
  if (!type || type->type != TUPLE_CSTRING) return false;
  if (strncmp(type->value->cstring, "image_", 6) == 0) return photo_receive(in, type->value->cstring);
  if (strcmp(type->value->cstring, "image")) return false;
  Tuple *id = dict_find(in, MESSAGE_KEY_ImageToken);
  if (!s_pending || !id || id->type != TUPLE_CSTRING ||
      strcmp(id->value->cstring, s_pending->token)) return true;
  if (s_timer) app_timer_cancel(s_timer);
  Tuple *data = dict_find(in, MESSAGE_KEY_ImageData);
  if (data && data->type == TUPLE_BYTE_ARRAY && heap_bytes_free() > 5000 &&
      valid(data->value->data, data->length, s_pending->token[0] == 'a')) {
    s_pending->bytes = malloc(data->length);
    if (s_pending->bytes) {
      memcpy(s_pending->bytes, data->value->data, data->length);
      s_pending->bitmap = gbitmap_create_with_data(s_pending->bytes);
    }
  }
  finish(NULL);
  return true;
}
