// Host substitute for the handful of Pebble Dictionary APIs used by pg_model.
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

enum { TUPLE_INT, TUPLE_UINT, TUPLE_CSTRING };
typedef union {
  int8_t int8;
  uint8_t uint8;
  int16_t int16;
  uint16_t uint16;
  int32_t int32;
  char cstring[1024];
} Value;
typedef struct { int key, type, length; Value *value; } Tuple;
typedef struct { Tuple entries[32]; int count; Value values[32]; } DictionaryIterator;

static inline Tuple *dict_find(DictionaryIterator *d, int key) {
  for (int i = 0; i < d->count; i++) if (d->entries[i].key == key) return &d->entries[i];
  return NULL;
}

static inline int dict_write_cstring(DictionaryIterator *d, int key, const char *s) {
  if (d->count >= 32 || strlen(s) >= 1024) return 1;
  int i = d->count++;
  strcpy(d->values[i].cstring, s);
  d->entries[i] = (Tuple){key, TUPLE_CSTRING, (int)strlen(s) + 1, &d->values[i]};
  return 0;
}

static inline int dict_write_uint32(DictionaryIterator *d, int key, uint32_t n) {
  if (d->count >= 32) return 1;
  int i = d->count++;
  d->values[i].int32 = n;
  d->entries[i] = (Tuple){key, TUPLE_UINT, 4, &d->values[i]};
  return 0;
}
