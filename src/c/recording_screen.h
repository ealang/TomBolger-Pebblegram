#pragma once

#include <stdbool.h>
#include <stddef.h>

typedef struct {
  char *data;       // UTF-8, NUL-terminated when non-NULL
  size_t length;
  size_t capacity;
} RecordingText;

typedef enum {
  RecordingSuccess,    // Empty text is a valid result.
  RecordingCancelled,  // No text is handed back.
  RecordingError,      // May carry partial text.
} RecordingStatus;

typedef struct {
  RecordingStatus status;
  RecordingText text;  // Ownership passes to the callback. Clear when finished.
  const char *error;   // Only valid for the duration of the callback.
} RecordingResult;

typedef void (*RecordingDone)(RecordingResult result, void *context);

// One foreground Recording window at a time. Select completes; Back cancels.
// The host starts/stops its audio transport and routes messages to this screen.
bool recording_screen_open(RecordingDone done, void *context);
void recording_screen_append(const char *delta);
void recording_screen_set_hint(const char *hint);
void recording_screen_layout(void); // Forward the app's unobstructed-area callback.
void recording_screen_finish(RecordingStatus status, const char *error);
void recording_screen_destroy(void); // Shutdown without a completion callback.

// Shared with the demo's review screen so pending phone deltas can be appended
// after ownership has transferred. A full buffer is left intact on failure.
bool recording_text_append(RecordingText *text, const char *delta);
void recording_text_clear(RecordingText *text);
