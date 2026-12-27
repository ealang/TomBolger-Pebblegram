// Clay settings. Only appearance settings need to go to the watch.
var DEFAULT_SIGNATURE = '[voice dictated]';

var APPEARANCE_KEYS = [
  'Theme', 'AccentColor', 'ChatBgColor', 'OutBubbleColor', 'BgPattern',
  'TextSize', 'TextBold', 'ShowPhotos', 'BigEmoji'
];

var config = [
  {
    type: 'section',
    items: [
      {type: 'heading', defaultValue: 'Telegram account'},
      {type: 'text', defaultValue: 'Log in or switch accounts.'},
      {type: 'button', id: 'telegramAccount', defaultValue: 'Telegram account settings'}
    ]
  },
  {
    type: 'section',
    items: [
      {type: 'heading', defaultValue: 'Messages'},
      {
        type: 'input',
        messageKey: 'Signature',
        label: 'Signature',
        description: 'Added to the end of messages and replies. Leave blank to turn it off.',
        defaultValue: DEFAULT_SIGNATURE,
        attributes: {autocapitalize: 'off', autocorrect: 'off'}
      }
    ]
  },
  {
    type: 'section',
    items: [
      {type: 'heading', defaultValue: 'Theme'},
      {
        type: 'radiogroup',
        messageKey: 'Theme',
        defaultValue: '0',
        options: [
          {label: 'Light', value: '0'},
          {label: 'Dark', value: '1'}
        ]
      }
    ]
  },
  {
    // Colour pickers only appear for colour watches.
    type: 'section',
    capabilities: ['COLOR'],
    items: [
      {type: 'heading', defaultValue: 'Colours'},
      {
        type: 'color',
        messageKey: 'AccentColor',
        label: 'Accent (header, links, selection)',
        defaultValue: '0055AA'
      },
      {
        type: 'color',
        messageKey: 'ChatBgColor',
        label: 'Chat background',
        defaultValue: '55AA55'
      },
      {
        type: 'color',
        messageKey: 'OutBubbleColor',
        label: 'Your message bubbles',
        defaultValue: 'AAFFAA'
      }
    ]
  },
  {
    type: 'section',
    items: [
      {type: 'heading', defaultValue: 'Chat'},
      {
        type: 'select',
        messageKey: 'BgPattern',
        label: 'Background pattern',
        defaultValue: '0',
        options: [
          {label: 'Doodles', value: '0'},
          {label: 'Doodles: Space', value: '5'},
          {label: 'Doodles: Pets', value: '6'},
          {label: 'Doodles: Food', value: '7'},
          {label: 'Doodles: Travel', value: '8'},
          {label: 'Doodles: Music & party', value: '9'},
          {label: 'Dots', value: '1'},
          {label: 'Diagonal lines', value: '2'},
          {label: 'Grid', value: '3'},
          {label: 'None', value: '4'}
        ]
      },
      {
        type: 'select',
        messageKey: 'TextSize',
        label: 'Message text size',
        defaultValue: '1',
        options: [
          {label: 'Small', value: '0'},
          {label: 'Medium', value: '1'},
          {label: 'Large', value: '2'},
          {label: 'Extra large', value: '3'}
        ]
      },
      {
        type: 'radiogroup',
        messageKey: 'TextBold',
        label: 'Message text style',
        defaultValue: '0',
        options: [
          {label: 'Regular', value: '0'},
          {label: 'Bold', value: '1'}
        ]
      },
      {type: 'toggle', messageKey: 'ShowPhotos', label: 'Show profile photos', defaultValue: true},
      {type: 'toggle', messageKey: 'BigEmoji', label: 'Big emoji messages', defaultValue: true}
    ]
  },
  {
    type: 'section',
    items: [
      {type: 'heading', defaultValue: 'Long voice messages (prototype)'},
      {
        type: 'text',
        defaultValue: 'On Pebble Time 2 and Round 2, Voice shows a live transcript from OpenAI, instead of Pebble dictation. It needs an OpenAI API key. ' +
          'The key is kept on this phone only. Leave the field blank to keep the saved key; enter "none" to remove it.'
      },
      {
        type: 'input',
        messageKey: 'OpenAiKey',
        label: 'OpenAI API key',
        defaultValue: '',
        attributes: {type: 'password', placeholder: 'not set', autocomplete: 'off'}
      },
      {
        type: 'input',
        messageKey: 'OpenAiModel',
        label: 'Transcription model',
        defaultValue: '',
        attributes: {placeholder: 'gpt-live-transcribe', autocapitalize: 'off', autocorrect: 'off'}
      }
    ]
  },
  {type: 'submit', defaultValue: 'Save'}
];

var MESSAGE_LIMIT = 4096;

// Prefer a word break, but make progress even for text without spaces.
// JS counts UTF-16 units, so don't cut an emoji's surrogate pair in half.
function messageParts(text, settings) {
  var parts = [];
  while (text.length > MESSAGE_LIMIT) {
    var cut = MESSAGE_LIMIT;
    while (cut > 0 && !/\s/.test(text[cut])) cut--;
    if (!cut) {
      cut = MESSAGE_LIMIT;
      if (/[\uD800-\uDBFF]/.test(text[cut - 1])) cut--;
    }
    parts.push(text.slice(0, cut).trim());
    text = text.slice(cut).replace(/^\s+/, '');
  }
  parts.push(signedMessage(text, settings));
  return parts;
}

function signedMessage(text, settings) {
  var signature = settings && settings.Signature;
  signature = typeof signature === 'string' ? signature.trim() : DEFAULT_SIGNATURE;
  if (!signature) return text;
  var signed = text.replace(/\s+$/, '') + ' ' + signature;
  // Never cut off the end of a dictation to fit the Telegram message limit.
  return signed.length <= MESSAGE_LIMIT ? signed : text;
}

function voiceKeyItem() {
  var found = null;
  config.forEach(function(section) {
    (section.items || []).forEach(function(item) {
      if (item.messageKey === 'OpenAiKey') {
        found = item;
      }
    });
  });
  return found;
}

// The page says whether a key is saved, and is never given the key.
function setVoiceKeySaved(saved) {
  voiceKeyItem().attributes.placeholder = saved ? 'saved - leave blank to keep' : 'not set';
}

// Clay keeps every answer in localStorage['clay-settings'] and puts it back in
// the page next time; the key must not ride along.
function forgetVoiceKey() {
  try {
    var saved = JSON.parse(localStorage.getItem('clay-settings'));
    if (saved && saved.OpenAiKey !== undefined) {
      delete saved.OpenAiKey;
      localStorage.setItem('clay-settings', JSON.stringify(saved));
    }
  } catch (e) {
    // nothing saved yet
  }
}

// Runs inside the settings page (Clay serialises it), so it cannot use
// anything from this file. The login page is told where to return to, so it can
// still close the page and hand its answer to the phone.
function pageScript() {
  var clay = this;
  clay.on(clay.EVENTS.AFTER_BUILD, function() {
    clay.getItemById('telegramAccount').on('click', function() {
      var url = clay.meta.userData.loginUrl;
      if (window.returnTo) {
        url += '&return_to=' + encodeURIComponent(window.returnTo);
      }
      window.location.href = url;
    });
  });
}

// The login page answers with JSON {mode: 'pgjs', ...}; anything else that
// closes the page came from Clay. Returns the login answer, or null.
function parseLoginResponse(response) {
  var data;
  try {
    data = JSON.parse(decodeURIComponent(response));
  } catch (e) {
    return null;
  }
  return data && data.mode === 'pgjs' ? data : null;
}

// Clay settings ({key: {value}} fresh from the page, {key: value} when saved)
// to a payload with one message key per setting; null when there is nothing.
function appearancePayload(settings, messageKeys) {
  var payload = {};
  var found = false;
  APPEARANCE_KEYS.forEach(function(name) {
    var value = settings && settings[name];
    if (value && typeof value === 'object') {
      value = value.value;
    }
    if (typeof value === 'boolean') {
      value = value ? 1 : 0;
    }
    value = value === undefined || value === null || value === '' ? NaN : Number(value);
    if (!isNaN(value)) {
      payload[messageKeys[name]] = Math.floor(value);
      found = true;
    }
  });
  if (!found) {
    return null;
  }
  payload[messageKeys.Type] = 'appearance';
  return payload;
}

module.exports = {
  config: config,
  signedMessage: signedMessage,
  messageParts: messageParts,
  pageScript: pageScript,
  setVoiceKeySaved: setVoiceKeySaved,
  forgetVoiceKey: forgetVoiceKey,
  parseLoginResponse: parseLoginResponse,
  appearancePayload: appearancePayload
};
