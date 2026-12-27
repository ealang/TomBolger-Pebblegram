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
  const calls = client.calls.length;
  client.listener()({className:'UpdateNewChannelMessage',message:{...client.rows.at(-1),peerId:client.peer}});
  const reopened = await open(chat);
  assert.equal(client.calls.length,calls);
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
    message:{...client.rows.at(-1),peerId:client.peer}});
  await flush();
  assert.equal(client.calls.length,2);
  assert.equal(model.window(chat).rows.at(-1).Text,'Updated');
  const old = client;
  client = makeClient();
  feed.request({Command:'sync_start',ChatId:chat,MessageId:0});
  await settle();
  assert.equal(old.listener(),undefined);
  assert.equal(typeof client.listener(),'function');
  let release;
  client.getMessages = () => new Promise(r => { release = r; });
  feed.request({Command:'sync_view',ChatId:chat,MessageId:114});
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
  const keys = require('../package.json').pebble.messageKeys;
  const packets = [], handlers = {};
  const storage = new Map([['clay-settings', JSON.stringify({TextSize:'3',Signature:'test'})]]);
  let active = false, url, qr;
  const auth = {
    authState: () => ({hasSession:active}), getClient:async () => {active=true; return client;},
    saveSettings() {}, reset() {active=false;}, setQrHandler(fn) {qr=fn;}
  };
  vm.runInNewContext(fs.readFileSync(entry,'utf8'), {
    require: name => name.endsWith('/auth') ? auth :
      name.endsWith('/voice_draft') ? {init() {},enabled:()=>false,applySettings() {}} :
      name === 'lab_login' ? fs.readFileSync('src/pkjs/config.html','utf8') :
      name === 'message_keys' ? {} : local(name),
    setTimeout, clearTimeout,
    localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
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
  const reset = packets.find(p=>p.Type==='reset');
  assert.equal(reset.LimitVoice,1);
  assert.equal(reset.QuickReplies,'');
  assert.equal(reset.TextSize,3);
  assert.equal(reset.BubbleSize,1);
  assert.equal(reset.BubbleBold,0);
  assert.equal(reset.TextBold,1);
  handlers.showConfiguration();
  const html = decodeURIComponent(url);
  const fields = {};
  const document = {getElementById(id) {
    return fields[id] ||= {value:'', addEventListener(name,fn){ this[name]=fn; }};
  }};
  vm.runInNewContext(html.split('<script>')[1].split('</script>')[0],{document});
  assert.equal(fields.textSize.value,'3');
  assert.equal(fields.limitVoice.checked,true);
  fields.limitVoice.checked = false;
  assert.equal(fields.bubbleBold.checked,false);
  assert.equal(fields.textBold.checked,true);
  assert.equal(fields.bubbleSize.value,'1');
  assert.equal(fields.quickReplies.value,'');
  fields.quickReplies.focus = () => {};
  for (const invalid of ['a\n'.repeat(13), '🌍'.repeat(21), 'a'.repeat(81)]) {
    fields.quickReplies.value = invalid;
    fields.save.click();
    assert.equal(document.location,undefined);
    assert.match(fields.status.textContent,/80 UTF-8 bytes/);
  }
  const replies = 'Hello\n' + '🌍'.repeat(20) + '\n</script>';
  fields.quickReplies.value = '  Hello  \r\n  \n' + '🌍'.repeat(20) + '\n</script>  ';
  for (const size of [0,1,2,3]) {
    fields.bubbleSize.value = String(3-size);
    fields.textSize.value = String(size);
    fields.bubbleBold.checked = !!(size & 1);
    fields.textBold.checked = !!(size & 2);
    fields.save.click();
    handlers.webviewclosed({response:document.location.split('#')[1]});
    assert.equal(packets.at(-1).Type,'settings');
    assert.equal(packets.at(-1).TextSize,size);
    assert.equal(packets.at(-1).BubbleSize,3-size);
    const prefs = JSON.parse(storage.get('clay-settings'));
    assert.equal(prefs.BubbleBold,size & 1);
    assert.equal(prefs.TextBold,size >> 1);
    assert.equal(packets.at(-1).BubbleBold,prefs.BubbleBold);
    assert.equal(packets.at(-1).TextBold,prefs.TextBold);
    assert.equal(prefs.TextSize,size);
    assert.equal(prefs.BubbleSize,3-size);
    assert.equal(prefs.Signature,'test');
    assert.equal(prefs.LimitVoice,0);
    assert.equal(packets.at(-1).LimitVoice,0);
    assert.equal(prefs.QuickReplies,replies);
    assert.equal(packets.at(-1).QuickReplies,replies);
  }
  handlers.showConfiguration();
  vm.runInNewContext(decodeURIComponent(url).split('<script>')[1].split('</script>')[0],{document});
  assert.equal(fields.limitVoice.checked,false);
  assert.equal(fields.quickReplies.value,replies);
  assert.equal(fields.bubbleBold.checked,true);
  assert.equal(fields.textBold.checked,true);
  fields.quickReplies.value = '';
  fields.save.click();
  handlers.webviewclosed({response:document.location.split('#')[1]});
  assert.equal(packets.at(-1).QuickReplies,'');
  assert.equal(JSON.parse(storage.get('clay-settings')).QuickReplies,'');
  storage.set('clay-settings',JSON.stringify({TextBold:'0',BubbleBold:1}));
  handlers.showConfiguration();
  vm.runInNewContext(decodeURIComponent(url).split('<script>')[1].split('</script>')[0],{document});
  assert.equal(fields.bubbleBold.checked,true);
  assert.equal(fields.textBold.checked,false);
  storage.set('clay-settings','{}');
  handlers.showConfiguration();
  vm.runInNewContext(decodeURIComponent(url).split('<script>')[1].split('</script>')[0],{document});
  assert.equal(fields.bubbleSize.value,'1');
  assert.equal(fields.textSize.value,'2');
  assert.equal(client.calls.length,1);
  handlers.appmessage({payload:{Command:'sync_view',ChatId:chat,SyncView:7}});
  await settle();
  assert.equal(packets.at(-1).Count,9);
  handlers.appmessage({payload:{Command:'get_text',ChatId:chat,MessageId:210,Index:0}});
  assert.equal(packets.at(-1).Text,'Body 69');
  assert.equal(client.calls.length,2);
  const sent = [];
  client.sendMessage = async (peer, opts) => { sent.push([peer,opts]); };
  handlers.appmessage({payload:{Command:'quick_reply',ChatId:chat,Text:'Hello',ReplyTo:210}});
  await settle();
  handlers.appmessage({payload:{Command:'send_message',ChatId:chat,Text:'Hi',ReplyTo:210}});
  await settle();
  assert.deepEqual(sent, [
    [client.peer,{message:'Hello',parseMode:false}],
    [client.peer,{message:'Hi [voice dictated]',parseMode:false,replyTo:210}]
  ]);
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
  assert.equal(client.calls.length,2);
  assert.equal(model.list().rows[0].UnreadCount,0);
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
  assert.equal(rows.at(-1).ImageWidth, 1200);
  assert.equal(rows.at(-1).ImageHeight, 800);
  await feed.image(rows.at(-1).ImageToken, {width:200,height:133});
  assert.deepEqual(calls.at(-1), [client.rows.at(-1),{thumb:'x'}]);
  await assert.rejects(feed.image('p:123'), /unavailable/);
  feed.close();
});

test('adjacent GramJS 64-bit IDs keep distinct photo, avatar and peer keys', async () => {
  // Native BigInt mocks do not reproduce the numeric coercion of GramJS longs.
  const {BinaryReader} = require('telegram/extensions/BinaryReader');
  function long(n) {
    const buffer = Buffer.alloc(8);
    buffer.writeBigInt64LE(n);
    return new BinaryReader(buffer).readLong();
  }
  const ids = [5678901234567891234n,5678901234567891235n,5678901234567891236n];
  const client = makeClient(), model = Model.create();
  const getDialogs = client.getDialogs;
  client.peer.channelId = long(9007199254740993n);
  client.getDialogs = async opts => {
    const rows = await getDialogs(opts);
    rows.forEach((row, i) => { row.entity = {photo:{photoId:long(ids[i])}}; });
    return rows;
  };
  const messages = client.rows.slice(-3);
  messages.forEach((m,i) => {
    m.media = {photo:{id:long(ids[i]),sizes:[{type:'s',w:80,h:60},{type:'m',w:320,h:240}]}};
  });
  client.downloadMedia = async (m, opts) => [m.id, opts.thumb];
  const feed = Telegram.create(() => client, model, () => {}, assert.fail);
  try {
    feed.request({Command:'sync_start',ChatId:chat,MessageId:0});
    await settle();
    assert.deepEqual(model.list().rows.map(r => r.ImageToken),ids.slice(0,2).map(id => 'a:'+id));
    const tokens = model.window(chat).rows.slice(-3).map(r => r.ImageToken);
    assert.deepEqual(tokens, ids.map(id => 'p:'+id));
    for (const [i,token] of tokens.entries()) {
      assert.deepEqual(await feed.image(token), [messages[i].id,'s']);
      assert.deepEqual(await feed.image(token,{width:200,height:150}), [messages[i].id,'m']);
    }
  } finally { feed.close(); }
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

const flush = () => new Promise(r => setTimeout(r,110));

async function live(t) {
  const client = makeClient(), model = Model.create(), published = [];
  const feed = Telegram.create(() => client,model,p => published.push(p),assert.fail);
  t.after(() => feed.close());
  let serial = 0;
  async function open(id, through=0, start=false) {
    feed.request({ChatId:id,Command:start || !serial ? 'sync_start':'sync_view',
      SyncView:++serial,MessageId:through});
    await settle();
    return model.window(id,through);
  }
  await open('');
  await open(chat);
  function incoming(id, props={}) {
    const m = {id, message:'Body '+id, date:1000+id, peerId:client.peer, ...props};
    client.listener()({className:'UpdateNewChannelMessage',message:m});
    return m;
  }
  return {client,model,feed,open,incoming,published};
}

test('warm opens and pushed bursts need no RPC, even with no overlap; duplicates do not inflate unread', async t => {
  const {client,model,open,incoming} = await live(t);
  await open('');
  for (let id=211; id<=230; ++id) incoming(id);
  incoming(230);
  const page = await open(chat);
  assert.equal(page.rows.length,9);
  assert.equal(page.rows.at(-1).MessageId,230);
  assert.equal(model.list().rows[0].UnreadCount,22);
  assert.equal(model.list().rows[0].Text,'Body 230');
  assert.equal(client.calls.length,2);
  await open('');
  assert.equal((await open(chat)).rows.at(-1).MessageId,230);
  assert.equal(client.calls.length,2);
});

test('pinning older text survives a burst and receives edits, returning to live uses the tail', async t => {
  const {client,model,open,incoming} = await live(t);
  const before = await open(chat,210);
  for (let i=211;i<=230;i++) incoming(i);
  client.listener()({className:'UpdateEditChannelMessage',message:{
    id:207,peerId:client.peer,date:960,message:'Edited while pinned',editDate:1200}});
  await flush();
  const pinned = model.window(chat,210);
  assert.deepEqual(pinned.rows.map(r=>r.MessageId),before.rows.map(r=>r.MessageId));
  assert.equal(pinned.rows.at(-2).Text,'Edited while pinned');
  assert.ok(pinned.newer);
  assert.equal(model.list().rows[0].Text,'Body 230');
  assert.equal((await open(chat)).rows.at(-1).MessageId,230);
  assert.equal(client.calls.length,2);
});

test('raw short private messages, full group sender data, and read receipts apply locally', async t => {
  const {client,model,incoming} = await live(t);
  const u = client.peer.channelId;
  client.listener()({className:'UpdateShortMessage',userId:u,id:5,date:1100,message:'private'});
  const direct = 'u:'+u;
  client.listener()({className:'UpdateNewChannelMessage',_entities:new Map([['45',{firstName:'Lee'}]]),
    message:{id:211,peerId:client.peer,fromId:{userId:45},date:1101,message:'group'}});
  await flush();
  assert.equal(model.list().rows[0].Text,'Lee: group');
  assert.equal(model.window(chat).rows.at(-1).Sender,'Lee');
  assert.equal(model.list().rows.find(r=>r.ChatId===direct).Text,'private');
  client.listener()({className:'UpdateReadHistoryInbox',peer:{userId:u},maxId:5,stillUnreadCount:0});
  incoming(213,{out:true});
  client.listener()({className:'UpdateReadChannelOutbox',channelId:u,maxId:213});
  await flush();
  assert.equal(model.list().rows.find(r=>r.ChatId===direct).UnreadCount,0);
  assert.equal(model.window(chat).rows.at(-1).SyncFlags & 48,48);
  assert.equal(client.calls.length,2);
});

test('a delayed snapshot cannot overwrite arrivals or edits received while it was loading', async t => {
  const {client,model,feed,incoming} = await live(t);
  let release;
  client.getMessages = () => new Promise(resolve => { release=resolve; });
  feed.request({Command:'sync_start',ChatId:chat,MessageId:0,SyncView:4});
  await settle();
  incoming(211);
  client.listener()({className:'UpdateEditChannelMessage',
    message:{id:210,peerId:client.peer,date:969,message:'latest edit',editDate:1200}});
  release(client.rows.slice(-12));
  await settle();
  assert.deepEqual(model.window(chat).rows.slice(-2).map(r=>r.Text),['latest edit','Body 211']);
});

test('unknown peers refresh just the list, channel deletes refetch affected tails, gaps and reconnect recover', async t => {
  const {client,model,open} = await live(t);
  client.listener()({className:'UpdateNewMessage',message:{peerId:{userId:77},id:42,date:1234,message:'new'}});
  await flush();
  assert.deepEqual(client.calls.map(c=>c[0]),['dialogs','messages','dialogs']);
  client.rows.pop();
  client.listener()({className:'UpdateDeleteChannelMessages',channelId:client.peer.channelId,messages:[210]});
  await flush();
  assert.equal(model.window(chat).rows.at(-1).MessageId,207);
  assert.equal(client.calls.length,5);
  for (const id of [210,213]) {
    const m = {id,peerId:client.peer,message:'arrival '+id, date:id+1000};
    client.rows.push(m);
    client.listener()({className:'UpdateNewChannelMessage',message:m,pts:id,ptsCount:1});
  }
  await flush();
  assert.equal(client.calls.length,7);
  assert.equal(model.window(chat).rows.at(-1).MessageId,213);
  client.rows.push({id:216,message:'missed',date:1234});
  client.listener()({state:1});
  await flush();
  assert.equal(client.calls.length,9);
  assert.equal(model.window(chat).rows.at(-1).MessageId,216);
  await open('',0,true);
  await open(chat);
  assert.equal(client.calls.length,11);
});

test('send result and echo are idempotent, no refresh or duplicate unread', async t => {
  const {client,feed,model,incoming} = await live(t);
  client.sendMessage = async () => incoming(211,{out:true});
  await feed.send(chat,'Body 211',0);
  await settle();
  assert.equal(model.window(chat).rows.filter(r=>r.MessageId===211).length,1);
  assert.equal(model.list().rows[0].UnreadCount,2);
  assert.equal(client.calls.length,2);
});

test('an inactive cached conversation receives edits, but an invalidation waits for reopen', async t => {
  const {client,model,open} = await live(t);
  await open('');
  client.listener()({className:'UpdateEditChannelMessage',message:{
    id:207,peerId:client.peer,date:968,message:'corrected',editDate:2000}});
  const rows = (await open(chat)).rows;
  assert.equal(rows.at(-2).Text,'corrected');
  assert.equal(model.list().rows[0].Text,'Mia: Body 69');
  assert.equal(client.calls.length,2);
  await open('');
  client.listener()({className:'UpdateDeleteChannelMessages',channelId:client.peer.channelId,messages:[207]});
  client.rows.splice(-2,1);
  await flush();
  assert.equal(client.calls.length,3);
  assert.equal(client.calls.at(-1)[0],'dialogs');
  assert.equal((await open(chat)).rows.at(-2).MessageId,204);
  assert.equal(client.calls.length,4);
});

test('an arrival during markAsRead stays unread and a short step forward uses the cache', async t => {
  const {client,model,feed,open,incoming} = await live(t);
  let ack;
  client.markAsRead = () => new Promise(resolve=>{ack=resolve;});
  const read = feed.read(chat,210);
  await open(chat,210);
  incoming(211);
  ack();
  await read;
  assert.equal(model.list().rows[0].UnreadCount,1);
  feed.request({ChatId:chat,Command:'sync_view',SyncView:10,MessageId:210,Index:1});
  await settle();
  assert.equal(model.window(chat).rows.at(-1).MessageId,211);
  assert.equal(client.calls.length,2);
});

test('cached tails survive switching peers; client replacement discards them', async () => {
  let client = makeClient();
  const model = Model.create(), user = 'u:'+client.peer.channelId;
  const feed = Telegram.create(()=>client,model,()=>{},assert.fail);
  client.getMessages = async (peer,opts) => {
    client.calls.push(['messages',opts]);
    return [{id:3,message:peer.userId?'private':'group',date:2022}];
  };
  for (const id of [chat,user,chat,user]) {
    feed.request({ChatId:id,Command:'sync_view',MessageId:0});
    await settle();
    assert.equal(model.window(id).rows[0].Text,id===user?'private':'group');
  }
  assert.equal(client.calls.length,3);
  const old = client;
  client = makeClient();
  feed.request({ChatId:chat,Command:'sync_view',MessageId:0});
  await settle();
  assert.equal(old.listener(),undefined);
  assert.equal(client.calls.length,2);
  assert.equal(model.window(chat).rows.at(-1).MessageId,210);
  feed.close();
});

test('quote preview uses the loaded page, follows edits, and never fetches the parent', async t => {
  const {client,model,incoming,open} = await live(t);
  // 183 is in the 12-row phone tail, outside the watch's nine rows.
  client.rows.at(-1).replyTo = {replyToMsgId:183};
  const initial = await open(chat,0,true);
  const row = initial.rows.at(-1);
  assert.equal(row.ReplySender,'Mia');
  assert.equal(row.ReplyText,'Body 60');
  const calls = client.calls.length;
  incoming(211,{out:true,replyTo:{replyToMsgId:210}});
  incoming(212,{replyTo:{replyToMsgId:211}});
  await flush();
  const last = () => model.window(chat).rows.at(-1);
  assert.equal(last().ReplySender,'You');
  assert.equal(last().ReplyText,'Body 211');
  client.listener()({className:'UpdateEditChannelMessage',message:{
    id:211,peerId:client.peer,out:true,date:1211,message:'  New\n\ntext   here',editDate:1299}});
  await flush();
  assert.equal(last().ReplyText,'New text here');
  incoming(213,{replyTo:{replyToMsgId:5}});
  incoming(214,{replyTo:{replyToMsgId:211, replyToPeerId:{channelId:44}}});
  incoming(215,{replyTo:{replyToMsgId:211,quoteText:'selected\nwords'}});
  await flush();
  const rows = model.window(chat).rows.slice(-3);
  assert.deepEqual(rows.map(m => [m.ReplyTo,m.ReplySender,m.ReplyText]),
    [[5,'',''],[211,'',''],[211,'You','selected words']]);
  assert.equal(client.calls.length,calls);
});
