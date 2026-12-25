// Normalized phone state. Neither Telegram objects nor watch layout live here.
// Chat IDs include the peer type (e.g. "g:42"); message IDs are scoped to a chat.
function key(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9:_-]{1,23}$/.test(value)) {
    throw new Error('invalid key');
  }
  return value;
}

function number(value) {
  if (!Number.isInteger(value) || value < 0 || value > 2147483647) {
    throw new Error('invalid number');
  }
  return value;
}

function messageId(value) {
  if (!number(value)) throw new Error('missing message id');
  return value;
}

// A wire prefix must fit including its C terminator. Never split a code point.
function textRange(value, limit, offset) {
  var text = String(value || '').replace(/\0/g, '\uFFFD');
  var bytes = 0, start = offset ? -1 : 0, end = 0;
  for (var i = 0; i < text.length;) {
    var cp = text.codePointAt(i);
    bytes += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
    i += cp > 65535 ? 2 : 1;
    if (bytes === offset) start = i;
    if (bytes <= offset + limit) end = i;
  }
  if (start < 0) throw new Error('invalid UTF-8 offset');
  return {text: text.slice(start, end), bytes: bytes};
}

function clip(text, limit) {
  return textRange(text, limit, 0).text;
}

function chatRow(chat) {
  return {
    ChatId: chat.id, Sender: clip(chat.title, 47), Text: clip(chat.preview, 71),
    MessageId: number(chat.lastId || 0), SyncTime: number(chat.time || 0),
    UnreadCount: number(chat.unread || 0), ImageToken: chat.avatar ? key(chat.avatar) : '',
    SyncFlags: (chat.pinned ? 1 : 0) | (chat.muted ? 2 : 0) | (chat.group ? 4 : 0) |
               (chat.unreadMark ? 8 : 0) | (chat.outgoing ? 16 : 0) | (chat.read ? 32 : 0)
  };
}

function messageRow(chatId, m, history) {
  // Resolve from this chat's loaded page, not just its nine visible rows.
  // Recompute on projection so edits and eviction need no extra fetch or cache.
  var original = m.replyTo && (m.replyPeer == null || m.replyPeer === chatId) && history[m.replyTo];
  var quote = m.replyText || (original && original.text) || '';
  var body = textRange(m.text, 459, 0);
  return {
    ChatId: chatId, MessageId: m.id, Sender: clip(m.sender, 35),
    Text: body.text, SyncBytes: body.bytes, SyncTime: number(m.time || 0),
    SyncFlags: (m.outgoing ? 16 : 0) | (m.read ? 32 : 0) | (m.edited ? 64 : 0),
    Reactions: clip(m.reactions, 63), ReplyTo: number(m.replyTo || 0),
    ReplySender: clip(m.replySender || (original && original.sender) || '', 35),
    ReplyText: clip(quote.replace(/\s+/g, ' ').trim(), 95),
    ForwardSender: clip(m.forwardSender, 35), ForwardText: clip(m.forwardText, 95),
    ImageToken: m.image ? key(m.image) : '',
    ImageWidth: number(m.width || 0), ImageHeight: number(m.height || 0)
  };
}

function byRecent(a, b) {
  return Number(!!b.pinned) - Number(!!a.pinned) ||
         (a.pinned && (a.pinOrder || 0) - (b.pinOrder || 0)) ||
         (b.time || 0) - (a.time || 0) || a.id.localeCompare(b.id);
}

function create() {
  var chats = Object.create(null);
  var history = Object.create(null);

  function clear() {
    chats = Object.create(null);
    history = Object.create(null);
  }

  function putChat(chat) {
    var id = key(chat.id);
    chats[id] = Object.assign({}, chat);
  }

  function removeChat(id) {
    delete chats[id];
    delete history[id];
  }

  function setLast(chat, last) {
    chat.lastId = last ? last.id : 0;
    chat.preview = last ? last.text || (last.image ? '[photo]' : '') : '';
    chat.time = last ? last.time : 0;
    chat.outgoing = !!(last && last.outgoing);
    chat.read = !!(last && last.read);
  }

  // Backfill and live events share the same index. An old edit must not bump
  // the conversation. The adapter supplies unread counts, never infer +1.
  function putMessage(id, message) {
    var chat = chats[id];
    if (!chat) throw new Error('unknown conversation');
    if (!history[id]) history[id] = Object.create(null);
    history[id][messageId(message.id)] = Object.assign({}, message);
    if (message.id >= (chat.lastId || 0)) setLast(chat, message);
  }

  function messages(id) {
    var index = history[id] || {};
    return Object.keys(index).map(function(k) { return index[k]; })
      .sort(function(a, b) { return a.id - b.id; });
  }

  // Replace a fetched history slice atomically. Dialog metadata (not a
  // backfilled message) owns the list preview, ordering and unread count.
  function replaceHistory(id, rows, older, newer) {
    var next = Object.create(null);
    rows.forEach(function(m) { next[messageId(m.id)] = m; });
    history[id] = next;
    chats[id].hasOlder = older;
    chats[id].hasNewer = newer;
  }

  function removeMessage(id, mid) {
    if (!history[id] || !history[id][mid]) return;
    delete history[id][mid];
    if (chats[id].lastId === mid) setLast(chats[id], messages(id).pop());
  }

  // The reader can resume at the byte length of the prefix it already has.
  function text(id, mid, offset) {
    var m = history[id] && history[id][messageId(mid)];
    return m ? textRange(m.text, 1024, number(offset)) : null;
  }

  // Walk by position, not message ID arithmetic: Telegram IDs can have gaps.
  function advance(id, anchor) {
    var rows = messages(id);
    var pos = 0;
    while (pos < rows.length && rows[pos].id <= anchor) pos++;
    return rows.length ? rows[Math.min(rows.length - 1, pos + 3)].id : 0;
  }

  function list() {
    var rows = Object.keys(chats).map(function(id) { return chats[id]; }).sort(byRecent);
    return {rows: rows.slice(0, 20).map(chatRow), older: rows.length > 20, newer: false};
  }

  // A fixed upper bound keeps new arrivals from displacing history being read.
  // No upper bound means follow the latest messages.
  function window(id, through) {
    var rows = messages(id);
    var end = rows.length;
    if (through) while (end && rows[end - 1].id > through) end--;
    var start = Math.max(0, end - 9);
    return {
      rows: rows.slice(start, end).map(function(m) { return messageRow(id, m, history[id]); }),
      older: start > 0 || !!(chats[id] && chats[id].hasOlder),
      newer: end < rows.length || !!(chats[id] && chats[id].hasNewer)
    };
  }

  return {clear:clear, replaceHistory: replaceHistory, putChat: putChat, removeChat: removeChat, putMessage: putMessage,
          removeMessage: removeMessage, list: list, window: window, text: text, advance: advance};
}

module.exports = {create: create};
