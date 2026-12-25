#include "compose.h"
#ifdef LIVE_MIC
#include "quote.h"
#include "reader.h"
#include "list.h"
#include "voice.h"

// One window, two independent scroll positions. Build the draft offscreen
// from the same deltas the phone accumulates, including the final words.
static Window *s_window;
static LongTextLayer *s_original, *s_draft;
static Layer *s_title;
static const char *s_label;
// Round text already has a top inset; put the header inside it.
#define TOP PBL_IF_ROUND_ELSE(0, HEADER_H)
static QuoteDone s_done;
static enum { Recording, Finishing, Ready, Retaking } s_phase;
static bool s_has_text;

static void record(void);

static void header(Layer *layer, GContext *ctx) {
  GRect r = layer_get_bounds(layer);
  graphics_context_set_fill_color(ctx, GColorCobaltBlue);
  graphics_fill_rect(ctx, r, 0, GCornerNone);
  graphics_context_set_text_color(ctx, GColorWhite);
  graphics_draw_text(ctx, s_label, fonts_get_system_font(FONT_KEY_GOTHIC_18_BOLD),
      GRect(0, PBL_IF_ROUND_ELSE(10, 3), r.size.w, 23),
      GTextOverflowModeTrailingEllipsis, GTextAlignmentCenter, NULL);
}

static void title(const char *label) {
  s_label = label;
  layer_mark_dirty(s_title);
}

static void unload(Window *window) {
  s_window = NULL;
  reader_detach();
  voice_cancel();
  window_set_click_config_provider(window, NULL);
  long_text_layer_destroy(s_original);
  long_text_layer_destroy(s_draft);
  layer_destroy(s_title);
  window_destroy(window);
  if (s_done) s_done(false, NULL);  // e.g. logout or system Back
}

void quote_close(void) {
  if (s_window) window_stack_remove(s_window, false);
}

static void finish(bool submit, const char *error) {
  QuoteDone done = s_done;
  s_done = NULL;
  quote_close();
  done(submit, error);
}

void quote_layout(void) {
  if (!s_window) return;
  Layer *root = window_get_root_layer(s_window);
  GRect clear = layer_get_unobstructed_bounds(root);
  bool review = s_phase == Ready || s_phase == Finishing;
  long_text_layer_set_height(review ? s_draft : s_original, clear.origin.y + clear.size.h - TOP);
}

static void show(bool review) {
  ScrollLayer *off = long_text_layer_get_scroll_layer(review ? s_original : s_draft);
  ScrollLayer *on = long_text_layer_get_scroll_layer(review ? s_draft : s_original);
  layer_remove_from_parent(scroll_layer_get_layer(off));
  layer_add_child(window_get_root_layer(s_window), scroll_layer_get_layer(on));
  layer_add_child(window_get_root_layer(s_window), s_title);
  scroll_layer_set_click_config_onto_window(on, s_window);
}

static void event(VoiceEvent kind, const char *text, void *context) {
  if (!s_window) return; // Cancellation can finish after returning to the chat.
  if (kind == VoiceError) {
    finish(false, text ? text : "Voice failed");
  } else if (s_phase == Retaking) {
    if (kind == VoiceCancelled || kind == VoiceCompleted) record();
  } else if (kind == VoiceText) {
    if (!long_text_layer_append(s_draft, text)) {
      finish(false, "Reply too long. Not sent.");
      return;
    }
    if (*text) s_has_text = true;
  } else if (kind == VoiceCompleted) {
    s_phase = Ready;
    title(s_has_text ? "Select to send" : "Back to retry");
    if (!s_has_text) long_text_layer_set_text(s_draft, "No speech detected.");
  } else if (kind == VoiceCancelled) {
    finish(false, NULL);
  }
}

static void record(void) {
  s_phase = Recording;
  s_has_text = false;
  title("Quote reply");
  quote_layout();
  if (!voice_record_with_policy(VoiceNoWindow, event, NULL)) finish(false, "Recorder busy");
}

static void select_click(ClickRecognizerRef recognizer, void *context) {
  if (s_phase == Recording) {
    s_phase = Finishing;
    title("Finalizing...");
    show(true);
    voice_stop();
  } else if (s_phase == Ready && s_has_text) {
    finish(true, NULL);
  }
}

static void back_click(ClickRecognizerRef recognizer, void *context) {
  if (s_phase == Recording || s_phase == Retaking) {
    finish(false, NULL);
    return;
  }
  if (!long_text_layer_set_text(s_draft, "")) {
    finish(false, "Could not restart");
    return;
  }
  show(false);
  if (s_phase == Finishing) {
    // Do not let the previous take's tail leak into the next one.
    s_phase = Retaking;
    title("Restarting...");
    voice_cancel();
  } else record();
}

static void clicks(void *context) {
  window_single_click_subscribe(BUTTON_ID_SELECT, select_click);
  window_single_click_subscribe(BUTTON_ID_BACK, back_click);
}

void quote_open(const char *chat, const PgMessage *message, GFont font, QuoteDone done) {
  if (message->text_bytes > 16384) {
    done(false, "Message exceeds 16 KiB.");
    return;
  }
  Window *window = window_create();
  if (!window) {
    done(false, "Could not open reply");
    return;
  }
  Layer *root = window_get_root_layer(window);
  GRect box = layer_get_bounds(root);
  s_title = layer_create(GRect(0, 0, box.size.w, HEADER_H));
  box.origin.y = TOP;
  box.size.h -= TOP;
  s_original = long_text_layer_create(window, box, font, message->text, 0);
  s_draft = long_text_layer_create(window, box, font, "", 0);
  if (!s_original || !s_draft || !s_title) {
    window_set_click_config_provider(window, NULL);
    long_text_layer_destroy(s_original);
    long_text_layer_destroy(s_draft);
    if (s_title) layer_destroy(s_title);
    window_destroy(window);
    done(false, "Could not open reply");
    return;
  }
  s_window = window;
  s_done = done;
  window_set_window_handlers(window, (WindowHandlers){.unload = unload});
  layer_set_update_proc(s_title, header);
  title("Quote reply");
  ScrollLayerCallbacks callbacks = {.click_config_provider = clicks};
  scroll_layer_set_callbacks(long_text_layer_get_scroll_layer(s_original), callbacks);
  scroll_layer_set_callbacks(long_text_layer_get_scroll_layer(s_draft), callbacks);
  show(false);
  window_stack_push(window, false);
  reader_fetch(chat, message, s_original);
  record();
}
#endif
