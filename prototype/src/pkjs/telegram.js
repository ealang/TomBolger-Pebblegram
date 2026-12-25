// GramJS adapter. Keep input peers (including access hashes) on the
// phone. Watch IDs are stable, type-qualified strings, never JS numbers.
var PAGE = 12;
var WINDOW = 9;

function peerId(p) {
  if (!p) return '';
  if (p.channelId != null) return 'c:' + p.channelId;
  if (p.chatId != null) return 'g:' + p.chatId;
  if (p.userId != null) return 'u:' + p.userId;
  return '';
}

function seconds(value) {
  if (value instanceof Date) return Math.floor(value.getTime() / 1000);
  return Number(value) || 0;
}

function name(entity) {
  if (!entity) return '';
  return entity.title || [entity.firstName, entity.lastName].filter(Boolean).join(' ') ||
    entity.username || '';
}

function text(m) {
  if (!m) return '';
  if (m.message || m.text) return String(m.message || m.text).replace(/\r\n?/g, '\n');
  if (m.media) return m.media.photo ? '[Photo]' : '[Attachment]';
  return m.action ? '[Service message]' : '[Message]';
}

function dialog(d, order) {
  var raw = d.dialog || {}, m = d.message || {}, entity = d.entity || {};
  var id = peerId(raw.peer) || peerId(d.inputEntity);
  if (!id || !d.inputEntity) return null;
  var group = !!(d.isGroup || d.isChannel);
  var sender = group && !m.out && name(m.sender);
  var read = Number(raw.readOutboxMaxId) || 0;
  return {
    id: id, peer: d.inputEntity, readMax: read,
    avatar: entity.photo && entity.photo.photoId ? 'a:' + entity.photo.photoId : '',
    entity: entity,
    title: d.title || d.name || name(entity) || 'Telegram',
    preview: (sender ? sender + ': ' : '') + text(d.message),
    lastId: m.id || raw.topMessage || 0, time: seconds(m.date || d.date),
    outgoing: !!m.out, read: !!m.out && m.id <= read,
    group: group, pinned: !!(d.pinned || raw.pinned), pinOrder: order,
    unread: d.unreadCount || raw.unreadCount || 0, unreadMark: !!raw.unreadMark,
    muted: !!(raw.notifySettings && raw.notifySettings.muteUntil > Date.now() / 1000)
  };
}

function message(m, chat) {
  var media = m.media || {};
  var photo = media.photo || (media.document && media.document.thumbs && media.document);
  if (media.spoiler || media.ttlSeconds || !photo || !photo.id) photo = null;
  return {
    id: m.id, sender: m.out ? 'You' : name(m.sender) || (chat.group ? '' : chat.title),
    image:photo ? 'p:' + photo.id : '', source:photo ? m : null,
    text: text(m), time: seconds(m.date), outgoing: !!m.out, edited: !!m.editDate,
    read: !!m.out && m.id <= chat.readMax, replyTo: m.replyTo && m.replyTo.replyToMsgId || 0
  };
}

// Ignore typing, presence and other unrelated events. Unscoped deletions
// may affect a user or basic group, so check the active thread too.
function affected(update) {
  if (!update) return null;
  if (update.state === 1 && !update.className) return '*';
  var type = update.className || '';
  if (/^Update(Dialog|Pinned|Folder|Draft|Notify)/.test(type)) return '';
  if (!/^Update(NewMessage|NewChannelMessage|ShortMessage|ShortChatMessage|EditMessage|EditChannelMessage|DeleteMessages|DeleteChannelMessages|ReadHistory|ReadChannel|ChannelTooLong|sTooLong)/.test(type)) return null;
  return peerId(update.message && update.message.peerId) || peerId(update.peer) ||
    peerId(update) || '*';
}

// Let the next navigation run even if Telegram never answers this request.
function rpc(promise) {
  return new Promise(function(resolve, reject) {
    var timeout = setTimeout(function() { reject(new Error('Telegram timeout')); }, 15000);
    promise.then(function(value) { clearTimeout(timeout); resolve(value); },
      function(err) { clearTimeout(timeout); reject(err); });
  });
}

function create(getClient, model, publish, failure) {
  var client, peers = Object.create(null), page = null;
  var view = null, pending = false, listDirty = false, threadDirty = false;
  var running = false, timer = null, disposed = false, unsent = false;

  function onUpdate(update) {
    var id = affected(update);
    if (id === null || disposed) return;
    listDirty = true;
    if (view && view.ChatId && (id === '*' || id === view.ChatId)) threadDirty = true;
    // Bound the wait even during a continuous burst of updates.
    if (!timer) timer = setTimeout(function() { timer = null; run(); }, 400);
  }

  function bind(next) {
    if (next === client) return;
    if (client) client.removeEventHandler(onUpdate);
    client = next;
    if (client) client.addEventHandler(onUpdate);
  }

  function updateList(dialogs, active) {
    var next = Object.create(null);
    dialogs.forEach(function(d, i) {
      var chat = dialog(d, i);
      if (!chat) return;
      next[chat.id] = chat;
      model.putChat(chat);
    });
    Object.keys(peers).forEach(function(id) {
      if (next[id]) return;
      // An open conversation may have moved below the list cutoff.
      if (id === active) next[id] = peers[id];
      else model.removeChat(id);
    });
    peers = next;
    if (page && peers[page.id]) store(page);
  }

  function store(p) {
    if (page && page.id !== p.id && peers[page.id]) model.replaceHistory(page.id, [], false, false);
    page = p;
    model.replaceHistory(p.id, p.rows, p.older, p.newer);
  }

  function load(p, force) {
    var id = p.ChatId, chat = peers[id], bound = p.MessageId || 0;
    if (!chat) throw new Error('Chat unavailable');
    var current = page && page.id === id ? page : null;
    var forward = p.Index === 1;
    var rows = current ? current.rows : [];
    var before = rows.filter(function(m) { return m.id <= bound; });
    var after = rows.length - before.length;
    if (!force && current && bound) {
      if (forward && (after >= 4 || !current.newer)) return;
      if (!forward && (before.length >= WINDOW || !current.older)) return;
    }
    var options = {limit: PAGE};
    if (forward && current) {
      options.minId = bound;
      options.reverse = true;
    } else if (bound) {
      options.offsetId = bound + 1;
    }
    return rpc(client.getMessages(chat.peer, options)).then(function(result) {
      if (disposed || view !== p) return;
      var batch = result.filter(function(m) { return m && m.id > 0; })
        .map(function(m) { return message(m, chat); })
        .sort(function(a, b) { return a.id - b.id; });
      var more = result.length === PAGE && (!!bound || result.total == null || result.total > PAGE);
      if (forward && current) {
        // Keep the overlap for a four-message step, without assuming consecutive IDs.
        store({id:id, rows:before.slice(-WINDOW).concat(batch),
          older:current.older || before.length > WINDOW, newer:more});
      } else {
        store({id:id, rows:batch, older:more, newer:!!bound && chat.lastId > bound});
      }
    });
  }

  function run() {
    if (disposed || running || !view) return;
    var p = view, navigation = unsent;
    var list = listDirty, thread = threadDirty;
    if (!pending && !list && !thread) return;
    pending = listDirty = threadDirty = false;
    running = true;
    Promise.resolve().then(getClient).then(function(next) {
      if (disposed) return;
      bind(next);
      if (list || (p.ChatId && !peers[p.ChatId])) {
        return rpc(next.getDialogs({limit:20, folder:0})).then(function(dialogs) {
          if (!disposed) updateList(dialogs, view.ChatId);
        });
      }
    }).then(function() {
      if (disposed || p !== view || !p.ChatId || !(navigation || thread)) return;
      return load(p, thread || p.Command === 'sync_start');
    }).then(function() {
      if (disposed || p !== view) return;
      if (p.Index === 1) {
        p.MessageId = model.advance(p.ChatId, p.MessageId);
        p.Index = 0;
      }
      publish(navigation ? p : null);
      unsent = false;
    }).catch(function() {
      if (!disposed && p === view) failure(p);
    }).then(function() {
      running = false;
      if (!disposed && (pending || !timer)) run();
    });
  }

  function request(p) {
    // If the watch retries while the same read is pending, let the reply
    // finish and address it to the new view rather than restarting forever.
    if (running && unsent && p.Command === 'sync_start' && p.ChatId === view.ChatId &&
        p.MessageId === view.MessageId && (p.Index || 0) === (view.Index || 0)) {
      view.SyncView = p.SyncView;
      view.Command = 'sync_start';
      return;
    }
    var open = p.ChatId && (!view || view.ChatId !== p.ChatId);
    if (!p.ChatId || p.Command === 'sync_start') listDirty = true;
    if (open || p.Command === 'sync_start') threadDirty = !!p.ChatId;
    view = p;
    pending = unsent = true;
    run();
  }

  function send(id, text, reply) {
    var peer = peers[id] && peers[id].peer;
    if (!peer || disposed) return Promise.reject(new Error('Chat unavailable'));
    // A timeout is ambiguous. Never retry a potentially successful send.
    return rpc(Promise.resolve().then(getClient).then(function(next) {
      if (disposed) throw new Error('Logged out');
      bind(next);
      var options = {message:text, parseMode:false};
      if (reply) options.replyTo = reply;
      return next.sendMessage(peer, options);
    })).then(function() {
      if (disposed) return;
      listDirty = true;
      if (view && view.ChatId === id) threadDirty = true;
      run();
    });
  }

  // Only acknowledge a live tail the watch actually displayed. A page request
  // or an event while reading older history is not a read receipt.
  function read(id, last) {
    var chat = peers[id];
    if (disposed || !chat || !page || page.id !== id || !last || !view || view.ChatId !== id ||
        view.MessageId || page.newer || (!chat.unread && !chat.unreadMark && last <= chat.lastId) ||
        !page.rows.some(function(row) { return row.id === last; })) return;
    return rpc(client.markAsRead(chat.peer, last)).then(function() {
      if (disposed) return;
      listDirty = true;
      run();
    }, function() {}); // Keep the real unread count on error.
  }

  function image(token) {
    if (token[0] === 'a') {
      for (var id in peers) {
        if (peers[id].avatar === token) return rpc(client.downloadProfilePhoto(peers[id].entity, {isBig:false}));
      }
    } else if (page) {
      for (var i = 0; i < page.rows.length; ++i) {
        var row = page.rows[i];
        if (row.image !== token) continue;
        var media = row.source.media;
        var sizes = media.photo ? media.photo.sizes : media.document.thumbs;
        var thumb = (sizes || []).filter(function(s) {
          return s.w && s.h && s.w <= 640 && s.h <= 640 && s.className !== 'VideoSize';
        }).sort(function(a,b) { return a.w*a.h-b.w*b.h; })[0];
        if (thumb) return rpc(client.downloadMedia(row.source, {thumb:thumb.type || thumb}));
      }
    }
    return Promise.reject(new Error('Thumbnail unavailable'));
  }

  return {request: request, send:send, read:read, image:image, close: function() {
    disposed = true;
    if (timer) clearTimeout(timer);
    bind(null);
  }};
}

module.exports = {create:create, affected:affected};
