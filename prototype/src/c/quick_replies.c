#include "quick_replies.h"
#include <string.h>

#define MAX_REPLIES 12

static char *s_lines;
static const char *s_items[MAX_REPLIES];
static uint16_t s_count;
static ActionMenu *s_menu;
static void (*s_selected)(const char *);

void quick_replies_set(const char *lines) {
  // ActionMenu borrows its labels until did_close, including during animation.
  if (!s_menu || action_menu_get_context(s_menu) != s_lines) free(s_lines);
  s_lines = NULL;
  if (s_menu && action_menu_get_context(s_menu) && s_selected) action_menu_close(s_menu, false);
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

static void choose(ActionMenu *menu, const ActionMenuItem *item, void *context) {
  s_selected(action_menu_item_get_label(item));
  s_selected = NULL;
}

static void closed(ActionMenu *menu, const ActionMenuItem *item, void *context) {
  s_menu = NULL;
  action_menu_hierarchy_destroy(action_menu_get_root_level(menu), NULL, NULL);
  if (context != s_lines) free(context);
  if (s_selected) s_selected(NULL);
}

static bool open_menu(const char **items, int count, void *owner, void (*selected)(const char *)) {
  if (s_menu || !count) return false;
  ActionMenuLevel *root = action_menu_level_create(count);
  if (!root) return false;
  for (int i = 0; i < count; i++) {
    if (!action_menu_level_add_action(root, items[i], choose, NULL)) {
      action_menu_hierarchy_destroy(root, NULL, NULL);
      return false;
    }
  }
  ActionMenuConfig config = {
    .root_level = root,
    .context = owner,
    .colors = {.background = GColorCobaltBlue, .foreground = GColorWhite},
    .align = ActionMenuAlignCenter,
    .did_close = closed,
  };
  s_selected = selected;
  s_menu = action_menu_open(&config);
  if (!s_menu) action_menu_hierarchy_destroy(root, NULL, NULL);
  return s_menu != NULL;
}

bool quick_replies_open(void (*selected)(const char *)) {
  return open_menu(s_items, s_count, s_lines, selected);
}

bool confirm_reply_open(void (*selected)(const char *)) {
  const char *items[] = {"Send", "Discard"};
  return open_menu(items, 2, NULL, selected);
}
