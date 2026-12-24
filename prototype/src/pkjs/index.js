var keys = require('message_keys');
var model = require('./sync/model').create();
var simulator = require('./simulator');
var feed, retry;

function now() { return Math.floor(Date.now() / 1000); }

var sync = require('./sync/sync').create(model, function(packet, ack, nack) {
  Pebble.sendAppMessage(packet, ack, nack);
}, function() {
  // Delivery is uncertain: rebuild both windows after the link returns.
  retry = setTimeout(start, 3000);
});

function start() {
  sync.request({Command:'sync_start', ChatId:'', MessageId:0, SyncView:1});
}

function field(p, name) {
  return p[name] === undefined ? p[keys[name]] : p[name];
}

Pebble.addEventListener('ready', function() {
  feed = simulator.create(function(row) {
    model.putChat(row);
    sync.refresh();
  }, now());
  start();
  setInterval(function() {
    feed.tick(now());
  }, 10000);
});

Pebble.addEventListener('appmessage', function(e) {
  if (!feed) return;
  var p = e.payload, command = field(p, 'Command'), chat = field(p, 'ChatId');
  if (command === 'simulate') {
    feed.incoming(chat, field(p, 'Count') === 12 ? 12 : 1, now());
  } else if (command === 'sync_start') {
    clearTimeout(retry);
    start();
  }
});
