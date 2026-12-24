# Pebblegram model and sync prototype

The phone owns conversation and message data. The watch holds a bounded copy for
rendering. [Pebblegram Lab](../prototype) runs the conversation list on this
model with a simulated phone feed. Build with `cd prototype && pebble build`.
The lab has a separate UUID, contains no Telegram or voice client, and does
not replace the main app. Source paths below are relative to `prototype/`.

## Trying the list

Twenty synthetic conversations load progressively. Every ten seconds a
message moves a conversation to the top. Scroll away from the top and check
the highlight stays with the selected chat. Press Select to inject a message
into that chat, or hold Select for a burst of twelve. The phone emits twelve
events; the sender coalesces intermediate states while waiting for an ACK.
Watch the unread badge, preview and ordering. Reopening the app restarts the
simulation. Selecting a chat does not yet open a conversation.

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
   history bound. A new SyncView number identifies each navigation.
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

From the repository root, run `node --test test/*.test.js` with a C compiler. The simulator replays
JavaScript packets through the watch receiver with a host Dictionary shim.
It does not exercise Bluetooth, the UI, or a real Telegram session.

Next: wire the message list to the model and simulate opening a conversation.
History fetches, full-text transfers, image delivery, additional recently viewed
caches, phone eviction policy and the Telegram adapter are later steps.
