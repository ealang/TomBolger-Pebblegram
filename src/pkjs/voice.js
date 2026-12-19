// Long voice messages, phone side (prototype).
//
// The watch streams its microphone here instead of using Pebble dictation
// (16 kHz mono pcm16le, one `audiostream` event per ~100 ms), so a message is
// not limited to what one dictation takes. When the watch says the recording
// is over, it is transcribed by OpenAI, with the key from the settings page,
// and the text goes back to the watch, which confirms and sends it the way it
// does a dictated message.
//
// The watch only holds a short message, so it is shown the start of a long
// transcript; when it sends that text back unchanged, expand() swaps in the
// whole transcript.
//
// The API key lives only in this app's localStorage on the phone.

var KEY_KEY = 'pebblegram.voice.openaiKey';
var MODEL_KEY = 'pebblegram.voice.openaiModel';
var DEFAULT_MODEL = 'gpt-4o-transcribe';
var TRANSCRIBE_URL = 'https://api.openai.com/v1/audio/transcriptions';
var MAX_RECORD_SECONDS = 600;     // 19 MB of PCM; OpenAI takes 25 MB
var REPORT_EVERY_MS = 500;
var RESUME_WINDOW_MS = 5 * 60 * 1000;
var TRANSCRIBE_TIMEOUT_MS = 120000;
var PREVIEW_BYTES = 440;          // the watch's MAX_TEXT is 460
var TELEGRAM_MAX_CHARS = 4096;

var keys = null;         // MessageKeys
var sendToWatch = null;  // the app's queued, retried sender
var log = function() {};

var session = null;    // the stream in progress
var ended = null;      // the stream that just stopped; a pop-up on the watch may resume it
var kept = null;       // the last finished recording, for a retry
var finished = false;  // the watch said the recording is over, not just interrupted
var busy = false;      // a transcription is running
var preview = null;    // what the watch was shown of the last transcript
var full = null;       // all of it

function now() { return Date.now(); }

function enabled() { return !!localStorage.getItem(KEY_KEY); }

function levelFromRms(rms) {   // 0..100 for -60..0 dBFS
  if (rms <= 0) return 0;
  var d = 20 * Math.log(rms / 32768) / Math.LN10;
  return Math.max(0, Math.min(100, Math.round((d + 60) * 100 / 60)));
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

function message(type, fields) {
  var payload = {};
  payload[keys.Type] = type;
  for (var name in fields) payload[keys[name]] = fields[name];
  return payload;
}

function fail(why) {
  log('voice: ' + why);
  // Count tells the watch whether a retry has a recording to work on.
  sendToWatch(message('voice_error', {Error: why.slice(0, 90), Count: kept ? 1 : 0}));
}

// --- The stream ---------------------------------------------------------------

function onStreamStart(e) {
  var sampleRate = (e && e.sampleRate) || 16000;
  if (ended && !finished && now() - ended.stoppedAt < RESUME_WINDOW_MS && ended.sampleRate === sampleRate) {
    session = ended;
    ended = null;
    log('voice: stream resumed');
    return;
  }
  ended = null;
  finished = false;
  session = {startedAt: now(), stoppedAt: 0, sampleRate: sampleRate, samples: 0, lastReport: 0, pcm: []};
  log('voice: stream open, ' + sampleRate + ' Hz');
}

function onStreamData(e) {
  if (!session) return;
  var bytes = toBytes(e && e.data);
  var count = bytes.length >> 1;
  var sum = 0;
  for (var i = 0; i < count; i++) {
    var s = (bytes[2 * i] | (bytes[2 * i + 1] << 8)) << 16 >> 16;
    sum += s * s;
  }
  session.samples += count;
  if (session.samples <= MAX_RECORD_SECONDS * session.sampleRate) session.pcm.push(bytes.slice(0));

  var t = now();
  if (t - session.lastReport >= REPORT_EVERY_MS) {
    session.lastReport = t;
    // Not queued: a late progress report is worth nothing.
    Pebble.sendAppMessage(message('voice_progress', {
      Count: Math.round(session.samples / (session.sampleRate / 10)),
      Index: levelFromRms(count ? Math.sqrt(sum / count) : 0)
    }), function() {}, function() {});
  }
}

function onStreamStop() {
  if (!session) return;
  ended = session;
  ended.stoppedAt = now();
  session = null;
  log('voice: stream closed, ' + Math.round(ended.samples / ended.sampleRate) + ' s');
  finishIfDone();
}

function finishIfDone() {
  if (!finished || session || !ended) return;
  kept = ended;
  ended = null;
  finished = false;
  transcribe(kept);
}

// Commands from the watch. Returns false for one that is not about voice.
function handleCommand(command) {
  if (command === 'voice_begin') {          // a new recording, not a resumed one
    ended = null;
    kept = null;
    finished = false;
    if (!enabled()) fail('No OpenAI key. Add one in this app\'s settings in the Pebble app');
  } else if (command === 'voice_finish') {  // can arrive before or after the stream's stop
    finished = true;
    finishIfDone();
    // Select before the phone had accepted the stream leaves nothing to wait for.
    setTimeout(function() {
      if (finished && !session && !ended) {
        finished = false;
        fail('No audio reached the phone. Check the microphone permission in the Pebble app');
      }
    }, 3000);
  } else if (command === 'voice_retry') {
    if (kept) transcribe(kept);
    else fail('The recording is no longer on the phone');
  } else if (command === 'voice_cancel') {
    session = null;
    ended = null;
    kept = null;
    finished = false;
  } else {
    return false;
  }
  return true;
}

// --- Transcription -------------------------------------------------------------

function utf8(text) {
  var raw = unescape(encodeURIComponent(text)), out = new Uint8Array(raw.length);
  for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

// Cuts text to what fits in `limit` bytes of UTF-8, on a character boundary.
function fit(text, limit) {
  var bytes = utf8(text);
  if (bytes.length <= limit) return text;
  var end = limit;
  while (end > 0 && (bytes[end] & 0xC0) === 0x80) end--;
  var raw = '';
  for (var i = 0; i < end; i++) raw += String.fromCharCode(bytes[i]);
  return decodeURIComponent(escape(raw));
}

function multipart(boundary, fields, fileName, fileType, file) {
  var parts = [];
  for (var name in fields) {
    parts.push(utf8('--' + boundary + '\r\nContent-Disposition: form-data; name="' + name + '"\r\n\r\n' + fields[name] + '\r\n'));
  }
  parts.push(utf8('--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="' + fileName +
    '"\r\nContent-Type: ' + fileType + '\r\n\r\n'));
  parts.push(file);
  parts.push(utf8('\r\n--' + boundary + '--\r\n'));
  var length = 0, offset = 0;
  parts.forEach(function(p) { length += p.length; });
  var out = new Uint8Array(length);
  parts.forEach(function(p) { out.set(p, offset); offset += p.length; });
  return out;
}

function wav(chunks, sampleRate) {
  var length = 0;
  chunks.forEach(function(c) { length += c.length; });
  var out = new Uint8Array(44 + length), view = new DataView(out.buffer);
  function str(offset, text) { for (var i = 0; i < text.length; i++) out[offset + i] = text.charCodeAt(i); }
  str(0, 'RIFF'); view.setUint32(4, 36 + length, true); str(8, 'WAVE');
  str(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  str(36, 'data'); view.setUint32(40, length, true);
  var offset = 44;
  chunks.forEach(function(c) { out.set(c, offset); offset += c.length; });
  return out;
}

function transcribe(s) {
  var key = localStorage.getItem(KEY_KEY);
  if (busy) return;
  function failed(why) {
    busy = false;
    fail('Transcription failed: ' + why);
  }
  if (!key) return failed('no OpenAI key');
  if (!s.pcm.length) return failed('no audio');
  var boundary = '----pebblegram' + s.startedAt;
  var body = multipart(boundary, {model: localStorage.getItem(MODEL_KEY) || DEFAULT_MODEL, response_format: 'json'},
    'recording.wav', 'audio/wav', wav(s.pcm, s.sampleRate));
  busy = true;
  var xhr = new XMLHttpRequest();
  xhr.open('POST', TRANSCRIBE_URL);
  xhr.setRequestHeader('Authorization', 'Bearer ' + key);
  xhr.setRequestHeader('Content-Type', 'multipart/form-data; boundary=' + boundary);
  xhr.timeout = TRANSCRIBE_TIMEOUT_MS;
  xhr.onload = function() {
    if (xhr.status !== 200) {
      var detail = '';
      try { detail = JSON.parse(xhr.responseText).error.message; } catch (e) { /* not JSON */ }
      return failed('HTTP ' + xhr.status + ' ' + detail);
    }
    var text;
    try { text = (JSON.parse(xhr.responseText).text || '').trim(); } catch (e) { return failed('unreadable reply'); }
    busy = false;
    kept = null;
    if (!text) return fail('Nothing was heard');
    log('voice: transcribed ' + text.length + ' characters');
    full = text.slice(0, TELEGRAM_MAX_CHARS);
    preview = fit(full, PREVIEW_BYTES);
    if (preview !== full) preview = preview.replace(/\s+$/, '') + '...';
    // Count: the length of the whole transcript when the watch gets only its start.
    sendToWatch(message('voice_text', {Text: preview, Count: preview === full ? 0 : full.length}));
  };
  // The Pebble app marks a request it refused (network permission not granted yet).
  xhr.onerror = function() { failed(xhr._notAllowed ? 'allow network access in the Pebble app' : 'no connection'); };
  xhr.ontimeout = function() { failed('timed out'); };
  xhr.send(body.buffer);
}

// The text of a message the watch is sending: the whole transcript when it is
// the shortened one the watch was shown.
function expand(text) {
  if (preview !== null && text === preview) {
    text = full;
    preview = null;
    full = null;
  }
  return text;
}

// --- Settings --------------------------------------------------------------------

// Takes the key and model out of the settings page's answer ({name: {value}}).
// A blank key keeps the saved one; "none" removes it.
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

module.exports = {
  init: init,
  enabled: enabled,
  handleCommand: handleCommand,
  expand: expand,
  applySettings: applySettings
};
