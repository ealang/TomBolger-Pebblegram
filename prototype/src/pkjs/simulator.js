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

// A repeatable long-message fixture with a distinctive end marker.
var notes = ['Field notes from our weekend trip'];
for (var n = 1; n <= 18; n++) {
  notes.push(n + '. At the edge of the lake we found a narrow path through the pines. ' +
    'From the ridge we could see the café, the ferry and the little red boat.');
}
notes.push('END 18 — Happy puppy, gyp.');
var journal = notes.join('\n\n');
var samples = ['Let’s take the early train.', 'Which platform?', 'Meet near the clock.',
  'I’ll bring the map.', 'The blue trail is open.', 'See you there!',
  'How was the trip?', 'I wrote down a few notes.'];

function create(publish, now, model) {
  var rows = seed.map(function(item, i) {
    var group = item[1].indexOf(': ') >= 0;
    return {id: (group ? 'g:' : 'u:') + (i + 1), title: item[0], preview: item[1],
      group: group, muted: i === 2, outgoing: i === 1 || i === 4, read: i === 1,
      time: now - (i + 1) * 180, lastId: 36, unread: item[2] || 0};
  });
  rows.forEach(publish);
  var next = 0;
  var last = now - 1;

  rows.forEach(function(row) {
    var sender = row.group ? row.preview.split(':')[0] : row.title;
    for (var i = 1; i <= 36; i++) {
      var text = i === 35 ? journal : '#' + i + ' ' + samples[(i - 1) % samples.length];
      if (i === 36) text = row.preview.replace(/^[^:]+: /, '');
      var out = i === 36 ? row.outgoing : i % 2 === 0;
      model.putMessage(row.id, {id:i, sender:out ? 'You' : sender, outgoing:out,
        read:i === 36 ? row.read : out, text:text, time:row.time - (36 - i) * 60});
    }
    model.putChat(row);
  });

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
      model.putMessage(id, {id:row.lastId, sender:row.group ? 'Mia' : row.title,
        text:row.preview.replace(/^[^:]+: /, ''), time:row.time});
      publish(row);
    }
  }

  return {
    incoming: incoming,
    read: function(id) {
      rows.forEach(function(row) {
        if (row.id === id) {
          row.unread = 0;
          model.putChat(row);
        }
      });
    },
    tick: function(time) {
      var i = [3, 1, 5, 0, 2, 4][next++ % 6];
      incoming(rows[i].id, 1, time);
    }
  };
}

module.exports = {create: create};
