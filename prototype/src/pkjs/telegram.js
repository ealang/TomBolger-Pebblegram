// GramJS adapter. Keep input peers (including access hashes) on the
// phone. Watch IDs are stable, type-qualified strings, never JS numbers.
var PAGE = 12;
var WINDOW = 9;

// GramJS longs coerce to lossy Numbers with '+'. Convert directly to text
// so adjacent 64-bit IDs never share a lookup or cache key.
function peerId(p) {
  if (!p) return '';
  if (p.channelId != null) return 'c:' + String(p.channelId);
  if (p.chatId != null) return 'g:' + String(p.chatId);
  if (p.userId != null) return 'u:' + String(p.userId);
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
    id: id, peer: d.inputEntity, readMax: read, inboxMax:Number(raw.readInboxMaxId) || 0,
    avatar: entity.photo && entity.photo.photoId ? 'a:' + String(entity.photo.photoId) : '',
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

function renditions(media) {
  var sizes = media.photo ? media.photo.sizes : media.document && media.document.thumbs;
  return (sizes || []).filter(function(s) {
    return s.w > 0 && s.h > 0 && s.w <= 1280 && s.h <= 1280 && s.className !== 'VideoSize';
  }).sort(function(a,b) { return a.w*a.h-b.w*b.h; });
}

function message(m, chat) {
  var media = m.media || {}, reply = m.replyTo || {};
  var photo = media.photo || (media.document && media.document.thumbs && media.document);
  if (media.spoiler || media.ttlSeconds || !photo || !photo.id) photo = null;
  var sizes = photo && renditions(media);
  var largest = sizes && sizes[sizes.length - 1];
  return {
    id: m.id, sender: m.out ? 'You' : name(m.sender) || (chat.group ? '' : chat.title),
    width:largest && largest.w, height:largest && largest.h,
    image:photo ? 'p:' + String(photo.id) : '', source:photo ? m : null,
    text: text(m), time: seconds(m.date), outgoing: !!m.out, edited: !!m.editDate,
    read: !!m.out && m.id <= chat.readMax, replyTo: reply.replyToMsgId || 0,
    replyPeer: reply.replyToPeerId ? peerId(reply.replyToPeerId) : chat.id,
    replyText: reply.quoteText || ''
  };
}

// Ignore typing, presence and other unrelated events. Unscoped deletions
// may affect a user or basic group, so check the active thread too.
function affected(update) {
  if (!update) return null;
  if (update.state === 1 && !update.className) return '*';
  var type = update.className || '';
  if (/^Update(Dialog|Pinned|Folder|Notify|UserName|UserPhoto|ChatTitle)/.test(type) || type === 'UpdateChannel') return '';
  if (type === 'UpdatesTooLong' || type === 'UpdatePtsChanged') return '*';
  if (!/^Update(NewMessage|NewChannelMessage|ShortMessage|ShortChatMessage|EditMessage|EditChannelMessage|DeleteMessages|DeleteChannelMessages|ReadHistory|ReadChannel|ChannelTooLong|ChannelAvailableMessages)/.test(type)) return null;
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
  var client, peers = Object.create(null), tails = Object.create(null);
  // Each opened dialog has one bounded live tail. Only the displayed thread
  // needs a separate history page. The watch model is a projection, not a
  // second source of truth.
  var page = null, view = null, events = [], pts = Object.create(null);
  var pending = false, listDirty = true, running = false, timer, disposed = false;
  var pageDirty = false, readingView = null;

  function invalidate(id) {
    listDirty = true;
    if (id === '*') {
      tails = Object.create(null);
      pts = Object.create(null);
      if (page) pageDirty = true;
    } else if (id) invalidateTail(id);
  }

  function onUpdate(update) {
    if (disposed || !update) return;
    if (!update.className && (update.state === -1 || update.state === 0)) {
      // Don't start a network request while disconnected. The next
      // navigation or reconnect must revalidate even if the client is reused.
      invalidate('*');
      return;
    }
    var id = affected(update);
    // Account and individual channels have independent update counters.
    // Message IDs are NOT counters: skipped message IDs are normal.
    var scope = id && id.slice(0,2) === 'c:' ? id :
      update.channelId != null ? 'c:' + update.channelId : 'account';
    if (update.pts > 0 && update.ptsCount > 0 && (scope === 'account' || peers[scope])) {
      var prev = pts[scope];
      if (prev && update.pts <= prev) return;
      if (prev && update.pts > prev + update.ptsCount) {
        events.push({id:scope === 'account' ? '*' : scope});
      }
      pts[scope] = update.pts;
    }
    if (id !== null) events.push({id:id, update:update});
    if (!events.length) return;
    // Never retain an unbounded backlog behind a slow snapshot.
    if (events.length > 128) events = [{id:'*'}];
    if (!timer) timer = setTimeout(function() { timer = null; run(); }, 80);
  }

  function bind(next) {
    if (next === client) return;
    if (client) {
      client.removeEventHandler(onUpdate);
      invalidate('*');
    }
    client = next;
    if (client) client.addEventHandler(onUpdate);
  }

  function store(p) {
    if (page && page.id !== p.id && peers[page.id]) model.replaceHistory(page.id, [], false, false);
    page = p;
    model.replaceHistory(p.id, p.rows, p.older, p.newer);
  }

  function forPages(id, fn) {
    if (tails[id]) fn(tails[id]);
    if (page && page.id === id && page !== tails[id]) fn(page);
  }

  function receipts(chat, maxId) {
    chat.readMax = Math.max(chat.readMax, maxId);
    chat.read = chat.outgoing && chat.lastId <= chat.readMax;
    forPages(chat.id, function(p) {
      p.rows.forEach(function(row) {
        if (row.outgoing) row.read = row.id <= chat.readMax;
      });
    });
  }

  function updateList(dialogs, active) {
    var next = Object.create(null);
    dialogs.forEach(function(d, i) {
      var chat = dialog(d, i);
      if (!chat) return;
      var old = peers[chat.id];
      // A list refresh can reveal missed changes, even for an inactive chat.
      if (old && (old.lastId !== chat.lastId || old.preview !== chat.preview)) invalidateTail(chat.id);
      next[chat.id] = chat;
      receipts(chat, chat.readMax);
      model.putChat(chat);
    });
    Object.keys(peers).forEach(function(id) {
      if (next[id]) return;
      if (id === active) next[id] = peers[id];
      else {
        delete tails[id];
        delete pts[id];
        model.removeChat(id);
        if (page && page.id === id) page = null;
      }
    });
    peers = next;
    if (page) store(page);
  }

  function invalidateTail(id) {
    delete tails[id];
    if (page && page.id === id) pageDirty = true;
  }

  function incoming(chat, update, edit) {
    var short = /^UpdateShort/.test(update.className);
    var m = short ? update : update.message;
    if (!m || !(m.id > 0) || !m.date || (m.message == null && !m.media && !m.action) ||
        m.action || m.className === 'MessageEmpty') return false;
    var row = message(m, chat);
    // Raw updates don't always have the sender getter initialized.
    if (!row.sender && update._entities && m.fromId) {
      var user = short ? m.fromId : m.fromId.userId;
      if (user) row.sender = name(update._entities.get(String(user)));
    }
    var fresh = row.id > chat.lastId;
    if (edit && fresh) return false; // an edit arrived without its original
    if (fresh && !row.outgoing && row.id > chat.inboxMax) chat.unread++;
    var tail = tails[chat.id];
    if (tail && !fresh && !edit && row.id < chat.lastId &&
        (!tail.older || (tail.rows.length && row.id >= tail.rows[0].id)) &&
        !tail.rows.some(function(r) { return r.id === row.id; })) {
      // A late send result can arrive after the reply. Don't drop an
      // unseen row or guess its unread status inside a supposedly complete tail.
      return false;
    }
    if (fresh || (edit && row.id === chat.lastId)) {
      chat.preview = (chat.group && !row.outgoing && row.sender ? row.sender + ': ' : '') + row.text;
      chat.lastId = row.id;
      chat.time = row.time;
      chat.outgoing = row.outgoing;
      chat.read = row.read;
    }
    // Pin the current slice before trimming the tail, even during a burst.
    if (fresh && tail && page === tail && view.ChatId === chat.id && view.MessageId)
      page = Object.assign({}, tail, {rows:tail.rows.slice()});
    forPages(chat.id, function(p) {
      var i = p.rows.findIndex(function(r) { return r.id === row.id; });
      if (i >= 0) {
        if (edit) {
          if (!row.sender) row.sender = p.rows[i].sender;
          p.rows[i] = row;
        }
      } else if (fresh && p === tail) {
        p.rows.push(row);
        if (p.rows.length > PAGE) {
          p.rows.shift();
          p.older = true;
        }
      } else if (fresh) p.newer = true;
    });
    return true;
  }

  function apply(event) {
    var id = event.id, u = event.update, chat = peers[id];
    if (!u || !chat) return invalidate(id);
    var type = u.className;
    if (/^Update(New(Channel)?Message|Short(Chat)?Message|Edit(Channel)?Message)$/.test(type)) {
      if (!incoming(chat, u, /^UpdateEdit/.test(type))) return invalidate(id);
    } else if (/^UpdateRead(History|Channel)Outbox$/.test(type) && u.maxId > 0) {
      receipts(chat, u.maxId);
    } else if (/^UpdateRead(History|Channel)Inbox$/.test(type) && u.maxId > 0) {
      if (u.maxId < chat.inboxMax) return;
      chat.inboxMax = u.maxId;
      if (u.maxId >= chat.lastId) chat.unread = 0;
      else if (Number.isInteger(u.stillUnreadCount)) chat.unread = u.stillUnreadCount;
      else if (tails[id] && tails[id].rows.some(function(r) { return r.id === u.maxId; })) {
        chat.unread = tails[id].rows.filter(function(r) { return !r.outgoing && r.id > u.maxId; }).length;
      }
      else return invalidate(''); // ambiguous partial read: need the badge only
      chat.unreadMark = false;
    } else return invalidate(id);
    model.putChat(chat);
  }

  function drain() {
    if (!events.length) return;
    var batch = events;
    events = [];
    batch.forEach(apply);
    if (page && !pageDirty) store(page);
  }

  function load(p) {
    var id = p.ChatId, chat = peers[id], bound = p.MessageId || 0;
    if (!chat) throw new Error('Chat unavailable');
    if (!bound && tails[id]) {
      store(tails[id]);
      pageDirty = false;
      return;
    }
    var current = page && page.id === id ? page : null;
    var forward = p.Index === 1;
    var rows = current ? current.rows : [];
    var before = rows.filter(function(m) { return m.id <= bound; });
    var after = rows.length - before.length;
    if (!pageDirty && current && bound) {
      if (forward && (after >= 4 || !current.newer)) return;
      if (!forward && (before.length >= WINDOW || !current.older)) return;
    }
    // A few messages arrived while pinned. A forward step can return
    // to the live tail directly if it still covers the complete window.
    var tail = tails[id];
    if (forward && tail && tail !== current) {
      var index = tail.rows.findIndex(function(r) { return r.id === bound; });
      var end = Math.min(tail.rows.length, index + 5);
      if (index >= 0 && (end >= WINDOW || !tail.older)) {
        store(tail);
        pageDirty = false;
        return;
      }
    }
    var options = {limit:PAGE};
    if (forward && current) {
      options.minId = bound;
      options.reverse = true;
    } else if (bound) options.offsetId = bound + 1;
    return rpc(client.getMessages(chat.peer, options)).then(function(result) {
      if (disposed || view !== p) return;
      var batch = result.filter(function(m) { return m && m.id > 0; })
        .map(function(m) { return message(m, chat); })
        .sort(function(a, b) { return a.id - b.id; });
      var more = result.length === PAGE && (!!bound || result.total == null || result.total > PAGE);
      if (forward && current) {
        store({id:id, rows:before.slice(-WINDOW).concat(batch),
          older:current.older || before.length > WINDOW, newer:more});
      } else {
        var slice = {id:id, rows:batch, older:more, newer:!!bound && chat.lastId > bound};
        if (!bound) tails[id] = slice;
        store(slice);
      }
      pageDirty = false;
    });
  }

  function run() {
    if (disposed || running || !view) return;
    if (timer) clearTimeout(timer);
    timer = null;
    var p = view, navigation = pending;
    drain();
    if (!navigation && !listDirty && !pageDirty) {
      publish(null);
      return;
    }
    pending = false;
    running = true;
    readingView = navigation ? p : null;
    Promise.resolve().then(getClient).then(function(next) {
      if (disposed) return;
      bind(next);
      if (listDirty || (p.ChatId && !peers[p.ChatId])) {
        return rpc(next.getDialogs({limit:20, folder:0})).then(function(dialogs) {
          if (disposed) return;
          listDirty = false;
          updateList(dialogs, view.ChatId);
        });
      }
    }).then(function() {
      if (disposed || p !== view) return;
      if (!p.ChatId) {
        if (page && peers[page.id]) model.replaceHistory(page.id, [], false, false);
        page = null;
        pageDirty = false;
      } else if (navigation || pageDirty) return load(p);
    }).then(function() {
      if (disposed || p !== view) return;
      if (p.Index === 1) {
        p.MessageId = model.advance(p.ChatId, p.MessageId);
        p.Index = 0;
      }
      // Replay events *after* the snapshot, so a slow RPC cannot undo a
      // simultaneous edit or arrival. Duplicates match by message ID.
      drain();
      publish(navigation ? p : null);
      if (listDirty || pageDirty) pending = true;
    }).catch(function() {
      if (!disposed && p === view) failure(p);
    }).then(function() {
      running = false;
      readingView = null;
      if (!disposed && (pending || events.length)) run();
    });
  }

  function request(p) {
    if (readingView === view && view && p.Command === 'sync_start' && p.ChatId === view.ChatId &&
        p.MessageId === view.MessageId && (p.Index || 0) === (view.Index || 0)) {
      view.SyncView = p.SyncView;
      view.Command = 'sync_start';
      return;
    }
    if (p.Command === 'sync_start') invalidate('*');
    view = p;
    pending = true;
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
    })).then(function(sent) {
      if (disposed) return;
      // GramJS may return the outgoing message without pushing an echo.
      events.push({id:id, update:sent && sent.out ? {className:'UpdateNewMessage', message:sent} : null});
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
      events.push({id:id, update:{className:'UpdateReadHistoryInbox', maxId:last}});
      run();
    }, function() {}); // Keep the real unread count on error.
  }

  function image(token, target) {
    if (token[0] === 'a') {
      for (var id in peers) {
        if (peers[id].avatar === token) return rpc(client.downloadProfilePhoto(peers[id].entity, {isBig:false}));
      }
    } else if (page) {
      for (var i = 0; i < page.rows.length; ++i) {
        var row = page.rows[i];
        if (row.image !== token) continue;
        var sizes = renditions(row.source.media);
        // Use the smallest adequate still. Never download a video or full document.
        var thumb = target ? sizes.find(function(s) {
          return s.w >= target.width || s.h >= target.height;
        }) || sizes[sizes.length - 1] : sizes.find(function(s) {
          return s.w <= 640 && s.h <= 640;
        });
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
