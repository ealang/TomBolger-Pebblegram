// One shared AppMessage outbox. A sync write keeps its own delivery callbacks;
// voice events retry with the same stream/serial, never replaying a send action.
exports.create = function(write) {
  var urgent = [], regular = [], busy = false;
  function pump() {
    if (busy) return;
    var job = urgent.shift() || regular.shift();
    if (!job) return;
    busy = true;
    function finish(cb) {
      if (cb) cb();
      busy = false;
      pump();
    }
    function attempt() {
      write(job.packet, function() { finish(job.ack); }, function() {
        if (--job.tries > 0) setTimeout(attempt, 250);
        else finish(job.nack);
      });
    }
    attempt();
  }
  return function(packet, ack, nack) {
    var voice = packet.LIVE_VOICE_EVENT;
    (voice ? urgent : regular).push({packet:packet, ack:ack, nack:nack, tries:voice ? 6 : 1});
    pump();
  };
};
