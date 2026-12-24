// Pebblegram adapter: microphone transport is shared with the demo.
var voice = require('./voice');
var KEY_KEY = 'pebblegram.voice.openaiKey';
var MODEL_KEY = 'pebblegram.voice.openaiModel';
var MAX_TEXT = 4096;
var ready = null;

function enabled() { return !!localStorage.getItem(KEY_KEY); }

function model() {
  var saved = localStorage.getItem(MODEL_KEY);
  return !saved || saved === 'gpt-4o-transcribe' ? voice.DEFAULT_MODEL : saved;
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

// One dictation at a time. The watch only authorizes delivery after its
// matching completion; never send directly from a provider callback.
function init(send) {
  var text = '';
  voice.init({
    key: function() { return localStorage.getItem(KEY_KEY); },
    model: model,
    send: send,
    onEvent: function(kind, fragment) {
      if (kind === 'text') {
        // Keep one extra character to distinguish overflow from an exact fit.
        if (text.length <= MAX_TEXT) text = (text + fragment).slice(0, MAX_TEXT + 1);
        return;
      }
      ready = kind === 'completed' ? text : null;
      text = '';
    }
  });
}

function deliver(chatId, replyTo, sendMessage, status) {
  var text = ready;
  ready = null;
  if (text === null || !chatId) return status('Voice draft unavailable');
  if (text.length > MAX_TEXT) return status('Too long. Not sent.');
  if (!text.trim()) return status('Nothing to send');
  sendMessage(chatId, text.trim(), replyTo);
}

module.exports = {init: init, enabled: enabled, applySettings: applySettings, deliver: deliver};
