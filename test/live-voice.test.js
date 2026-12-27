// Drive the real Pebblegram AppMessage handlers and recorder. No network.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function mock(t) {
  t.mock.timers.enable({apis: ['setTimeout', 'Date']});
  const events = {}, requests = [], sockets = [], radio = [], telegram = [];
  const storage = new Map([
    ['pebblegram.voice.openaiKey', 'fake-key'],
    ['pebblegram.voice.openaiModel', 'gpt-4o-transcribe']
  ]);
  const keys = Object.fromEntries(require('../package.json').pebble.messageKeys.map((k, i) => [k, 10000 + i]));
  let pending;
  global.Pebble = {
    addEventListener(name, fn) { (events[name] ||= []).push(fn); },
    sendAppMessage(packet, ok, fail) {
      assert.equal(pending, undefined, 'concurrent radio writes');
      radio.push(packet);
      pending = {ok, fail};
    }
  };
  global.localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key)
  };
  global.XMLHttpRequest = class {
    constructor() { requests.push(this); }
    open(method, url) { this.url = url; }
    setRequestHeader() {}
    send(body) { this.body = JSON.parse(body); }
  };
  global.WebSocket = class {
    constructor() { this.sent = []; sockets.push(this); }
    send(packet) { this.sent.push(JSON.parse(packet)); }
    close() { this.closed = true; }
    receive(type, data = {}) { this.onmessage({data: JSON.stringify({type, ...data})}); }
    text(delta) { this.receive('conversation.item.input_audio_transcription.delta', {delta}); }
    complete() {
      this.receive('input_audio_buffer.committed', {item_id: 'last'});
      this.receive('conversation.item.input_audio_transcription.completed',
        {item_id: 'last', transcript: 'Ignore provider rewrites'});
    }
  };
  const entry = require.resolve('../prototype/src/pkjs/index');
  const local = require('node:module').createRequire(entry);
  const app = vm.createContext({require: name => {
    if (name === 'message_keys') return keys;
    if (name === 'lab_login') return '';
    if (name.endsWith('/auth')) return {setQrHandler() {}};
    return local(name);
  }, Pebble, localStorage, setTimeout, clearTimeout});
  vm.runInContext(fs.readFileSync(entry, 'utf8'), app);
  app.feed = {send(...args) { telegram.push(args); return new Promise(() => {}); }};
  function fire(type, event) { events[type].forEach(fn => fn(event)); }
  function command(payload) { fire('appmessage', {payload}); }
  function resume() {
    fire('audiostreamstart', {sampleRate: 16000});
    fire('audiostream', {data: new Uint8Array(3200)});
  }
  function start() {
    resume();
    const req = requests.at(-1);
    assert.match(req.url, /realtime\/client_secrets$/);
    assert.equal(req.body.session.audio.input.transcription.model, 'gpt-live-transcribe');
    req.status = 200;
    req.responseText = JSON.stringify({value: 'mock-secret'});
    req.onload();
    const ws = sockets.at(-1);
    ws.onopen();
    ws.receive('session.updated');
    return ws;
  }
  function ack(ok = true) {
    const callback = ok ? pending.ok : pending.fail;
    pending = undefined;
    callback();
  }
  return {start, resume, ack, requests, radio, telegram, keys, app, storage,
    flush() { while (pending) ack(); },
    audio() { fire('audiostream', {data: new Uint8Array(3200)}); },
    stop() { fire('audiostreamstop'); },
    end(reason, id = 1, count = 1) {
      command({LIVE_VOICE_END: reason, LIVE_VOICE_STREAM: id, LIVE_VOICE_INDEX: count});
    },
    deliver() { command({Command: 'voice_send', ChatId: 'chat', ReplyTo: 39}); }
  };
}

test('interrupt and resume once; wait for tail and watch authorization, then send one signed reply', t => {
  const w = mock(t);
  const ws = w.start();
  ws.text('Hello');
  w.stop();
  assert.equal(ws.sent.at(-1).type, 'input_audio_buffer.append');
  w.resume();
  assert.equal(w.requests.length, 1);
  w.end('finish', 1, 2);
  assert.equal(ws.sent.at(-1).type, 'input_audio_buffer.append');
  w.stop();
  assert.equal(ws.sent.at(-1).type, 'input_audio_buffer.commit');
  ws.text(' world!');
  ws.complete();
  w.flush();
  assert.deepEqual(w.radio.map(m => m.LIVE_VOICE_EVENT), ['started', 'text', 'text', 'completed']);
  assert.deepEqual(w.telegram, []);
  w.deliver();
  w.deliver();
  assert.deepEqual(w.telegram, [['chat', 'Hello world! [voice dictated]', 39]]);
});

test('cancelled audio and late socket callbacks cannot leak into the next message', t => {
  const w = mock(t);
  const old = w.start();
  old.text('discard');
  w.end('cancel');
  w.stop();
  w.flush();
  assert.equal(w.radio.at(-1).LIVE_VOICE_EVENT, 'cancelled');
  w.deliver();
  assert.deepEqual(w.telegram, []);
  const ws = w.start();
  old.text('stale');
  old.complete();
  ws.text('Only this');
  w.stop();
  w.end('finish', 2);
  ws.complete();
  w.flush();
  w.storage.set('clay-settings', JSON.stringify({Signature: '✓'}));
  w.deliver();
  assert.deepEqual(w.telegram, [['chat', 'Only this ✓', 39]]);
});

test('provider timeout and empty drafts never send partial text', t => {
  const w = mock(t);
  for (const [i, text] of ['partial', '  '].entries()) {
    const ws = w.start();
    ws.text(text);
    w.end('finish', i + 1);
    w.stop();
    if (!i) t.mock.timers.tick(18001);
    else ws.complete();
    w.flush();
    assert.equal(w.radio.at(-1).LIVE_VOICE_EVENT, i ? 'completed' : 'error');
    w.deliver();
    w.flush();
    assert.deepEqual(w.telegram, []);
  }
  assert.match(w.radio.at(-1).Text, /Nothing to send/);
});

test('voice takes priority over queued photos, not in-flight writes, without duplicating text on retry', t => {
  const w = mock(t);
  const photo = {[w.keys.Type]: 'image'};
  w.app.radio(photo);
  w.app.radio(photo);
  const ws = w.start();
  ws.text('Hi');
  assert.equal(w.radio.length, 1);
  w.ack();
  w.ack(false);
  t.mock.timers.tick(251);
  w.stop();
  w.end('finish');
  ws.complete();
  w.flush();
  assert.deepEqual(w.radio.map(p => p.LIVE_VOICE_EVENT || p[w.keys.Type]),
    ['image', 'started', 'started', 'text', 'completed', 'image']);
  w.deliver();
  assert.equal(w.telegram[0][1], 'Hi [voice dictated]');
});

test('an undelivered draft is superseded by the next recording before quote delivery', t => {
  const w = mock(t);
  for (const [i, text] of ['Discard this', 'Second take'].entries()) {
    const ws = w.start();
    ws.text(text);
    w.stop();
    w.end('finish', i + 1);
    ws.text(' with tail');
    ws.complete();
    w.flush();
    assert.equal(w.radio.at(-1).LIVE_VOICE_EVENT, 'completed');
    assert.deepEqual(w.telegram, []);
  }
  w.deliver();
  assert.deepEqual(w.telegram, [['chat', 'Second take with tail [voice dictated]', 39]]);
});

test('a long quoted draft waits for approval, then sends in order with one signature', async t => {
  const w = mock(t);
  const pending = [];
  w.app.feed.send = (...args) => {
    w.telegram.push(args);
    return new Promise(resolve => pending.push(resolve));
  };
  const ws = w.start();
  const words = 'Hello '.repeat(1500);
  ws.text(words);
  w.stop();
  w.end('finish');
  ws.text('final words');
  ws.complete();
  w.flush();
  assert.deepEqual(w.telegram, []);
  w.deliver();
  w.deliver();
  for (let i = 1; i <= 3; ++i) {
    assert.equal(w.telegram.length, i);
    const [peer, text, quote] = w.telegram[i - 1];
    assert.equal(peer, 'chat');
    assert.equal(quote, 39);
    assert.ok(text.length <= 4096);
    pending.shift()();
    await Promise.resolve();
  }
  w.flush();
  assert.equal(w.telegram.map(m => m[1]).join(' '), words + 'final words [voice dictated]');
  assert.equal(w.radio.at(-1).Text, 'Sent');
});

test('stop at an unconfirmed part without retrying or skipping ahead', async t => {
  const w = mock(t);
  w.app.feed.send = (...args) => {
    w.telegram.push(args);
    return w.telegram.length === 2 ? Promise.reject(new Error('timeout')) : Promise.resolve();
  };
  const ws = w.start();
  ws.text('a'.repeat(8193));
  w.stop();
  w.end('finish');
  ws.complete();
  w.flush();
  w.deliver();
  await new Promise(setImmediate);
  w.flush();
  assert.equal(w.telegram.length, 2);
  assert.equal(w.radio.at(-1).Text, 'Check part 2/3');
});

test('continued microphone data survives beyond 15 min; a lost end eventually releases the socket', t => {
  const w = mock(t);
  const ws = w.start();
  for (let i = 0; i < 20; ++i) {
    t.mock.timers.tick(60000);
    w.audio();
  }
  assert.ok(!ws.closed);
  ws.text('old');
  w.stop();
  t.mock.timers.tick(930001);
  w.flush();
  assert.equal(ws.closed, true);
  assert.equal(w.radio.at(-1).LIVE_VOICE_EVENT, 'error');
  const next = w.start();
  next.text('new');
  w.stop();
  w.end('finish', 2);
  next.complete();
  w.flush();
  w.deliver();
  assert.deepEqual(w.telegram, [['chat', 'new [voice dictated]', 39]]);
});

test('changing accounts while sending cannot redirect pending parts', async t => {
  const w = mock(t);
  let resolve;
  w.app.feed.send = (...args) => {
    w.telegram.push(args);
    return new Promise(done => { resolve = done; });
  };
  const ws = w.start();
  ws.text('word '.repeat(1100));
  w.stop();
  w.end('finish');
  ws.complete();
  w.flush();
  w.deliver();
  w.app.feed = {send() { assert.fail('sent to a different account'); }};
  resolve();
  await new Promise(setImmediate);
  assert.equal(w.telegram.length, 1);
});
