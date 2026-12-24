var keys = require('message_keys');
var model = require('./sync/model').create();
var simulator = require('./simulator');
var feed, retry;
var view = {ChatId:'', MessageId:0, SyncView:1};

function now() { return Math.floor(Date.now() / 1000); }

var sync = require('./sync/sync').create(model, function(packet, ack, nack) {
  Pebble.sendAppMessage(packet, ack, nack);
}, function() {
  retry = setTimeout(start, 3000);
});

function start() {
  view.Command = 'sync_start';
  sync.request(view);
}

function field(p, name) {
  return p[name] === undefined ? p[keys[name]] : p[name];
}

Pebble.addEventListener('ready', function() {
  feed = simulator.create(function(row) {
    model.putChat(row);
    if (view.ChatId === row.id && !view.MessageId) feed.read(row.id);
    sync.refresh();
  }, now(), model);
  start();
  setInterval(function() {
    if (view.ChatId) feed.incoming(view.ChatId, 1, now());
    else feed.tick(now());
  }, 10000);
});

Pebble.addEventListener('appmessage', function(e) {
  if (!feed) return;
  var p = e.payload, command = field(p, 'Command'), chat = field(p, 'ChatId');
  var id = field(p, 'MessageId'), index = field(p, 'Index');
  if (command === 'simulate') {
    feed.incoming(chat, field(p, 'Count') === 12 ? 12 : 1, now());
  } else if (command === 'get_text') {
    sync.request({Command:command, ChatId:chat, MessageId:id, Index:index});
  } else if (command === 'sync_start' || command === 'sync_view') {
    clearTimeout(retry);
    if (index === 1) id = model.advance(chat, id);
    if (chat && !id) feed.read(chat);
    view = {Command:command, ChatId:chat, MessageId:id, SyncView:field(p, 'SyncView')};
    sync.request(view);
  }
});
