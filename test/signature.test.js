const {test} = require('node:test');
const assert = require('node:assert/strict');
const {signedMessage, appearancePayload, config} = require('../src/pkjs/config');

test('new and existing installs use the default shown in settings', () => {
  const field = config.flatMap(section => section.items || []).find(item => item.messageKey === 'Signature');
  assert.equal(field.defaultValue, '[voice dictated]');
  assert.equal(signedMessage('Hello', null), 'Hello [voice dictated]');
  assert.equal(signedMessage('Hello', {Theme: 1}), 'Hello [voice dictated]');
});

test('custom and disabled signatures stay on the phone', () => {
  const settings = {Signature: '  — ⌚  '};
  assert.equal(signedMessage('Hello!  ', settings), 'Hello! — ⌚');
  assert.equal(appearancePayload(settings, {}), null);
  assert.equal(signedMessage('Hello', {Signature: ''}), 'Hello');
  assert.equal(signedMessage('Hello', {Signature: '  '}), 'Hello');
});

test('never truncate the message to fit a signature', () => {
  const text = 'a'.repeat(4094);
  assert.equal(signedMessage(text, {Signature: 'x'}), text + ' x');
  assert.equal(signedMessage(text, {Signature: 'xx'}), text);
});
