// One mirror per watch window, containing only acknowledged rows. Never queue
// whole snapshots: after each ACK, diff against the newest desired state.
function mirror() {
  return {rows: [], reset: true, edges: -1};
}

function next(sent, wanted, chat, view) {
  var id = chat ? 'MessageId' : 'ChatId';
  var rows = sent.rows;
  var packet = {SyncView: view, ChatId: chat};
  var i;

  function change(type, fields, apply) {
    packet.Type = type;
    return {
      packet: Object.assign(packet, fields),
      ack: function() {
        sent.edges = -1;
        apply();
      }
    };
  }

  if (sent.reset) {
    return change('reset', {}, function() { sent.reset = false; });
  }

  // Remove first so the receiver never needs a spare slot.
  function indexOf(array, key) {
    for (var j = 0; j < array.length; j++) if (array[j][id] === key) return j;
    return -1;
  }
  for (i = 0; i < rows.length; i++) {
    if (indexOf(wanted.rows, rows[i][id]) < 0) {
      packet[id] = rows[i][id];
      return change('remove', {}, function() { rows.splice(i, 1); });
    }
  }
  for (i = 0; i < wanted.rows.length; i++) {
    var row = wanted.rows[i];
    if (JSON.stringify(row) !== JSON.stringify(rows[i])) {
      packet.Index = i;
      return change('put', row, function() {
        var old = indexOf(rows, row[id]);
        if (old >= 0) rows.splice(old, 1);
        rows.splice(i, 0, row);
      });
    }
  }
  var edges = (wanted.older ? 1 : 0) | (wanted.newer ? 2 : 0);
  if (sent.edges !== edges) {
    return change('done', {Count: rows.length, SyncFlags: edges}, function() {
      sent.edges = edges;
    });
  }
  return null;
}

// send(packet, ack, nack) accepts named AppMessage keys. On failure suspend
// until the transport reconnects; the receiver may have applied a lost ACK.
function create(model, send, onFailure) {
  var list = mirror(), thread = mirror();
  var chat = '', view = 0, through = 0;
  var busy = false, connected = false;

  var targetList, targetThread, body, notice;
  function refresh() {
    targetList = targetThread = null;
    pump();
  }

  function pump() {
    if (busy || (!connected && !notice)) return;
    if (connected && chat && !targetThread) targetThread = model.window(chat, through);
    // One requested range, serialized with row traffic on the same outbox.
    var edit = notice || body;
    if (notice) notice = null;
    else body = null;
    if (!edit && chat) edit = next(thread, targetThread, chat, view);
    if (!edit) {
      if (!targetList) targetList = model.list();
      edit = next(list, targetList, '', 0);
    }
    if (!edit) return;
    busy = true;
    send(edit.packet, function() {
      edit.ack();
      busy = false;
      pump();
    }, function(error) {
      busy = connected = false;
      if (onFailure) onFailure(error);
    });
  }

  function request(p) {
    if (p.Command === 'get_text') {
      // An edit may have moved the requested byte off a UTF-8 boundary.
      // Report an invalid body rather than leaving the watch waiting.
      var part;
      try { part = model.text(p.ChatId, p.MessageId, p.Index); }
      catch (_) { part = null; }
      body = {packet: {Type: 'body', ChatId: p.ChatId, MessageId: p.MessageId,
        Index: p.Index, SyncBytes: part ? part.bytes : 0, Text: part ? part.text : ''},
        ack: function() {}};
      pump();
      return true;
    }
    if (p.Command !== 'sync_start' && p.Command !== 'sync_view') return false;
    if (!connected || p.Command === 'sync_start') {
      list = mirror();
      thread = mirror();
    }
    // An in-flight packet from the previous view may be discarded by C
    // even if the transport ACKs it. Never reuse that mirror.
    if (chat !== p.ChatId || (busy && view !== p.SyncView)) thread = mirror();
    thread.edges = -1;
    chat = p.ChatId;
    through = p.MessageId;
    view = p.SyncView;
    connected = true;
    refresh();
    return true;
  }

  // Login/QR and connection notices share the same single watch outbox.
  function show(packet) {
    if (packet.Type === 'login') {
      connected = false;
      body = null;
    }
    notice = {packet:packet, ack:function() {}};
    pump();
  }

  return {request: request, refresh: refresh, show:show};
}

module.exports = {create: create};
