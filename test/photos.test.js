const test = require('node:test');
const assert = require('node:assert/strict');
const raw = require('node:fs').readFileSync('resources/images/menu_icon.png');
const Photos = require('../prototype/src/pkjs/photos');
const Radio = require('../prototype/src/pkjs/radio');
const image = require('../src/pkjs/pgjs/image');

const request = {id:1, token:'p:123', width:200, height:200, budget:24576, mono:false};
function fixture(download = async () => raw) {
  const packets = [];
  const radio = Radio.create((packet, ack, nack) => packets.push({packet, ack, nack}));
  const photos = Photos.create({image:download}, radio);
  function take(type, fail = false) {
    assert.equal(packets.length, 1);
    const job = packets.shift();
    assert.equal(job.packet.Type, type);
    if (fail) job.nack();
    else job.ack();
    return job.packet;
  }
  return {photos, packets, radio, take};
}

test('detail transfer uses one ACK at a time, yielding to voice and sync', async () => {
  const {photos, packets, radio, take} = fixture();
  await photos.open(request);
  const start = take('image_start');
  assert.equal(start.ImageSize, 20028);
  assert.equal(start.ImageWidth, 200);
  assert.equal(start.ImageHeight, 200);
  radio({Type:'sync'});
  radio({Type:'voice', LIVE_VOICE_EVENT:'text'});
  let bytes = [];
  while (bytes.length < start.ImageSize) {
    const chunk = take('image_chunk');
    assert.equal(chunk.Index, bytes.length);
    assert.equal(chunk.ImageTransferId, 1);
    assert.ok(chunk.ImageData.length > 0 && chunk.ImageData.length <= 1600);
    bytes.push(...chunk.ImageData);
    if (!chunk.Index) {
      take('voice');
      take('sync');
    }
  }
  assert.deepEqual(Uint8Array.from(bytes), image.detail(raw,200,200,24576,false));
  assert.equal(take('image_done').ImageTransferId, 1);
  assert.equal(packets.length, 0);
});

test('cancel drops delayed downloads, queued starts and the rest of in-flight images', async () => {
  let resolve;
  const {photos, packets, radio, take} = fixture(token => token === 'p:late'
    ? new Promise(r => { resolve = r; }) : Promise.resolve(raw));
  const late = photos.open({...request, token:'p:late'});
  await Promise.resolve();
  photos.cancel(1);
  resolve(raw);
  await late;
  assert.equal(packets.length, 0);
  radio({Type:'sync'});
  await photos.open({...request, id:2});
  photos.cancel(2);
  take('sync');
  assert.equal(packets.length, 0);
  await photos.open({...request, id:3});
  take('image_start');
  photos.cancel(3);
  take('image_chunk');
  assert.equal(packets.length, 0);
});

test('newer photo supersedes an older one, late cancels cannot stop it, logout drops queued packets', async () => {
  const {photos, packets, radio, take} = fixture();
  await photos.open(request);
  take('image_start');
  await photos.open({...request, id:2, token:'p:456'});
  photos.cancel(1);
  assert.equal(take('image_chunk').ImageTransferId, 1);
  assert.equal(take('image_start').ImageTransferId, 2);
  radio({Type:'sync'});
  take('image_chunk');
  photos.close();
  take('sync');
  assert.equal(packets.length, 0);
});

test('avatar, thumbnail and detail cache hits avoid another Telegram call; respect display and byte budget', async () => {
  let calls = 0;
  const {photos, take} = fixture(async () => { calls++; return raw; });
  for (let i = 0; i < 2; i++) {
    await photos.thumbnail('a:1', false, true);
    assert.ok(take('image').ImageData.length);
    await photos.thumbnail(request.token, false, true);
    assert.ok(take('image').ImageData.length);
    await photos.open({...request, id:i+1});
    photos.cancel(i+1);
    take('image_start');
  }
  await photos.thumbnail('a:1', false, false);
  assert.equal(take('image').ImageData, undefined);
  assert.equal(calls, 3);
  await photos.open({...request, id:3, mono:true, budget:2048});
  assert.ok(take('image_start').ImageSize <= 2048);
  const header = take('image_chunk').ImageData;
  assert.equal(header[2], 0);
  assert.equal(header[8], header[10]);
  assert.equal(calls, 4);
});

test('unavailable photos, invalid requests and failed chunks end without looping', async () => {
  const {photos, packets, take} = fixture(async token => {
    if (token === 'p:gone') throw Error('unavailable');
    return raw;
  });
  await photos.open({...request, token:'p:gone'});
  take('image_error');
  await photos.open({...request, id:2, budget:99999});
  take('image_error');
  await photos.open({...request, id:3});
  take('image_start');
  take('image_chunk', true);
  take('image_error', true);
  assert.equal(packets.length, 0);
});
