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

test('Select sends only the live prefix acknowledged by the watch, without a final request', (t) => {
  const w = mock(t);
  w.voice.handleCommand('voice_begin', 12);
  w.events.audiostreamstart({sampleRate: 16000});
  const ws = w.connect();
  assert.equal(ws.sent[0].session.audio.input.format.rate, 24000);
  w.events.audiostream({data: new Uint8Array(3200)});
  assert.ok(Buffer.from(ws.sent[1].audio, 'base64').length > 3200);
  ws.receive({type: 'conversation.item.input_audio_transcription.delta', delta: 'Already shown'});
  t.mock.timers.tick(101);
  ws.receive({type: 'conversation.item.input_audio_transcription.delta', delta: ' not yet displayed'});
  t.mock.timers.tick(101);
  assert.deepEqual(w.messages[0], {
    [w.keys.Type]: 'voice_delta', [w.keys.VoiceSession]: 12,
    [w.keys.Index]: 0, [w.keys.Text]: 'Already shown'
  });
  assert.equal(w.messages[1][w.keys.Index], 1);
  assert.equal(w.voice.takeLive(13, 1), null);
  assert.equal(w.voice.takeLive(12, 0), null);
  assert.equal(w.voice.takeLive(12, 3), null);
  w.events.audiostreamstop();
  assert.equal(w.voice.takeLive(12, 1), 'Already shown');
  assert.equal(w.voice.takeLive(12, 1), null); // Retried send does not send twice.
  assert.equal(ws.closed, true);
  assert.ok(ws.sent.every((event) => event.type !== 'input_audio_buffer.commit'));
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
  ws.receive({type: 'conversation.item.input_audio_transcription.delta', delta: 'discard'});
  t.mock.timers.tick(101);
  assert.equal(ws.closed, true);
  assert.equal(w.messages.length, 0);
  assert.equal(w.voice.takeLive(24, 1), null);
});

test('failed runs are not sendable', (t) => {
  const w = mock(t);
  w.voice.handleCommand('voice_begin', 35);
  const ws = w.connect();
  ws.receive({type: 'conversation.item.input_audio_transcription.delta', delta: 'Partial'});
  t.mock.timers.tick(101);
  ws.receive({type: 'error', error: {code: 'mock-error'}});
  assert.equal(ws.closed, true);
  assert.equal(w.messages.at(-1)[w.keys.Type], 'voice_error');
  assert.equal(w.voice.takeLive(35, 1), null);
});

test('live text is bounded and chunks do not split Unicode characters', (t) => {
  const w = mock(t);
  w.voice.handleCommand('voice_begin', 46);
  const ws = w.connect();
  const text = 'a'.repeat(4095) + '🐕' + 'b';
  ws.receive({type: 'conversation.item.input_audio_transcription.delta', delta: text});
  t.mock.timers.tick(101);
  assert.equal(w.messages.map((m) => m[w.keys.Text]).join(''), 'a'.repeat(4095));
  assert.ok(w.messages.every((m) => Buffer.byteLength(m[w.keys.Text]) <= 360));
  assert.equal(w.voice.takeLive(46, w.messages.length), 'a'.repeat(4095));
});
