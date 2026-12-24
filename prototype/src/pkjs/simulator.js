// Deterministic, local-only stand-in for the dialog stream. No credentials,
// network or persisted data. Emit the same normalized rows as a live adapter.
var seed = [
  ['Workshop', 'Mia: First prototype is ready.', 3],
  ['Nora Chen', 'Meet by the station?'],
  ['Trail Club', 'Jay: Bring a light jacket.', 7],
  ['Dev Notes', 'All tests passed.'],
  ['Theo Reed', 'On my way.'],
  ['Cafe Crew', 'Sam: See you at eight.', 2],
  ['Lily Park', 'Thanks for the photos!'],
  ['Home', 'Leo: Picking up groceries.'],
  ['Garden', 'Ari: The seeds arrived.', 1],
  ['Max Wells', 'I sent the sketch.'],
  ['Game Night', 'Kim: One more round?'],
  ['Ava Lee', 'That works for me.'],
  ['Sailing', 'Eli: Wind looks good.'],
  ['Reading List', 'Jo: New chapter today.'],
  ['Oliver Fox', 'Found the missing piece!'],
  ['Studio', 'Sky: Printing now.', 4],
  ['June West', 'See you soon.'],
  ['Ride Club', 'Ivy: Sunday morning?'],
  ['Finn Lane', 'Can we try tomorrow?'],
  ['Travel', 'Rio: Tickets booked.']
];

function create(publish, now) {
  var rows = seed.map(function(item, i) {
    var group = item[1].indexOf(': ') >= 0;
    return {id: (group ? 'g:' : 'u:') + (i + 1), title: item[0], preview: item[1],
      group: group, muted: i === 2, outgoing: i === 1 || i === 4, read: i === 1,
      time: now - (i + 1) * 180, lastId: 1, unread: item[2] || 0};
  });
  rows.forEach(publish);
  var next = 0;
  var last = now - 1;

  function incoming(id, count, time) {
    var row = rows.filter(function(r) { return r.id === id; })[0];
    if (!row) return;
    row.outgoing = row.read = false;
    row.time = Math.max(last + 1, time);
    last = row.time;
    for (var i = 1; i <= count; i++) {
      row.unread++;
      row.lastId++;
      var label = count === 1 ? 'Hello!' : 'Burst ' + i + '/' + count;
      row.preview = (row.group ? 'Mia: ' : '') + label + ' #' + row.lastId;
      publish(row);
    }
  }

  return {
    incoming: incoming,
    tick: function(time) {
      var i = [3, 1, 5, 0, 2, 4][next++ % 6];
      incoming(rows[i].id, 1, time);
    }
  };
}

module.exports = {create: create};
