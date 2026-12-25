const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {createRequire} = require('node:module');

function launch() {
  const entry = require.resolve('../prototype/src/pkjs/simulated');
  const local = createRequire(entry);
  const keys = local('../../package.json').pebble.messageKeys;
  const numbers = Object.fromEntries(keys.map((name, i) => [name, 10000 + i]));
  const handlers = {};
  let pending, tick, reconnect;
  vm.runInNewContext(fs.readFileSync(entry, 'utf8'), {
    require: name => name === 'message_keys' ? numbers : local(name),
    setInterval: (cb, ms) => { assert.equal(ms, 10000); tick = cb; },
    setTimeout: cb => { reconnect = cb; }, clearTimeout() {},
    Pebble: {
      addEventListener: (name, cb) => { handlers[name] = cb; },
      sendAppMessage(packet, ack, nack) {
        assert.ok(!pending);
        for (const key of Object.keys(packet)) assert.ok(keys.includes(key));
        pending = {packet, ack, nack};
      }
    }
  });
  function drain() {
    const result = [];
    while (pending) {
      const {packet, ack} = pending;
      pending = null;
      result.push(packet);
      assert.ok(result.length < 30);
      ack();
    }
    return result;
  }
  handlers.ready();
  return {handlers, drain, tick, numbers, fail() {
    pending.nack();
    pending = null;
  }, reconnect: () => reconnect()};
}

test('Lab: deterministic startup, automatic updates, button actions and reconnect', () => {
  const {handlers, drain, tick, numbers, fail, reconnect} = launch();
  const first = drain();
  assert.equal(first[0].Type, 'reset');
  assert.equal(first[21].Count, 20);
  tick();
  let packets = drain();
  assert.deepEqual(packets.map(p => p.Type), ['put', 'done']);
  assert.equal(packets[0].Sender, 'Dev Notes');
  handlers.appmessage({payload: {Command:'simulate', ChatId:'g:3', Count:1}});
  assert.equal(drain()[0].UnreadCount, 8);
  handlers.appmessage({payload: {
    [numbers.Command]:'simulate', [numbers.ChatId]:'g:3', [numbers.Count]:12
  }});
  packets = drain();
  assert.deepEqual(packets.map(p => p.Type), ['put','put','done']);
  assert.equal(packets[1].UnreadCount, 20);
  assert.match(packets[1].Text, /Burst 12\/12/);
  tick();
  fail();
  tick();
  assert.equal(drain().length, 0);
  reconnect();
  const recovered = drain();
  assert.equal(recovered[0].Type, 'reset');
  assert.equal(recovered[1].Sender, 'Cafe Crew');
  assert.equal(recovered.at(-1).Count, 20);
});

test('Lab: older pages, arrivals while reading, UTF-8 ranges and return to live', () => {
  const {handlers, drain, tick} = launch();
  drain();
  let view = 0;
  function navigate(through, advance = 0) {
    handlers.appmessage({payload: {Command:'sync_view', SyncView:++view,
      ChatId:'g:1', MessageId:through, Index:advance}});
    return drain().filter(p => p.SyncView === view);
  }
  function ids(packets) {
    return packets.filter(p => p.Type === 'put').map(p => p.MessageId);
  }
  const latest = navigate(0);
  assert.deepEqual(ids(latest), [28,29,30,31,32,33,34,35,36]);
  const journal = latest.find(p => p.MessageId === 35);
  let text = journal.Text;
  while (Buffer.byteLength(text) < journal.SyncBytes) {
    const offset = Buffer.byteLength(text);
    handlers.appmessage({payload:{Command:'get_text', ChatId:'g:1', MessageId:35, Index:offset}});
    const [part] = drain();
    assert.equal(part.Type, 'body');
    assert.equal(part.Index, offset);
    assert.ok(part.Text && Buffer.byteLength(part.Text) <= 1024);
    text += part.Text;
  }
  assert.match(text, /END 18 — Happy puppy, gyp\.$/);
  assert.equal(Buffer.byteLength(text), journal.SyncBytes);
  assert.deepEqual(ids(navigate(32)), [24,25,26,27]);
  tick();
  assert.ok(!drain().some(p => p.SyncView && p.Type === 'put'));
  assert.deepEqual(ids(navigate(32, 1)), [33,34,35,36]);
  assert.deepEqual(ids(navigate(0)), [37]);
  tick();
  assert.deepEqual(ids(drain().filter(p => p.SyncView === view)), [38]);
});

test('Lab: reopening after a burst replaces all three cached previews', () => {
  const {handlers, drain} = launch();
  drain();
  let view = 0;
  function open(chat) {
    handlers.appmessage({payload: {Command:'sync_view', SyncView:++view, ChatId:chat, MessageId:0}});
    return drain().filter(p => p.SyncView === view);
  }
  assert.equal(open('g:1').at(-2).MessageId, 36);
  open('');
  handlers.appmessage({payload:{Command:'simulate', ChatId:'g:1', Count:12}});
  drain();
  const packets = open('g:1');
  assert.equal(packets[0].Type, 'reset');
  assert.deepEqual(packets.filter(p => p.Type === 'put').map(p => p.MessageId),
    [40,41,42,43,44,45,46,47,48]);
  assert.equal(packets.at(-1).Type, 'done');
});
