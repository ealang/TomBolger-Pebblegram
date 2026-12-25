# Pebblegram model and sync

Run `pebble build` at the repository root for the live app. The root manifest
retains Pebblegram's UUID and saved phone settings. The active UI and phone
entry point are in `prototype/src`; the root build adds the shared voice,
authentication and image code from `src`. The old monolithic app and JS
entry point are not built. The login/settings form is bundled locally.

Select **Voice message** at the bottom of a chat, or hold a message to
dictate a quoted reply. Time 2 and Round 2 stream transcription; other
targets use native dictation. The watch snapshots chat and message IDs
before recording and authorizes delivery only after completion. The phone
consumes the draft once, appends the configured signature if it fits, and
does not retry an ambiguous Telegram send. Check the conversation before
resending if the header says **Send unconfirmed**.

## When Pebblegram requests data

- At launch after login, back to the list and manual refresh (hold Select
  on a conversation), fetch up to 20 main-folder dialogs from Telegram.
- Opening a conversation always fetches the newest 12 messages via the
  dialog's input peer. The watch displays up to nine; cached bubbles never
  suppress the request. Returning to live also refreshes the latest slice.
- Scroll positions within a page stay on the watch. At history boundaries
  the watch requests an overlapping window, usually moving four messages.
  The phone serves it locally when possible; otherwise it requests up to
  12 older or newer messages. The active slice retains at most nine extra
  rows of overlap when moving forward.
- Telegram notifications for new messages, edits, deletions and read-state
  changes are coalesced for 400 ms. Refresh the dialog list and the affected
  open thread (including its history bound if pinned). Unscoped changes and
  reconnection also check the active window. Typing and presence do nothing.
  There is no periodic Telegram history poll.
- A long message starts with its watch prefix. On opening it, the watch
  requests the remaining bytes from the phone's loaded message in chunks
  of up to 1 KiB. This triggers no extra Telegram download.
- After a transport failure the sender restarts synchronization. The watch's
  five-second watchdog may also request a restart. A retry of the same pending
  read uses the newest view number rather than discarding a slow reply.
  A failed Telegram read shows an error; retry by reopening or refreshing.

- After the watch displays a fresh live tail for 450 ms, it sends the
  last visible ID. The phone marks an unread chat through that ID, not
  through messages that might have arrived since. Previews and history
  do not trigger reads.
- Visible rows request avatars and photo/still thumbnails by token. The
  phone returns one small bitmap per request, not full media. The watch
  caches eight images and falls back to initials or text when unavailable.
  Voice events take priority over queued image and sync packets.

## Trying the simulator

Use `pebble build` in `prototype/` for deterministic tests
with no Telegram client. This replaces Lab only. Source paths below are
relative to `prototype/`.

Twenty synthetic conversations load progressively. Select opens a conversation;
hold Select on the list to inject a burst of twelve. Every ten seconds another
message arrives, targeting the open conversation if there is one.

Each chat starts with 36 messages. The watch initially follows the latest nine.
Scroll up to pin history and move through overlapping windows. A dot in the
header means newer messages are available. Scroll back down to resume following.
Select a bubble for the full text; Back returns to the same thread, then the list.
The "Field notes" message (#35) has numbered paragraphs and an END 18 marker
to check long reads and UTF-8 boundaries. The simulator resets on restart.

## Recent conversations

On reopen the watch immediately draws up to three cached bubbles, then
requests the latest window as usual. Only completed windows without newer
messages replace a preview. Paged history and partial batches do not. This
is a display cache, not part of the phone's acknowledged sync state. It
keeps three peers by last visit in RAM, not message
bodies. Restarting the app clears it. A tap before refresh completes waits
for the matching message ID in the fresh window.

In the simulator, to check freshness, open a chat, return to the list, hold Select to inject
a burst and reopen it. The new tail should replace the old preview even
with no overlapping message IDs. Also try scrolling back before closing:
reopening should show the latest messages, not the old page.

## Data

- `src/pkjs/sync/model.js`: call `create()`. Supply complete conversation
  records with `putChat` (id, title, preview, lastId, time, unread, flags,
  optional avatar) before calling `putMessage(chatId, message)`. A message
  includes id, sender, text, time, direction, optional reply/forward context,
  reactions and image reference. Replacing a record by ID is also how edits
  work. Use `removeChat` and `removeMessage` for deletes.
- Chat IDs are short strings with a peer type, e.g. `u:42`, `g:42`, `c:42`.
  Message IDs are positive integers local to a chat. Use Unix seconds for time,
  and opaque keys (not image bytes) for avatars and inline images.
- The adapter owns unread counts and history completeness. A message updates
  its chat preview if it is the latest. If a delete exposes a predecessor we
  don't have, the adapter must supply the corrected chat from Telegram.
- `list()` returns up to 20 pinned/recent conversations. `window(chatId, through)`
  returns up to 9 messages oldest first, ending at or before the given ID.
  Zero follows the latest; a fixed bound keeps new arrivals from moving history.
  Set the chat's `hasOlder` when older rows exist outside the phone's data.
- `src/c/pg_model.h`: zero-initialize one PgModel off the stack. The host test
  measures 11,600 bytes, excluding layout and images. Reference selections by
  ID; rows move. Compare strlen(text) with text_bytes to detect a short prefix.
  Phone-side `text(chatId, messageId, offset)` returns up to 1 KiB starting at
  a UTF-8 byte boundary. Not a page of rendered text.

## Transport

1. Use `pg_request` to write a watch request: `sync_start` on launch or recovery,
   `sync_view` on navigation. ChatId is empty for the list. MessageId is the
   history bound. Index=1 advances up to four actual messages past that ID.
   A new SyncView number identifies each navigation.
2. Create the phone sender with `sync.create(model, send, onFailure)`. Pass
   named AppMessage dictionaries to `request` and call `refresh()` after each
   batch of model changes. This diffs local state; it never fetches Telegram.
3. `send(packet, ack, nack)` must invoke exactly one callback. The sender tracks
   acknowledged rows, not pending ones. A busy transport coalesces changes.
   The active message window has priority over the list. SyncView zero is
   reserved for list updates, which remain valid across navigation.
4. `pg_apply` handles reset, put (insert/replace by ID at Index), remove by ID
   and done (row count and older/newer bits). Redraw the indicated window;
   ready means a batch finished, not that Telegram is online. Old thread
   packets are ignored. On PG_RESYNC request a fresh start. A transport failure
   pauses sending; the next request rebuilds both mirrors from scratch.
5. `get_text` requests bytes starting at Index for a specific chat and message.
   The sender serializes each body response with normal sync. The watch copies
   the existing preview into LongTextLayer, requests the remainder in UTF-8
   ranges and appends each range in place. The reader indexes two wrapped
   lines per block, reflows only the last block plus incoming text, and draws
   the visible blocks inside a native ScrollLayer. It allocates for the open
   message only, up to 16 KiB and 30,000 layout pixels. The component source
   matches Scroll Bench c7de71a. The simulator does not edit text in
   place; add a revision check before supporting live edits during a transfer.

From the repository root, run `node --test test/*.test.js` with a C compiler. The simulator replays
JavaScript packets through the watch receiver with a host Dictionary shim.
It does not exercise Bluetooth, the UI, or a real Telegram session.

The Lab simulator omits voice, media downloads and Telegram read receipts.

## Touch regression check (Time 2)

Use real touch input or QEMU absolute pointer events, not emulated buttons.
The native non-centered menu can move without changing its selected row.

1. Scroll the list down with buttons. Pan back to the top and wait for two
   new arrivals. The top stays visible; the highlight may remain offscreen.
2. Open a thread and drag down about 150 pixels. Wait at least ten seconds.
   The newer-message dot should appear with no movement of the bubbles.
3. Pan to the oldest loaded message. After the fling settles, keep dragging
   into older history, then reverse direction. The bubble at the center
   should stay in place as the adjacent page arrives. At the live end the
   next incoming message should be visible automatically.
4. Open Field notes and swipe repeatedly until END 18, including fast flicks.
   Stay there for another arrival. Back should still return to the thread.
