// Session-local caches hold only watch-ready bytes. Never persist private
// pictures or let a previous account publish into the next one.
var CHUNK = 1600;

function cache(capacity) {
  var entries = [];
  return function(key, build) {
    var i = entries.findIndex(function(e) { return e.key === key; });
    if (i >= 0) {
      var hit = entries.splice(i, 1)[0];
      entries.push(hit);
      return Promise.resolve(hit.bytes);
    }
    return Promise.resolve().then(build).then(function(bytes) {
      if (bytes) {
        entries.push({key:key, bytes:bytes});
        if (entries.length > capacity) entries.shift();
      }
      return bytes;
    });
  };
}

exports.create = function(feed, radio) {
  var thumbs = cache(64), details = cache(4);
  var active = null, closed = false;
  function alive() { return !closed; }

  function thumbnail(token, mono, showAvatars) {
    var avatar = token[0] === 'a';
    var packet = {Type:'image', ImageToken:token};
    if (avatar && !showAvatars) return radio(packet, null, null, alive);
    return thumbs([token,mono].join('/'), function() {
      return feed.image(token).then(function(raw) {
        if (closed || !raw || !raw.length) return;
        return require('../../../src/pkjs/pgjs/image').thumbnail(raw, avatar, mono);
      });
    }).then(function(bytes) {
      if (bytes) packet.ImageData = Array.prototype.slice.call(bytes);
    }).catch(function() { /* retain initials or text */ })
      .then(function() { if (!closed) radio(packet, null, null, alive); });
  }

  function open(r) {
    active = r;
    function current() { return active === r && !closed; }
    function end() { if (current()) active = null; }
    function send(packet, next) {
      if (!current()) return;
      packet.ImageTransferId = r.id;
      radio(packet, next, failed, current);
    }
    function failed() {
      if (current()) radio({Type:'image_error', ImageTransferId:r.id}, end, end, current);
    }
    if (!r.id || !/^p:/.test(r.token) || !(r.width > 0 && r.width <= 255 &&
        r.height > 0 && r.height <= 255 && r.budget >= 128 && r.budget <= 24576)) return failed();

    var key = [r.token,r.width,r.height,r.budget,r.mono].join('/');
    return details(key, function() {
      if (!current()) return;
      return feed.image(r.token, r).then(function(raw) {
        if (!current()) return;
        return require('../../../src/pkjs/pgjs/image').detail(raw,r.width,r.height,r.budget,r.mono);
      });
    }).then(function(bytes) {
      if (!current()) return;
      var offset = 0;
      function next() {
        if (!current()) return;
        if (offset === bytes.length) return send({Type:'image_done'}, end);
        var start = offset;
        offset = Math.min(bytes.length, offset + CHUNK);
        send({Type:'image_chunk', Index:start,
          ImageData:Array.prototype.slice.call(bytes.subarray(start, offset))}, next);
      }
      send({Type:'image_start', ImageWidth:bytes[8], ImageHeight:bytes[10], ImageSize:bytes.length}, next);
    }).catch(failed);
  }

  return {thumbnail:thumbnail, open:open,
    cancel:function(id) { if (active && active.id === id) active = null; },
    close:function() { closed = true; active = null; }};
};
