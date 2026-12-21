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

typedef void (*RecordingStop)(void *context);
typedef void (*RecordingDone)(RecordingResult result, void *context);

// Select requests a transport stop and waits for a final result. Back cancels.
// The host owns the microphone and phone transport. Call on the app UI thread.
bool recording_screen_open(RecordingStop stop, RecordingDone done, void *context);
void recording_screen_request_stop(void); // Same as pressing Select.
void recording_screen_final_chunk(size_t index, const char *text);
void recording_screen_final_done(size_t count);
void recording_screen_append(const char *delta);
void recording_screen_set_hint(const char *hint);
void recording_screen_layout(void); // Forward the app's unobstructed-area callback.
void recording_screen_finish(RecordingStatus status, const char *error); // Error/cancel only.
void recording_screen_destroy(void); // Shutdown without a completion callback.

void recording_text_clear(RecordingText *text);
