const {test} = require('node:test');
const assert = require('node:assert/strict');

function mock(t) {
  t.mock.timers.enable({apis: ['setTimeout']});
  const events = {}, requests = [], sockets = [], messages = [];
  const keys = {Type: 1, VoiceSession: 2, Text: 3, Count: 4, Index: 5, Error: 6};
  global.Pebble = {addEventListener: (name, fn) => { events[name] = fn; }};
  global.localStorage = {getItem: (name) => ({
    'pebblegram.voice.openaiKey': 'fake-key',
    'pebblegram.voice.openaiModel': 'gpt-4o-transcribe'
  })[name]};
  global.XMLHttpRequest = class {
    constructor() { requests.push(this); }
    open(method, url) { this.url = url; }
    setRequestHeader() {}
    send(body) { this.body = JSON.parse(body); }
  };
  global.WebSocket = class {
    constructor(url, protocols) {
      this.url = url; this.protocols = protocols; this.sent = [];
      sockets.push(this);
    }
    send(event) { this.sent.push(JSON.parse(event)); }
    close() { this.closed = true; }
    receive(event) { this.onmessage({data: JSON.stringify(event)}); }
  };
  delete require.cache[require.resolve('../src/pkjs/voice')];
  const voice = require('../src/pkjs/voice');
  voice.init({keys, send: (m) => messages.push(m)});
  function connect() {
    const req = requests.at(-1);
    assert.match(req.url, /realtime\/client_secrets$/);
    assert.equal(req.body.session.audio.input.transcription.model, 'gpt-live-transcribe');
    req.status = 200;
    req.responseText = JSON.stringify({value: 'mock-expiring-secret'});
    req.onload();
    const ws = sockets.at(-1);
    ws.onopen();
    ws.receive({type: 'session.updated'});
    return ws;
  }
  return {events, requests, messages, keys, voice, connect};
}

test('only the finalized transcript is available to the Telegram send handler', (t) => {
  const w = mock(t);
  w.voice.handleCommand('voice_begin', 12);
  w.events.audiostreamstart({sampleRate: 16000});
  const ws = w.connect();
  w.events.audiostream({data: new Uint8Array(3200)});
  ws.receive({type: 'conversation.item.input_audio_transcription.delta', delta: 'Live guess'});
  t.mock.timers.tick(101);
  assert.equal(w.messages[0][w.keys.Type], 'voice_delta');
  assert.equal(w.voice.takeFinal(12), null);
  w.voice.handleCommand('voice_finish', 12);
  assert.equal(ws.sent.at(-1).type, 'input_audio_buffer.append');
  w.events.audiostream({data: new Uint8Array(3200)});
  w.events.audiostreamstop();
  assert.equal(ws.sent.at(-1).type, 'input_audio_buffer.commit');
  assert.equal(w.voice.takeFinal(12), null);
  ws.receive({type: 'input_audio_buffer.committed', item_id: 'commit'});
  ws.receive({type: 'conversation.item.input_audio_transcription.completed',
    item_id: 'commit', transcript: 'Final words with the tail.'});
  assert.deepEqual(w.messages.slice(1), [
    {[w.keys.Type]: 'voice_final_chunk', [w.keys.VoiceSession]: 12,
      [w.keys.Index]: 0, [w.keys.Text]: 'Final words with the tail.'},
    {[w.keys.Type]: 'voice_final_done', [w.keys.VoiceSession]: 12, [w.keys.Count]: 1}
  ]);
  assert.equal(w.voice.takeFinal(13), null);
  assert.equal(w.voice.takeFinal(12), 'Final words with the tail.');
  assert.equal(w.voice.takeFinal(12), null);
});

test('cancel after pressing Select discards an in-flight final and never sends', (t) => {
  const w = mock(t);
  w.voice.handleCommand('voice_begin', 24);
  const ws = w.connect();
  w.events.audiostreamstart({});
  w.events.audiostream({data: new Uint8Array(3200)});
  w.events.audiostreamstop();
  w.voice.handleCommand('voice_finish', 24);
  w.voice.handleCommand('voice_cancel', 24);
  ws.receive({type: 'input_audio_buffer.committed', item_id: 'commit'});
  ws.receive({type: 'conversation.item.input_audio_transcription.completed',
    item_id: 'commit', transcript: 'Discarded'});
  assert.equal(ws.closed, true);
  assert.equal(w.messages.length, 0);
  assert.equal(w.voice.takeFinal(24), null);
});

test('no final result means an error, not fallback to interim text', (t) => {
  const w = mock(t);
  w.voice.handleCommand('voice_begin', 35);
  const ws = w.connect();
  w.events.audiostreamstart({});
  w.events.audiostream({data: new Uint8Array(3200)});
  w.voice.handleCommand('voice_finish', 35);
  w.events.audiostreamstop();
  t.mock.timers.tick(18001);
  assert.equal(w.messages.at(-1)[w.keys.Type], 'voice_error');
  assert.equal(w.voice.takeFinal(35), null);
});
