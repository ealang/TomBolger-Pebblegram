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

test('live deltas are available before stop, only the canonical final draft is sendable', (t) => {
  const w = mock(t);
  w.voice.handleCommand('voice_begin', 12);
  w.events.audiostreamstart({sampleRate: 16000});
  const ws = w.connect();
  assert.equal(ws.sent[0].session.audio.input.format.rate, 24000);
  w.events.audiostream({data: new Uint8Array(3200)});
  assert.ok(Buffer.from(ws.sent[1].audio, 'base64').length > 3200);
  ws.receive({type: 'conversation.item.input_audio_transcription.delta', delta: 'Live words'});
  t.mock.timers.tick(101);
  assert.deepEqual(w.messages[0], {[w.keys.Type]: 'voice_delta', [w.keys.VoiceSession]: 12, [w.keys.Text]: 'Live words'});
  assert.equal(w.voice.takeFinal(12), null);
  w.voice.handleCommand('voice_finish', 12);
  w.events.audiostreamstop();
  assert.equal(ws.sent.at(-1).type, 'input_audio_buffer.commit');
  const final = 'Corrected final words. '.repeat(50).trim();
  ws.receive({type: 'conversation.item.input_audio_transcription.completed', transcript: final});
  const chunks = w.messages.filter((m) => m[w.keys.Type] === 'voice_final_chunk');
  assert.ok(chunks.length > 1);
  assert.deepEqual(chunks.map((m) => m[w.keys.Index]), chunks.map((_, i) => i));
  assert.equal(chunks.map((m) => m[w.keys.Text]).join(''), final);
  assert.equal(w.messages.at(-1)[w.keys.Count], chunks.length);
  assert.equal(w.voice.takeFinal(13), null);
  assert.equal(w.voice.takeFinal(12), final);
  assert.equal(w.voice.takeFinal(12), null);
});

test('audio can arrive first; cancelling closes the connection and discards late events', (t) => {
  const w = mock(t);
  w.events.audiostreamstart({});
  w.events.audiostream({data: new Uint8Array(3200)});
  assert.equal(w.requests.length, 0);
  w.voice.handleCommand('voice_begin', 24);
  const ws = w.connect();
  assert.equal(ws.sent[1].type, 'input_audio_buffer.append');
  w.voice.handleCommand('voice_cancel', 24);
  ws.receive({type: 'conversation.item.input_audio_transcription.completed', transcript: 'discard'});
  assert.equal(ws.closed, true);
  assert.equal(w.messages.length, 0);
  assert.equal(w.voice.takeFinal(24), null);
});

test('an interrupted or missing final result does not become a sendable draft', (t) => {
  const w = mock(t);
  w.voice.handleCommand('voice_begin', 35);
  const ws = w.connect();
  w.events.audiostreamstart({});
  w.events.audiostream({data: new Uint8Array(3200)});
  w.voice.handleCommand('voice_finish', 35);
  w.events.audiostreamstop();
  t.mock.timers.tick(18001);
  assert.equal(ws.closed, true);
  assert.equal(w.messages.at(-1)[w.keys.Type], 'voice_error');
  assert.equal(w.voice.takeFinal(35), null);
});
