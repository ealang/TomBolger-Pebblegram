var auth = require('../../../src/pkjs/pgjs/auth');
var qr = require('../../../src/pkjs/pgjs/qr');
var login = require('lab_login');
var keys = require('message_keys');
var telegram = require('./telegram');
var model = require('./sync/model').create();

var voice = require('../../../src/pkjs/voice_draft');
var settings = require('../../../src/pkjs/config');
var radio = require('./radio').create(function(p, ok, fail) { Pebble.sendAppMessage(p, ok, fail); });
voice.init(radio);

function saved() {
  try { return JSON.parse(localStorage.getItem('clay-settings')) || {}; }
  catch (_) { return {}; }
}

// Preserve the old shared size for full messages. Bubbles start at Medium.
function watchSettings(prefs) {
  function size(value, fallback) {
    return /^[0-3]$/.test(String(value)) ? Number(value) : fallback;
  }
  // Older settings pages stored TextBold as '0' or '1'.
  function flag(value, fallback) {
    return value == null ? fallback : Number(Number(value) === 1);
  }
  return {BubbleSize:size(prefs.BubbleSize, 1), TextSize:size(prefs.TextSize, 2),
    BubbleBold:flag(prefs.BubbleBold, 0), TextBold:flag(prefs.TextBold, 1),
    LimitVoice:flag(prefs.LimitVoice, 1),
    QuickReplies:typeof prefs.QuickReplies === 'string' ? prefs.QuickReplies : ''};
}

function status(text) { radio({Type:'status', Text:text}); }

function sendMessage(chat, text, reply, quick) {
  if (!text || !text.trim()) return status('Not sent');
  var account = feed;
  var parts = quick ? [text.trim()] : settings.messageParts(text.trim(), saved());
  // Wait for each Telegram result. Never retry an ambiguous send or send
  // the rest of a draft after a logout or a failed part.
  function next(i) {
    if (account !== feed) return;
    account.send(chat, parts[i], reply).then(function() {
      if (account !== feed) return;
      if (i + 1 < parts.length) next(i + 1);
      else status('Sent');
    }, function() {
      if (account === feed) status(parts.length === 1 ? 'Send unconfirmed' :
        'Check part ' + (i + 1) + '/' + parts.length);
    });
  }
  next(0);
}

var photos;
var feed, view, retry, prompt, signingIn;
var sync = require('./sync/sync').create(model, function(packet, ack, nack) {
  // Piggyback on list initialization/recovery rather than adding a startup RTT.
  if (packet.Type === 'reset' && !packet.SyncView) Object.assign(packet, watchSettings(saved()));
  radio(packet, ack, nack);
}, function() {
  clearTimeout(retry);
  retry = setTimeout(function() {
    if (feed) navigate(Object.assign({}, view, {Command:'sync_start'}));
    else if (prompt) sync.show(prompt);
  }, 3000);
});

function loginNotice(text, matrix) {
  prompt = {Type:'login', Text:text};
  if (matrix) {
    prompt.Count = matrix.modules;
    prompt.ImageData = matrix.bytes;
  }
  sync.show(prompt);
}

function stageNotice() {
  var stage = auth.authState().authStage;
  if (stage === 'password') return 'Enter your two-step password in Pebblegram settings.';
  if (stage === 'code') return 'Enter your Telegram code in Pebblegram settings.';
  return 'Open Pebblegram settings on your phone to sign in.';
}

function navigate(p) {
  clearTimeout(retry);
  view = p;
  feed.request(p);
}

function start() {
  if (feed) return;
  prompt = null;
  feed = telegram.create(auth.getClient, model, function(p) {
    if (p) sync.request(p);
    else sync.refresh();
  }, function(p) {
    sync.show({Type:'failed', SyncView:p.SyncView, ChatId:p.ChatId});
  });
  photos = require('./photos').create(feed, radio);
  navigate({Command:'sync_start', SyncView:1, ChatId:'', MessageId:0});
}

function signIn() {
  if (signingIn) return;
  signingIn = true;
  loginNotice('Connecting...');
  Promise.resolve().then(auth.getClient).then(function() {
    signingIn = false;
    start();
  }, function(err) {
    signingIn = false;
    var state = auth.authState();
    var message = String(err && err.message || '');
    if (state.hasSession) loginNotice('Could not connect. Select to retry.');
    else if (err && err.countdown) loginNotice('Please wait before retrying login, or use QR in Pebblegram settings.');
    else if (/invalid|rejected|wrong|bad login/i.test(message)) loginNotice('Sign-in rejected. Check Pebblegram settings.');
    else loginNotice(stageNotice());
  });
}

auth.setQrHandler(function(url) {
  if (url) loginNotice('Scan in Telegram', qr.matrix(url));
  else if (signingIn) loginNotice('Connecting...');
});

Pebble.addEventListener('ready', function() {
  if (auth.authState().hasSession) signIn();
  else loginNotice(stageNotice());
});

Pebble.addEventListener('showConfiguration', function() {
  var s = auth.authState();
  // Use the local settings HTML and inject only the fields it needs to display.
  var fields = {apiId:s.apiId, hasApiHash:s.hasApiHash ? '1' : '0',
    phone:s.phone, hasSession:s.hasSession ? '1' : '0', authStage:s.authStage};
  if (s.hasSession) {
    var prefs = saved();
    var signature = prefs.Signature;
    Object.assign(fields, watchSettings(prefs));
    fields.signature = typeof signature === 'string' ? signature : '[voice dictated]';
    fields.hasKey = voice.enabled();
    fields.photos = prefs.ShowPhotos !== false;
    fields.model = localStorage.getItem('pebblegram.voice.openaiModel') || '';
  }
  var html = login.replace('var query = params();', function() {
    return 'var query = ' + JSON.stringify(fields).replace(/</g, '\\u003c') + ';';
  });
  Pebble.openURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
});

Pebble.addEventListener('webviewclosed', function(e) {
  if (!e || !e.response) return;
  var data;
  try {
    data = JSON.parse(e.response.charAt(0) === '{' ? e.response : decodeURIComponent(e.response));
  } catch (_) { return; }
  if (!data || data.mode !== 'pgjs') return;
  if (data.resetSession) {
    if (photos) photos.close();
    if (feed) feed.close();
    feed = null;
    clearTimeout(retry);
    auth.reset();
    model.clear();
    loginNotice(stageNotice());
    return;
  }
  if (auth.authState().hasSession) {
    if (typeof data.Signature === 'string') {
      var prefs = saved();
      var options = watchSettings(Object.assign({}, prefs, data));
      Object.assign(prefs, options);
      prefs.Signature = data.Signature;
      prefs.ShowPhotos = data.ShowPhotos !== false;
      localStorage.setItem('clay-settings', JSON.stringify(prefs));
      voice.applySettings(data);
      radio(Object.assign({Type:'settings'}, options));
    }
    return;
  }
  if (signingIn) return;
  if (data.loginMethod === 'qr') auth.reset();
  else if (auth.authState().authStage === 'code' && !data.code) auth.clearCodeRequest();
  auth.saveSettings(data);
  signIn();
});

function field(p, name) {
  return p[name] === undefined ? p[keys[name]] : p[name];
}

Pebble.addEventListener('appmessage', function(e) {
  var p = e.payload, cmd = field(p, 'Command');
  if (!cmd) return; // The shared recorder owns LIVE_VOICE_END.
  if (!feed) {
    if (!signingIn && auth.authState().hasSession) signIn();
    else if (prompt) sync.show(prompt);
    return;
  }
  var request = {Command:cmd, ChatId:field(p,'ChatId') || '', MessageId:field(p,'MessageId') || 0,
    Index:field(p,'Index') || 0, SyncView:field(p,'SyncView') || 0};
  var reply = field(p,'ReplyTo') || 0;
  if (cmd === 'voice_send') voice.deliver(request.ChatId, reply, sendMessage, status);
  else if (cmd === 'quick_reply') sendMessage(request.ChatId, field(p,'Text'), 0, true);
  else if (cmd === 'send_message') sendMessage(request.ChatId, field(p,'Text'), reply);
  else if (cmd === 'read') feed.read(request.ChatId, request.MessageId);
  else if (cmd === 'image') photos.thumbnail(field(p,'ImageToken'), !!field(p,'SyncFlags'), saved().ShowPhotos !== false);
  else if (cmd === 'image_cancel') photos.cancel(field(p,'ImageTransferId'));
  else if (cmd === 'image_open') photos.open({
    id:field(p,'ImageTransferId'), token:field(p,'ImageToken'), mono:!!field(p,'SyncFlags'),
    width:field(p,'ImageWidth'), height:field(p,'ImageHeight'), budget:field(p,'ImageSize')
  });
  else if (cmd === 'get_text') sync.request(request);
  else if (cmd === 'sync_start' || cmd === 'sync_view') navigate(request);
});
