const {test} = require('node:test');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Model = require('../prototype/src/pkjs/sync/model');
const Sync = require('../prototype/src/pkjs/sync/sync');

function chat(n) {
  return {id: 'g:' + n, title: 'Group ' + n, time: n};
}

function msg(id) {
  return {id, sender: 'Ada', text: 'Message ' + id, time: id + 100};
}

test('same message number in two peers, old edits, deletes and pinned order', () => {
  const m = Model.create();
  m.putChat(chat(1));
  m.putChat({...chat(2), pinned: true});
  m.putMessage('g:1', msg(11));
  m.putMessage('g:2', {...msg(11), text: 'Other'});
  m.putMessage('g:1', msg(10));
  m.putMessage('g:1', {...msg(10), text: 'Edited'});
  assert.deepEqual(m.list().rows.map(r => r.Text), ['Other', 'Message 11']);
  m.removeMessage('g:1', 11);
  assert.equal(m.list().rows[1].Text, 'Edited');
  m.removeChat('g:2');
  assert.deepEqual(m.window('g:2').rows, []);
  assert.throws(() => m.putChat({id: 'a'.repeat(24)}));
});

test('history stays anchored; full length and prefix are in UTF-8 bytes', () => {
  const m = Model.create();
  m.putChat(chat(1));
  for (let i = 1; i <= 20; i++) m.putMessage('g:1', msg(i));
  const body = 'a'.repeat(458) + '🌎\n' + 'λ'.repeat(2000);
  m.putMessage('g:1', {...msg(21), text: body});
  let page = m.window('g:1', 12);
  assert.ok(page.older && page.newer);
  assert.deepEqual(page.rows.map(r => r.MessageId), [4,5,6,7,8,9,10,11,12]);
  let row = m.window('g:1').rows.at(-1);
  assert.equal(row.SyncBytes, Buffer.byteLength(body));
  assert.equal(row.Text, 'a'.repeat(458));
  assert.throws(() => m.text('g:1', 21, 459), /offset/);
  let full = row.Text;
  while (Buffer.byteLength(full) < row.SyncBytes) {
    const chunk = m.text('g:1', 21, Buffer.byteLength(full));
    assert.ok(chunk.text && Buffer.byteLength(chunk.text) <= 1024);
    full += chunk.text;
  }
  assert.equal(full, body);
});

// Exercise the C receiver with the JS sender's actual dictionaries. Generate
// the key names from the manifest, so a missing AppMessage key fails the test.
function replay(trace) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-sync-'));
  try {
    const keys = require('../prototype/package.json').pebble.messageKeys;
    fs.writeFileSync(path.join(dir, 'message_keys.auto.h'),
      'enum {' + keys.map(k => 'MESSAGE_KEY_' + k).join(',') + '};');
    fs.writeFileSync(path.join(dir, 'trace.inc'), trace.join('\n'));
    const exe = path.join(dir, 'replay');
    execFileSync('cc', ['-std=c11', '-Wall', '-Wextra', '-Werror', '-I' + dir, '-Itest/sync',
      '-Iprototype/src/c', 'test/sync/replay.c', 'prototype/src/c/pg_model.c', '-o', exe],
      {cwd: path.join(__dirname, '..')});
    console.log(execFileSync(exe, {encoding: 'utf8'}).trim());
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

test('simulated phone to C: burst, edits, navigation, uncertain delivery and recovery', () => {
  const m = Model.create(), trace = [];
  let pending, view = 0, failures = 0;
  const sync = Sync.create(m, (packet, ok, fail) => {
    assert.ok(!pending, 'only one packet may be in flight');
    pending = {packet, ok, fail};
  }, () => failures++);
  const check = expr => trace.push('assert(' + expr + ');');
  function open(id = '', through = 0, restart = false) {
    trace.push(`navigate("${id}", ${through}, ${+restart}, ${++view});`);
    sync.request({Command: restart ? 'sync_start' : 'sync_view', ChatId: id,
                  SyncView: view, MessageId: through});
  }
  function receive(p, expect = p.SyncView ? 'PG_THREAD' : 'PG_LIST') {
    trace.push('dict.count = 0;');
    let bytes = 1;
    for (const [k, value] of Object.entries(p)) {
      const string = typeof value === 'string';
      bytes += 7 + (string ? Buffer.byteLength(value) + 1 : 4);
      check(`!dict_write_${string ? 'cstring' : 'uint32'}(&dict, MESSAGE_KEY_${k}, ${JSON.stringify(value)})`);
    }
    assert.ok(bytes <= 2048);
    check(`pg_apply(&model, &dict) == ${expect}`);
  }
  function deliver(expect) {
    const {packet, ok} = pending;
    pending = null;
    receive(packet, expect);
    ok();
    return packet;
  }
  function drain() {
    const packets = [];
    while (pending) {
      assert.ok(packets.length < 100);
      packets.push(deliver());
    }
    return packets;
  }
  for (let i = 1; i <= 21; i++) m.putChat(chat(i));
  open('', 0, true);
  drain();
  check('model.list.ready && model.list.count == 20 && model.list.older');
  check('!strcmp(model.chats[0].id, "g:21")');
  m.putMessage('g:1', msg(1));
  sync.refresh();
  assert.deepEqual(drain().map(p => p.Type), ['remove','put','done']);
  check('!strcmp(model.chats[0].id, "g:1")');
  open('g:1');
  drain();
  check('model.thread.ready && model.thread.count == 1');
  for (let i = 2; i <= 25; i++) {
    m.putMessage('g:1', msg(i));
    sync.refresh();
  }
  drain();
  check('model.thread.count == 9 && model.messages[0].id == 17 && model.messages[8].id == 25');
  check('model.thread.older && !model.thread.newer && model.chats[0].last_id == 25');
  m.putMessage('g:1', {...msg(25), text:'🌎'.repeat(500), edited:true, replyTo:24, image:'i:3'});
  sync.refresh();
  const edit = deliver();
  receive(edit); // Same upsert twice.
  drain();
  check('model.thread.count == 9 && model.messages[8].text_bytes == 2000');
  check('strlen(model.messages[8].text) == 456 && model.messages[8].reply_to == 24');
  check('!strcmp(model.messages[8].reply_sender, "Ada") && !strcmp(model.messages[8].reply_text, "Message 24")');
  check('model.messages[8].flags == PG_EDITED && !strcmp(model.messages[8].image,"i:3")');
  receive({...edit, Text:'x'.repeat(460)}, 'PG_RESYNC');
  check('model.messages[8].text_bytes == 2000 && strlen(model.messages[8].text) == 456');
  open('g:1', 18);
  drain();
  check('model.messages[8].id == 18 && model.thread.newer');
  m.putMessage('g:1', msg(26));
  sync.refresh();
  assert.ok(drain().every(p => !p.SyncView), 'no history jump on incoming message');
  open('g:1');
  open('g:2');
  deliver('PG_IGNORE');
  drain();
  check('model.thread.count == 0 && model.thread.ready');
  m.putMessage('g:2', msg(30));
  sync.refresh();
  receive(pending.packet); // delivery succeeded but the ACK was lost
  const fail = pending.fail;
  pending = null;
  fail('lost');
  assert.equal(failures, 1);
  m.putMessage('g:2', msg(31));
  sync.refresh();
  assert.ok(!pending);
  open('g:2', 0, true);
  drain();
  check('model.thread.ready && model.thread.count == 2 && model.messages[1].id == 31');
  m.removeMessage('g:2', 31);
  sync.refresh();
  drain();
  check('model.thread.count == 1 && model.chats[0].last_id == 30');
  sync.refresh();
  assert.ok(!pending);
  replay(trace);
});

test('watch-only recent previews: latest three, peer isolation, refresh and LRU eviction', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-recent-'));
  try {
    const exe = path.join(dir, 'recent');
    execFileSync('cc', ['-std=c11', '-Wall', '-Wextra', '-Werror', '-Itest/sync',
      '-Iprototype/src/c', 'test/sync/recent.c', 'prototype/src/c/recent.c', '-o', exe],
      {cwd: path.join(__dirname, '..')});
    execFileSync(exe);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
