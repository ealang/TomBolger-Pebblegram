const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {createRequire} = require('node:module');

test('Lab: deterministic startup, automatic updates, button actions and reconnect', () => {
  const entry = require.resolve('../prototype/src/pkjs/index');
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
  pending.nack();
  pending = null;
  tick();
  assert.ok(!pending);
  reconnect();
  const recovered = drain();
  assert.equal(recovered[0].Type, 'reset');
  assert.equal(recovered[1].Sender, 'Cafe Crew');
  assert.equal(recovered.at(-1).Count, 20);
});
