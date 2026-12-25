const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const Telegram = require('../prototype/src/pkjs/telegram');
const Model = require('../prototype/src/pkjs/sync/model');

const settle = () => new Promise(resolve => setImmediate(resolve));
function makeClient() {
  const peer = {channelId: 9007199254740993n};
  const rows = Array.from({length:70}, (_, i) => ({
    id:(i+1)*3, message:'Body '+i, date:900+i, sender:{firstName:'Mia'}
  }));
  let listener;
  const calls = [];
  return {
    calls, rows, peer,
    addEventHandler(fn) { assert.equal(listener, undefined); listener = fn; },
    removeEventHandler(fn) { assert.equal(listener, fn); listener = undefined; },
    listener() { return listener; },
    async getDialogs(options) {
      calls.push(['dialogs', options]);
      return [{inputEntity:peer, title:'Group', isGroup:true, isChannel:true,
        dialog:{peer, readOutboxMaxId:204}, unreadCount:2, message:rows.at(-1)},
        {inputEntity:{userId:peer.channelId}, title:'User', message:{id:3, message:'Other'}}];
    },
    async getMessages(p, opts) {
      assert.equal(p, peer);
      calls.push(['messages', opts]);
      const page = opts.reverse ? rows.filter(m => m.id > opts.minId) :
        rows.filter(m => !opts.offsetId || m.id < opts.offsetId).reverse();
      return Object.assign(page.slice(0,opts.limit), {total:page.length});
    }
  };
}
const chat = 'c:9007199254740993';

test('Lab reads through typed input peers, pages locally then fetches missing history', async () => {
  const client = makeClient(), model = Model.create();
  const published = [], failed = [];
  const feed = Telegram.create(() => client, model, p => published.push(p), p => failed.push(p));
  let serial = 0;
  async function open(id, through=0, advance=0) {
    feed.request({ChatId:id, Command:serial ? 'sync_view':'sync_start',
      MessageId:through, Index:advance, SyncView:++serial});
    await settle();
    assert.equal(published.at(-1).SyncView,serial);
    return id && model.window(id, published.at(-1).MessageId);
  }
  await open('');
  assert.deepEqual(model.list().rows.map(c => c.ChatId), [chat,'u:9007199254740993']);
  assert.equal(model.list().rows[0].Text,'Mia: Body 69');
  assert.equal(client.calls.length,1);
  const latest = await open(chat);
  assert.equal(latest.rows.length,9);
  assert.equal(latest.rows.at(-1).MessageId,210);
  assert.equal(client.calls.length,2);
  assert.deepEqual(client.calls.at(-1), ['messages',{limit:12}]);
  await open(chat,201);
  assert.equal(client.calls.length,2);
  const older = await open(chat,162);
  assert.deepEqual(client.calls.at(-1), ['messages',{limit:12,offsetId:163}]);
  assert.ok(older.newer);
  const newer = await open(chat,162,1);
  assert.deepEqual(client.calls.at(-1), ['messages',{limit:12,minId:162,reverse:true}]);
  assert.equal(newer.rows.at(-1).MessageId,174);
  await open('');
  client.rows.push({id:213,message:'a'.repeat(457)+'🌎 tail', date:2300});
  const reopened = await open(chat);
  assert.equal(reopened.rows.at(-1).MessageId,213);
  assert.equal(model.text(chat,213,457).text,'🌎 tail');
  assert.equal(client.calls.at(-1)[0],'messages');
  assert.deepEqual(failed,[]);
  feed.close();
});

test('updates are coalesced, edits replace text, reconnect rebinds, old requests cannot publish', async () => {
  let client = makeClient();
  const model = Model.create(), published = [], failed = [];
  const feed = Telegram.create(() => client,model,p => published.push(p),p => failed.push(p));
  feed.request({Command:'sync_start',ChatId:chat,MessageId:0});
  await settle();
  assert.equal(Telegram.affected({className:'UpdateUserTyping',userId:42}),null);
  assert.equal(Telegram.affected({className:'UpdateDeleteMessages'}),'*');
  assert.equal(Telegram.affected({state:1}),'*');
  client.rows.at(-1).message='Updated';
  for (let i=0;i<12;i++) client.listener()({className:'UpdateEditChannelMessage',
    message:{peerId:client.peer}});
  await new Promise(r => setTimeout(r,460));
  assert.equal(client.calls.length,4);
  assert.equal(model.window(chat).rows.at(-1).Text,'Updated');
  const old = client;
  client = makeClient();
  feed.request({Command:'sync_start',ChatId:chat,MessageId:0});
  await settle();
  assert.equal(old.listener(),undefined);
  assert.equal(typeof client.listener(),'function');
  let release;
  client.getMessages = () => new Promise(r => { release = r; });
  feed.request({Command:'sync_view',ChatId:chat,MessageId:0});
  await settle();
  feed.request({Command:'sync_view',ChatId:'',MessageId:0});
  release([]);
  await settle();
  assert.equal(published.length,4);
  assert.equal(published.at(-1).ChatId,'');
  assert.deepEqual(failed,[]);
  feed.close();
});

test('Lab phone entry: no traffic before login, local settings, watch refresh and logout', async () => {
  const entry = require.resolve('../prototype/src/pkjs/index');
  const local = createRequire(entry), client = makeClient();
  const keys = local('../../package.json').pebble.messageKeys;
  const packets = [], handlers = {};
  let active = false, url, qr;
  const auth = {
    authState: () => ({hasSession:active}), getClient:async () => {active=true; return client;},
    saveSettings() {}, reset() {active=false;}, setQrHandler(fn) {qr=fn;}
  };
  vm.runInNewContext(fs.readFileSync(entry,'utf8'), {
    require: name => name.endsWith('/auth') ? auth :
      name.endsWith('/voice_draft') ? {init() {}} :
      name === 'lab_login' ? fs.readFileSync('src/pkjs/config.html','utf8') :
      name === 'message_keys' ? {} : local(name),
    setTimeout, clearTimeout,
    Pebble:{addEventListener:(k,cb)=>{handlers[k]=cb;}, openURL: u=>{url=u;},
      sendAppMessage(p,ack) {
        for (const key of Object.keys(p)) assert.ok(keys.includes(key));
        packets.push(p); ack();
      }}
  });
  handlers.ready();
  assert.equal(packets.at(-1).Type,'login');
  assert.equal(client.calls.length,0);
  handlers.showConfiguration();
  assert.match(url,/^data:text\/html/);
  assert.match(decodeURIComponent(url),/var query = \{.*"hasSession":"0"/);
  qr('test-only');
  assert.ok(packets.at(-1).ImageData.length);
  handlers.webviewclosed({response:encodeURIComponent('{"mode":"pgjs","loginMethod":"qr"}')});
  await settle();
  assert.equal(packets.at(-1).Count,2);
  handlers.appmessage({payload:{Command:'sync_view',ChatId:chat,SyncView:7}});
  await settle();
  assert.equal(packets.at(-1).Count,9);
  handlers.appmessage({payload:{Command:'get_text',ChatId:chat,MessageId:210,Index:0}});
  assert.equal(packets.at(-1).Text,'Body 69');
  assert.equal(client.calls.length,2);
  handlers.webviewclosed({response:'{"mode":"pgjs","resetSession":true}'});
  assert.equal(client.listener(),undefined);
  assert.equal(packets.at(-1).Type,'login');
});

test('Lab retries a slow navigation without throwing away the pending fetch', async () => {
  const client = makeClient(), model = Model.create(), published = [];
  const feed = Telegram.create(() => client, model, p => published.push(p), assert.fail);
  let release, requests = 0;
  client.getMessages = () => new Promise(resolve => { requests++; release = resolve; });
  feed.request({Command:'sync_start',ChatId:chat,MessageId:0,SyncView:1});
  await settle();
  feed.request({Command:'sync_start',ChatId:chat,MessageId:0,SyncView:2});
  release(client.rows.slice(-9));
  await settle();
  assert.equal(requests,1);
  assert.deepEqual(published.map(p => p.SyncView),[2]);
  feed.close();
});

test('Lab: failed open recovers from a fresh request without a stale page', async () => {
  const client = makeClient(), model = Model.create(), published = [], errors = [];
  const feed = Telegram.create(() => client,model,p=>published.push(p),p=>errors.push(p));
  const getMessages = client.getMessages;
  client.getMessages = async () => { throw new Error('Offline'); };
  feed.request({Command:'sync_start',ChatId:chat,MessageId:0,SyncView:1});
  await settle();
  assert.equal(published.length,0);
  assert.equal(errors.length,1);
  client.getMessages = getMessages;
  feed.request({Command:'sync_view',ChatId:chat,MessageId:0,SyncView:2});
  await settle();
  assert.equal(published[0].SyncView,2);
  assert.equal(model.window(chat).rows.length,9);
  feed.close();
});

test('mark only the displayed live tail as read, never a preview or pinned history', async () => {
  const client = makeClient(), model = Model.create(), reads = [];
  client.markAsRead = async (peer, id) => { reads.push([peer, id]); };
  const feed = Telegram.create(() => client, model, () => {}, assert.fail);
  feed.request({Command:'sync_start',ChatId:chat,MessageId:0});
  await settle();
  assert.equal(reads.length,0);
  feed.read(chat,999);
  feed.read('g:1',210);
  assert.equal(reads.length,0);
  await feed.read(chat,210);
  await settle();
  assert.equal(client.calls.at(-1)[0],'dialogs');
  feed.request({Command:'sync_view',ChatId:chat,MessageId:198});
  await settle();
  feed.read(chat,198);
  assert.deepEqual(reads,[[client.peer,210]]);
  feed.close();
});

test('send uses the original typed peer and reply ID even after navigation; never retries an ambiguous send', async () => {
  const client = makeClient(), model = Model.create(), sends = [];
  client.sendMessage = async (peer, opts) => {
    sends.push([peer, opts]);
    if (sends.length > 1) throw new Error('lost confirmation');
  };
  const feed = Telegram.create(() => client, model, () => {}, assert.fail);
  feed.request({Command:'sync_start',ChatId:chat,MessageId:0});
  await settle();
  feed.request({Command:'sync_view',ChatId:''});
  await settle();
  await feed.send(chat,'a **literal** reply',207);
  await settle();
  assert.deepEqual(sends, [[client.peer,{message:'a **literal** reply',replyTo:207,parseMode:false}]]);
  await assert.rejects(feed.send(chat,'test',0), /lost confirmation/);
  assert.equal(sends.length,2);
  assert.equal(sends[1][1].replyTo,undefined);
  feed.close();
  await assert.rejects(feed.send(chat,'test',0),/unavailable/);
  assert.equal(sends.length,2);
});

test('request avatars and thumbnails only on demand and omit spoilers and expiring media', async () => {
  const client = makeClient(), model = Model.create(), calls = [];
  const original = client.getDialogs;
  const entity = {photo:{photoId:923456789012345678n}};
  client.getDialogs = async options => {
    const dialogs = await original(options);
    dialogs[0].entity = entity;
    return dialogs;
  };
  const photo = {id:1234567890123456789n, sizes:[{type:'x',w:1200,h:800},{type:'s',w:90,h:60}]};
  client.rows.at(-1).media = {photo};
  client.rows.at(-2).media = {photo,spoiler:true};
  client.rows.at(-3).media = {photo,ttlSeconds:30};
  client.downloadProfilePhoto = async (...args) => calls.push(args);
  client.downloadMedia = async (...args) => calls.push(args);
  const feed = Telegram.create(() => client, model, () => {}, assert.fail);
  feed.request({Command:'sync_start',ChatId:chat,MessageId:0});
  await settle();
  const rows = model.window(chat).rows;
  assert.deepEqual(rows.slice(-3).map(m=>m.ImageToken),['','','p:'+photo.id]);
  assert.equal(calls.length,0);
  await feed.image(model.list().rows[0].ImageToken);
  await feed.image(rows.at(-1).ImageToken);
  assert.deepEqual(calls,[[entity,{isBig:false}],[client.rows.at(-1),{thumb:'s'}]]);
  await assert.rejects(feed.image('p:123'), /unavailable/);
  feed.close();
});

test('phone thumbnails fit the watch inbox and use the correct PBI formats', () => {
  const image = require('../src/pkjs/pgjs/image');
  const raw = fs.readFileSync('resources/images/menu_icon.png');
  for (const mono of [true,false]) {
    for (const avatar of [true,false]) {
      const bytes = image.thumbnail(raw,avatar,mono);
      const w = bytes[8], h = bytes[10];
      assert.ok(bytes.length <= 1756 && w <= 72 && h <= 48);
      if (avatar) assert.deepEqual([w,h],[30,30]);
      assert.equal(bytes[2],mono ? 0 : 8);
      assert.equal(bytes.length,bytes[0]*h + (mono ? 12 : 28));
    }
  }
});
