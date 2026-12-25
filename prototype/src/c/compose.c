#include "compose.h"
#include "message_keys.auto.h"
#include <string.h>

#ifndef LAB_SIMULATOR
#if defined(PBL_PLATFORM_EMERY) || defined(PBL_PLATFORM_GABBRO)
#include "voice.h"
#define LIVE_MIC
static bool s_text;
#else
static DictationSession *s_session;
static char s_body[400];
#endif

// Navigation, new arrivals and list reordering must not retarget a draft.
static char s_chat[24], s_status[48];
static uint32_t s_reply;
static int s_tries;
static AppTimer *s_retry, *s_hide;
static void (*s_redraw)(void);

const char *compose_status(void) { return s_status[0] ? s_status : NULL; }

static void hide(void *context) {
  s_hide = NULL;
  s_status[0] = 0;
  s_redraw();
}

static void status(const char *text) {
  if (s_hide) app_timer_cancel(s_hide);
  s_hide = NULL;
  snprintf(s_status, sizeof(s_status), "%s", text);
  if (*text) s_hide = app_timer_register(3000, hide, NULL);
  s_redraw();
}

static void release(const char *message) {
  s_chat[0] = 0;
  status(message);
}

// Retry only local contention before handing the command to AppMessage.
// A failed delivery may already have sent the Telegram message.
static void send(void *context) {
  s_retry = NULL;
  DictionaryIterator *out;
  if (app_message_outbox_begin(&out) != APP_MSG_OK) {
    if (++s_tries < 20 && (s_retry = app_timer_register(150, send, NULL))) return;
    release("Not sent");
    return;
  }
#ifdef LIVE_MIC
  dict_write_cstring(out, MESSAGE_KEY_Command, "voice_send");
#else
  dict_write_cstring(out, MESSAGE_KEY_Command, "send_message");
  dict_write_cstring(out, MESSAGE_KEY_Text, s_body);
#endif
  dict_write_cstring(out, MESSAGE_KEY_ChatId, s_chat);
  dict_write_uint32(out, MESSAGE_KEY_ReplyTo, s_reply);
  if (app_message_outbox_send() != APP_MSG_OK) release("Not sent");
  else status("Sending...");
}

#ifdef LIVE_MIC
static void layout(void *context) { voice_layout(); }

static void event(VoiceEvent kind, const char *text, void *context) {
  switch (kind) {
    case VoiceStarted: return;
    case VoiceText: s_text = true; return;
    case VoiceCancelled: release(""); return;
    case VoiceError: release(text ? text : "Voice failed"); return;
    case VoiceCompleted:
      if (s_text) send(NULL);
      else release("Nothing to send");
      return;
  }
}
#else
static void dictation(DictationSession *session, DictationSessionStatus result, char *text, void *ctx) {
  if (result == DictationSessionStatusSuccess && text && *text && strlen(text) < sizeof(s_body)) {
    strcpy(s_body, text);
    send(NULL);
  } else release("Not sent");
}
#endif

void compose_start(const char *chat, uint32_t reply) {
  if (s_chat[0]) { status("Voice busy"); return; }
  strcpy(s_chat, chat);
  s_reply = reply;
  s_tries = 0;
  status("");
#ifdef LIVE_MIC
  s_text = false;
  if (!voice_record_with_policy(VoiceDismissOnStop, event, NULL)) release("Recorder busy");
#else
  if (!s_session) s_session = dictation_session_create(sizeof(s_body) - 1, dictation, NULL);
  if (!s_session || dictation_session_start(s_session) != DictationSessionStatusSuccess)
    release("Dictation failed");
#endif
}

static bool delivery(DictionaryIterator *out, bool ok) {
  Tuple *cmd = dict_find(out, MESSAGE_KEY_Command);
  if (!cmd || (strcmp(cmd->value->cstring, "voice_send") && strcmp(cmd->value->cstring, "send_message")))
    return false;
  s_chat[0] = 0;
  if (!ok) status("Send unconfirmed");
  return true;
}

static void sent(DictionaryIterator *out, void *context) {
#ifdef LIVE_MIC
  if (voice_outbox_sent(out)) return;
#endif
  delivery(out, true);
}

bool compose_failed(DictionaryIterator *out, AppMessageResult result) {
#ifdef LIVE_MIC
  if (voice_outbox_failed(out, result)) return true;
#endif
  return delivery(out, false);
}

bool compose_receive(DictionaryIterator *in) {
#ifdef LIVE_MIC
  if (voice_inbox(in)) return true;
#endif
  Tuple *type = dict_find(in, MESSAGE_KEY_Type);
  if (!type || type->type != TUPLE_CSTRING || strcmp(type->value->cstring, "status")) return false;
  Tuple *text = dict_find(in, MESSAGE_KEY_Text);
  if (text && text->type == TUPLE_CSTRING) status(text->value->cstring);
  return true;
}

void compose_init(void (*redraw)(void)) {
  s_redraw = redraw;
  app_message_register_outbox_sent(sent);
#ifdef LIVE_MIC
  voice_init_shared();
  unobstructed_area_service_subscribe((UnobstructedAreaHandlers){.did_change = layout}, NULL);
#endif
}

void compose_deinit(void) {
  if (s_hide) app_timer_cancel(s_hide);
  if (s_retry) app_timer_cancel(s_retry);
#ifdef LIVE_MIC
  unobstructed_area_service_unsubscribe();
  voice_deinit();
#else
  if (s_session) dictation_session_destroy(s_session);
#endif
}
#else
void compose_init(void (*redraw)(void)) {}
void compose_start(const char *chat, uint32_t reply) {}
bool compose_receive(DictionaryIterator *in) { return false; }
bool compose_failed(DictionaryIterator *out, AppMessageResult result) { return false; }
const char *compose_status(void) { return NULL; }
void compose_deinit(void) {}
#endif
