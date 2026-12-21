// Pebblegram voice: stream the watch mic to OpenAI; draft text is never sent
// to Telegram until the user confirms the final transcript on the watch.
var KEY_KEY = 'pebblegram.voice.openaiKey';
var MODEL_KEY = 'pebblegram.voice.openaiModel';
var DEFAULT_MODEL = 'gpt-live-transcribe';
var SECRET_URL = 'https://api.openai.com/v1/realtime/client_secrets';
var SOCKET_URL = 'wss://api.openai.com/v1/realtime?intent=transcription';
var OPENAI_RATE = 24000;
var BACKLOG_BYTES = 30 * OPENAI_RATE * 2;
var TEXT_BYTES = 360;
var current = null;
var keys, sendToWatch;
var log = function() {};

function enabled() { return !!localStorage.getItem(KEY_KEY); }
function model() {
  var saved = localStorage.getItem(MODEL_KEY);
  // Existing installs may still have the old file-transcription default.
  return !saved || saved === 'gpt-4o-transcribe' ? DEFAULT_MODEL : saved;
}
function newRun(id) {
  return {
    id: id, socket: null, active: false, finishing: false, live: false,
    committed: false, sentAudio: false, failed: false, final: null,
    sampleRate: 16000, position: 0, last: 0,
    backlog: [], backlogSize: 0, liveText: '', liveTimer: null, tailTimer: null, finalTimer: null
  };
}
function message(s, type, fields) {
  if (s !== current || s.id === null) return;
  var payload = {};
  payload[keys.Type] = type;
  payload[keys.VoiceSession] = s.id;
  Object.keys(fields || {}).forEach(function(name) { payload[keys[name]] = fields[name]; });
  sendToWatch(payload);
}
function close(s) {
  clearTimeout(s.liveTimer);
  clearTimeout(s.tailTimer);
  clearTimeout(s.finalTimer);
  var socket = s.socket;
  s.socket = null;
  if (socket) {
    try { socket.close(); } catch (e) { /* already closed */ }
  }
}
function fail(s, why) {
  if (s !== current || s.failed) return;
  s.failed = true;
  s.error = why;
  close(s);
  message(s, 'voice_error', {Error: why});
}

function fit(text, limit) {
  var bytes = 0, end = 0;
  while (end < text.length) {
    var code = text.charCodeAt(end);
    var pair = code >= 0xD800 && code <= 0xDBFF && end + 1 < text.length;
    var size = pair ? 4 : code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
    if (bytes + size > limit) break;
    bytes += size;
    end += pair ? 2 : 1;
  }
  return text.slice(0, end);
}

function flushLive(s) {
  clearTimeout(s.liveTimer);
  s.liveTimer = null;
  if (s.id === null || s !== current || s.finishing || s.failed) return;
  while (s.liveText) {
    var piece = fit(s.liveText, TEXT_BYTES);
    message(s, 'voice_delta', {Text: piece});
    s.liveText = s.liveText.slice(piece.length);
  }
}
function finalize(s, text) {
  var capped = (text || '').trim().slice(0, 4096).replace(/[\uD800-\uDBFF]$/, '');
  if (!capped) return fail(s, 'Nothing was heard');
  s.final = capped;
  close(s);
  // The watch sees the final version, not a possibly different interim
  // transcript. Sequence numbers make a missing chunk fail closed.
  var rest = capped, index = 0;
  while (rest) {
    var piece = fit(rest, TEXT_BYTES);
    message(s, 'voice_final_chunk', {Index: index++, Text: piece});
    rest = rest.slice(piece.length);
  }
  message(s, 'voice_final_done', {Count: index});
}
function takeFinal(id) {
  if (!current || current.id !== id || !current.final) return null;
  var text = current.final;
  current.final = null;
  return text;
}

function connect(s) {
  var key = localStorage.getItem(KEY_KEY);
  if (!key) return fail(s, 'Add an OpenAI API key in the Pebble app settings');
  var xhr = new XMLHttpRequest();
  xhr.open('POST', SECRET_URL);
  xhr.setRequestHeader('Authorization', 'Bearer ' + key);
  xhr.setRequestHeader('Content-Type', 'application/json');
  xhr.timeout = 15000;
  xhr.onload = function() {
    if (s !== current || s.failed) return;
    var data;
    try { data = JSON.parse(xhr.responseText); } catch (e) { /* invalid response */ }
    if (xhr.status >= 200 && xhr.status < 300 && data && data.value) return openSocket(s, data.value);
    fail(s, xhr.status === 401 ? 'OpenAI did not accept the API key' : 'OpenAI session request failed (HTTP ' + xhr.status + ')');
  };
  xhr.onerror = function() {
    fail(s, xhr._notAllowed ? 'Allow network access in the Pebble app' : 'Could not reach OpenAI');
  };
  xhr.ontimeout = function() { fail(s, 'OpenAI session request timed out'); };
  xhr.send(JSON.stringify({
    session: {type: 'transcription', audio: {input: {transcription: {model: model()}}}}
  }));
}
function openSocket(s, secret) {
  var ws;
  try { ws = new WebSocket(SOCKET_URL, ['realtime', 'openai-insecure-api-key.' + secret]); }
  catch (e) { return fail(s, 'Could not open the OpenAI connection'); }
  s.socket = ws;
  ws.onopen = function() {
    if (s.socket !== ws) return;
    ws.send(JSON.stringify({
      type: 'session.update',
      session: {type: 'transcription', audio: {input: {
        format: {type: 'audio/pcm', rate: OPENAI_RATE},
        transcription: {model: model()},
        turn_detection: null
      }}}
    }));
  };
  ws.onmessage = function(e) {
    if (s.socket !== ws) return;
    var event;
    try { event = JSON.parse(e.data); } catch (err) { return; }
    var type = event.type;
    if (type === 'session.updated' || type === 'transcription_session.updated') {
      s.live = true;
      s.backlog.forEach(function(bytes) { sendAudio(s, bytes); });
      s.backlog = [];
      s.backlogSize = 0;
      if (s.finishing && !s.active) commit(s);
    } else if (type === 'conversation.item.input_audio_transcription.delta' && !s.finishing && event.delta) {
      s.liveText += event.delta;
      if (!s.liveTimer) s.liveTimer = setTimeout(function() { flushLive(s); }, 100);
    } else if (type === 'conversation.item.input_audio_transcription.completed' && s.committed) {
      finalize(s, event.transcript);
    } else if (type === 'error' || type === 'conversation.item.input_audio_transcription.failed') {
      log('voice: OpenAI error ' + ((event.error && event.error.code) || 'unknown'));
      fail(s, 'OpenAI could not transcribe this recording');
    }
  };
  ws.onclose = function() {
    if (s.socket === ws) fail(s, 'The OpenAI connection closed');
  };
}

function toBytes(data) {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (data && data.buffer instanceof ArrayBuffer) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data === 'string') {   // base64, as the Pebble app delivers it
    var raw = atob(data), out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  return new Uint8Array(0);
}

function base64(bytes) {
  var raw = '';
  for (var i = 0; i < bytes.length; i += 4096) {
    raw += String.fromCharCode.apply(null, bytes.subarray(i, i + 4096));
  }
  return btoa(raw);
}

// pcm16le at the watch's rate to pcm16le at OpenAI's, by linear interpolation.
// The position and the last sample carry over, so pieces join without a click.
function resample(s, bytes) {
  var count = bytes.length >> 1;
  if (!count) return new Uint8Array(0);
  function sample(i) {
    if (i < 0) return s.last;
    return (bytes[2 * i] | (bytes[2 * i + 1] << 8)) << 16 >> 16;
  }
  var step = s.sampleRate / OPENAI_RATE;
  var out = new Uint8Array(2 * (Math.ceil((count - s.position) / step) + 1));
  var n = 0;
  var position = s.position;
  while (position <= count - 1) {
    var whole = Math.floor(position), part = position - whole;
    var a = sample(whole);
    var value = part > 0 ? Math.round(a + (sample(whole + 1) - a) * part) : a;
    out[n++] = value & 0xff;
    out[n++] = (value >> 8) & 0xff;
    position += step;
  }
  s.position = position - count;
  s.last = sample(count - 1);
  return out.subarray(0, n);
}

function sendAudio(s, bytes) {
  if (!bytes.length || !s.socket || s.failed) return;
  s.sentAudio = true;
  s.socket.send(JSON.stringify({type: 'input_audio_buffer.append', audio: base64(bytes)}));
}
function commit(s) {
  if (!s.live || s.failed || s.committed) return;
  clearTimeout(s.tailTimer);
  if (!s.sentAudio) return fail(s, 'No audio reached the phone');
  s.committed = true;
  s.socket.send(JSON.stringify({type: 'input_audio_buffer.commit'}));
}
function onStreamStart(e) {
  if (!current || current.finishing || current.failed) {
    if (current) close(current);
    current = newRun(null);
  }
  current.active = true;
  current.sampleRate = (e && e.sampleRate) || 16000;
}
function onStreamData(e) {
  var s = current;
  if (!s || !s.active || s.failed || s.committed) return;
  var bytes = resample(s, toBytes(e && e.data));
  if (!bytes.length) return;
  if (s.live) return sendAudio(s, bytes);
  s.backlog.push(bytes);
  s.backlogSize += bytes.length;
  // Don't silently drop audio if a connection never becomes ready.
  if (s.backlogSize > BACKLOG_BYTES) fail(s, 'OpenAI took too long to start');
}
function onStreamStop() {
  var s = current;
  if (!s) return;
  s.active = false;
  if (s.finishing) commit(s);
}
function handleCommand(command, id) {
  if (command === 'voice_begin') {
    if (current && current.id === id) return true;
    if (current && current.id === null) {
      current.id = id;
      if (current.failed) message(current, 'voice_error', {Error: current.error});
      else connect(current);
    } else {
      if (current) close(current);
      current = newRun(id);
      connect(current);
    }
  } else if (command === 'voice_finish') {
    var s = current;
    if (!s || s.id !== id || s.failed || s.finishing) return true;
    s.finishing = true;
    s.finalTimer = setTimeout(function() { fail(s, 'No final transcript from OpenAI'); }, 18000);
    if (!s.active) commit(s);
    else s.tailTimer = setTimeout(function() { s.active = false; commit(s); }, 650);
  } else if (command === 'voice_cancel') {
    if (current && current.id === id) {
      close(current);
      current = null;
    }
  } else {
    return false;
  }
  return true;
}

function applySettings(settings) {
  function value(name) {
    var v = settings && settings[name];
    if (v && typeof v === 'object') v = v.value;
    return typeof v === 'string' ? v.trim() : '';
  }
  var key = value('OpenAiKey');
  if (key.toLowerCase() === 'none') localStorage.removeItem(KEY_KEY);
  else if (key) localStorage.setItem(KEY_KEY, key);
  var model = value('OpenAiModel');
  if (model) localStorage.setItem(MODEL_KEY, model);
  else localStorage.removeItem(MODEL_KEY);
}

function init(options) {
  keys = options.keys;
  sendToWatch = options.send;
  log = options.log || log;
  Pebble.addEventListener('audiostreamstart', onStreamStart);
  Pebble.addEventListener('audiostream', onStreamData);
  Pebble.addEventListener('audiostreamstop', onStreamStop);
}
module.exports = {init: init, enabled: enabled, handleCommand: handleCommand,
  takeFinal: takeFinal, applySettings: applySettings};
