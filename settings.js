/**
 * Hermes 插件的设置区：显示引擎当前绑定的 bot、模型缓存状态，并提供一个手动刷新。
 *
 * 文案跟随宿主语言（英文 / 中文）。槽位表在 node/slots.js，这里不存副本：
 * 向 main.js（常驻）要一份当前状态；开关与模型缓存都在 /kv。
 */

var CHANNEL = 'hermes-acp';

var LANG = (typeof navigator !== 'undefined' && navigator && navigator.language) || 'en';
var ZH = /^zh/i.test(String(LANG));

var TEXT = ZH
  ? {
      intro:
        '引擎在 Hermes 自己的默认 bot（profile <code>default</code>）里运行任务，用它自己的模型、记忆、skill 与会话历史。' +
        '<br>模型清单默认不读取：读取会在本机启动 Hermes 的 gateway，所以只有点「重新探测」时才去取；' +
        '没读过时引擎照样可用，模型选择器里只显示「Default」。',
      slotTitle: function (id, profile) {
        return id + '  ·  Hermes bot：' + profile;
      },
      slotMissing: function (index, total) {
        return '第 ' + index + ' 个 bot 不存在（本机只有 ' + total + ' 个）';
      },
      slotMissingHint: '在 Hermes 里建一个 bot 之后，这一行会自动绑上',
      modelsUnknown: '模型清单：未读取（引擎仍可用，按 bot 的默认模型运行）',
      modelsKnown: function (count, when, stale) {
        return '模型清单：' + count + ' 个 · ' + when + (stale ? ' · 已过期' : '');
      },
      refresh: '重新探测',
      saving: '已保存，正在更新引擎列表…',
      saveFailed: '保存失败，请重试。',
      reading: '正在读取槽位…',
      probing: function (profile) {
        return '正在重新探测 ' + profile + ' 的模型，可能需要二十秒…';
      },
      probeFailed: '清除缓存失败，请重试。',
      working: '正在更新引擎列表…',
      published: '引擎列表已更新。',
      unsupported: '当前 Cindy 版本不支持插件引擎列表。',
      notEnabled: '本次安装没有启用引擎声明，请重新安装插件。',
      failed: '更新引擎列表失败，稍后会自动重试。',
      noChannel: '这个 Cindy 版本不支持与插件通讯，无法读取状态。',
      noState: '没有收到插件状态，确认插件已启用后重开设置页。'
    }
  : {
      intro:
        "Tasks run inside Hermes' own default bot (profile <code>default</code>), with its models, memory, skills and session history." +
        '<br>The model list is not read by default: reading it starts Hermes\' gateway on this computer, so it only happens when you press Refresh. ' +
        'Until then the engine still works and the model picker shows a single “Default”.',
      slotTitle: function (id, profile) {
        return id + '  ·  Hermes bot: ' + profile;
      },
      slotMissing: function (index, total) {
        return 'Bot #' + index + ' does not exist (this computer has ' + total + ')';
      },
      slotMissingHint: 'Create another bot in Hermes and this row binds automatically',
      modelsUnknown: 'Models: not read yet (the engine still runs with the bot’s default model)',
      modelsKnown: function (count, when, stale) {
        return 'Models: ' + count + ' · ' + when + (stale ? ' · expired' : '');
      },
      refresh: 'Refresh',
      saving: 'Saved, updating the engine list…',
      saveFailed: 'Could not save. Try again.',
      reading: 'Reading slots…',
      probing: function (profile) {
        return 'Reading models for ' + profile + ' — this can take twenty seconds…';
      },
      probeFailed: 'Could not clear the cache. Try again.',
      working: 'Updating the engine list…',
      published: 'Engine list updated.',
      unsupported: 'This Cindy version does not support plugin engine lists.',
      notEnabled: 'This install did not enable the engine declaration. Reinstall the plugin.',
      failed: 'Could not update the engine list; it will retry automatically.',
      noChannel: 'This Cindy version cannot talk to the plugin, so no state can be read.',
      noState: 'No state from the plugin. Make sure it is enabled, then reopen this page.'
    };

var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null;
var introEl = document.getElementById('intro');
var slotsEl = document.getElementById('slots');
var statusEl = document.getElementById('status');

var state = null;
var pendingSave = false;

introEl.innerHTML = TEXT.intro;

function readConfig() {
  return fetch('/kv')
    .then(function (response) {
      return response.ok ? response.json() : {};
    })
    .catch(function () {
      return {};
    });
}

function writeConfig(config) {
  return fetch('/kv', { method: 'PUT', body: JSON.stringify(config) });
}

function announce() {
  if (channel) channel.postMessage({ type: 'settings-changed' });
}

function formatTime(ms) {
  if (!ms) return '';
  var date = new Date(ms);
  var pad = function (value) {
    return value < 10 ? '0' + value : String(value);
  };
  return (date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

function modelLine(profile) {
  var info = profile && state && state.models ? state.models[profile] : null;
  if (!info || !info.count) return TEXT.modelsUnknown;
  return TEXT.modelsKnown(info.count, formatTime(info.at), info.stale);
}

function setStatus(text) {
  statusEl.textContent = text || '';
}

function render() {
  if (!state) {
    slotsEl.textContent = TEXT.reading;
    return;
  }

  var total = state.slots.length;
  slotsEl.textContent = '';

  state.slots.forEach(function (slot) {
    var row = document.createElement('div');
    row.style.cssText =
      'display:flex;align-items:flex-start;gap:10px;padding:10px 12px;border:1px solid var(--border-default,#e4e4e0);border-radius:8px';

    var box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = slot.enabled === true;
    box.style.cssText = 'margin:2px 0 0;flex:none';

    var text = document.createElement('div');
    text.style.cssText = 'display:flex;flex-direction:column;gap:2px;min-width:0;flex:1';

    var title = document.createElement('div');
    title.textContent = slot.profile
      ? TEXT.slotTitle(slot.id, slot.profile)
      : TEXT.slotTitle(slot.id, TEXT.slotMissing(slot.index + 1, total));

    var sub = document.createElement('div');
    sub.style.cssText = 'color:var(--text-secondary,#6b7280);font-size:12px';
    sub.textContent = slot.profile ? modelLine(slot.profile) : TEXT.slotMissingHint;

    text.appendChild(title);
    text.appendChild(sub);

    var refresh = document.createElement('button');
    refresh.type = 'button';
    refresh.textContent = TEXT.refresh;
    refresh.style.cssText =
      'flex:none;font:inherit;font-size:12px;padding:4px 10px;border-radius:6px;border:1px solid var(--border-default,#e4e4e0);background:transparent;color:inherit;cursor:pointer';

    if (!slot.profile) {
      box.disabled = true;
      box.checked = false;
      refresh.disabled = true;
      refresh.style.opacity = '0.5';
    } else {
      box.addEventListener('change', function () {
        slot.enabled = box.checked;
        saveSlots();
      });
      refresh.addEventListener('click', function () {
        refreshModels(slot.profile);
      });
    }

    row.appendChild(box);
    row.appendChild(text);
    row.appendChild(refresh);
    slotsEl.appendChild(row);
  });
}

function saveSlots() {
  if (pendingSave) return;
  pendingSave = true;
  readConfig()
    .then(function (config) {
      var map = {};
      state.slots.forEach(function (item) {
        map[item.id] = item.enabled === true;
      });
      config.slots = map;
      return writeConfig(config);
    })
    .then(function () {
      pendingSave = false;
      setStatus(TEXT.saving);
      announce();
    })
    .catch(function () {
      pendingSave = false;
      setStatus(TEXT.saveFailed);
    });
}

function refreshModels(profile) {
  setStatus(TEXT.probing(profile));
  readConfig()
    .then(function (config) {
      if (config.models && typeof config.models === 'object') delete config.models[profile];
      return writeConfig(config);
    })
    .then(function () {
      announce();
    })
    .catch(function () {
      setStatus(TEXT.probeFailed);
    });
}

function publishStatus(status) {
  if (status === 'working') return TEXT.working;
  if (status === 'published') return TEXT.published;
  if (status === 'unsupported') return TEXT.unsupported;
  if (status === 'not-enabled') return TEXT.notEnabled;
  if (status === 'failed' || status === 'probe-failed') return TEXT.failed;
  return '';
}

if (channel) {
  channel.onmessage = function (event) {
    var message = event.data || {};
    if (message.type !== 'slots' || !message.payload) return;
    state = message.payload;
    render();
    var text = publishStatus(state.publish);
    if (text) setStatus(text);
  };
  channel.postMessage({ type: 'slots-request' });
} else {
  setStatus(TEXT.noChannel);
  slotsEl.textContent = '';
}

// main.js 可能还在启动，没收到状态就多问几次。
var tries = 0;
var timer = setInterval(function () {
  tries += 1;
  if (state || !channel || tries > 6) {
    clearInterval(timer);
    if (!state && channel) setStatus(TEXT.noState);
    return;
  }
  channel.postMessage({ type: 'slots-request' });
}, 900);
