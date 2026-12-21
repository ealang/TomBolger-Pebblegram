// Pebblegram adapter: microphone transport is shared with the demo.
var realtime = require('./realtime_transcription');
var KEY_KEY = 'pebblegram.voice.openaiKey';
var MODEL_KEY = 'pebblegram.voice.openaiModel';
var DEFAULT_MODEL = 'gpt-live-transcribe';
var transport;

function enabled() { return !!localStorage.getItem(KEY_KEY); }

function model() {
  var saved = localStorage.getItem(MODEL_KEY);
  return !saved || saved === 'gpt-4o-transcribe' ? DEFAULT_MODEL : saved;
}

function handleCommand(command, id) {
  if (command === 'voice_begin') transport.begin(id);
  else if (command === 'voice_finish') transport.stop(id);
  else if (command === 'voice_cancel') transport.cancel(id);
  else return false;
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
  var keys = options.keys;
  transport = realtime.create({
    key: function() { return localStorage.getItem(KEY_KEY); },
    model: model,
    chunkBytes: 360,
    maxChars: 4096,
    emit: function(id, type, text, index) {
      var packet = {};
      packet[keys.Type] = 'voice_' + type;
      packet[keys.VoiceSession] = id;
      if (type === 'error') packet[keys.Error] = text;
      else if (type === 'final_done') packet[keys.Count] = index;
      else {
        packet[keys.Text] = text;
        if (type === 'final_chunk') packet[keys.Index] = index;
      }
      options.send(packet);
    }
  });
  transport.init();
}

module.exports = {init: init, enabled: enabled, handleCommand: handleCommand,
  takeFinal: function(id) { return transport.takeFinal(id); }, applySettings: applySettings};
