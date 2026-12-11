/**
 * Hermes 插件的电子脑（浏览器沙箱）。
 *
 * 主机显示引擎列表时只读自己记录的状态，不会调用插件，所以这里负责把
 * 「引擎是否可用、有哪些模型」发布出去。
 *
 * 模型清单默认不读取：探测要起一次 `hermes acp`，而它会在 gateway 没跑时自己拉起一个。
 * 只有用户主动要求（设置页的「重新探测」、打开模型选择器）才探测，结果缓存一周。
 *
 * 它不跑任务：任务由 ghost.json 里声明的 ACP 入口进程执行。
 */

var CHANNEL = 'hermes-acp';

// 只开 default bot 这个槽位；要加第二个引擎需要改声明并重新安装。
var DEFAULT_ENABLED = ['hermes'];
// 模型清单靠一次临时 ACP 会话取得，会在 bot 的 history 里留下一个空会话，
// 所以缓存一周，只有用户主动刷新才会提前重跑。
var MODEL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// 发布失败时的重试：插件刚更新或冷启动时 Node 工作进程可能还没就绪。
var PUBLISH_RETRIES = 4;
var PUBLISH_RETRY_DELAY_MS = 3000;

var LANG = (typeof navigator !== 'undefined' && navigator && navigator.language) || 'en';
var ZH = /^zh/i.test(String(LANG));

var TEXT = ZH
  ? {
      notInstalled: '本机没找到 hermes。先安装 Hermes Agent，并在终端跑一次 hermes --version 确认可用。',
      notRunnable: '找到了 hermes，但它无法运行（hermes --version 失败）。检查安装是否完整。',
      disabled: '未启用：在插件设置里勾选这个槽位后可用。',
      noProfile: function (index, total) {
        return '这个槽位要第 ' + index + ' 个 bot，但本机只有 ' + total + ' 个。';
      }
    }
  : {
      notInstalled:
        'hermes was not found on this computer. Install Hermes Agent, then run `hermes --version` once in a terminal.',
      notRunnable: 'hermes was found but cannot run (`hermes --version` failed). Check the installation.',
      disabled: 'Disabled: turn this slot on in the plugin settings.',
      noProfile: function (index, total) {
        return 'This engine needs bot #' + index + ' but this computer has ' + total + '.';
      }
    };

var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null;

var publishing = false;
var lastSignature = null;
// 最近一次探测到的槽位 id，用于识别 kv 里存的是不是上一套编号。
var declaredIds = [];

function truncate(text, limit) {
  var value = String(text || '');
  return value.length > limit ? value.slice(0, limit) : value;
}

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
  return fetch('/kv', { method: 'PUT', body: JSON.stringify(config) }).catch(function () {
    /* 缓存写失败不影响引擎本身 */
  });
}

function defaultEnabled() {
  var defaults = {};
  for (var i = 0; i < DEFAULT_ENABLED.length; i += 1) defaults[DEFAULT_ENABLED[i]] = true;
  return defaults;
}

/**
 * 槽位是否启用：从没存过就按默认；存过就按存的，缺的算关闭。
 * 如果存下来的键和现在的槽位 id 一个都对不上（槽位改过编号），按"没存过"处理，
 * 否则升级后会变成所有引擎都关闭。
 */
function enabledMap(config) {
  var stored = config && config.slots;
  if (!stored || typeof stored !== 'object') return defaultEnabled();

  var map = {};
  var overlap = 0;
  for (var key in stored) {
    if (!Object.prototype.hasOwnProperty.call(stored, key)) continue;
    map[key] = stored[key] === true;
    if (declaredIds.indexOf(key) >= 0) overlap += 1;
  }
  if (declaredIds.length && overlap === 0) return defaultEnabled();
  return map;
}

function modelsCache(config) {
  var cache = config && config.models;
  return cache && typeof cache === 'object' ? cache : {};
}

function cachedModels(cache, profile) {
  var entry = cache[profile];
  if (!entry || !Array.isArray(entry.models)) return null;
  if (typeof entry.at !== 'number' || Date.now() - entry.at > MODEL_TTL_MS) return null;
  return entry.models;
}

function summarize(cache) {
  var summary = {};
  for (var profile in cache) {
    if (!Object.prototype.hasOwnProperty.call(cache, profile)) continue;
    var entry = cache[profile];
    summary[profile] = {
      at: typeof entry.at === 'number' ? entry.at : 0,
      count: Array.isArray(entry.models) ? entry.models.length : 0,
      stale: typeof entry.at !== 'number' || Date.now() - entry.at > MODEL_TTL_MS
    };
  }
  return summary;
}

/**
 * /kv 是整份覆盖的，槽位改名或减槽位之后会留下用不到的键。
 * 这里把不再声明的槽位键、以及没有任何槽位引用的模型缓存清掉。
 */
function pruneConfig(config, profiles) {
  var changed = false;

  var stored = config.slots;
  if (stored && typeof stored === 'object') {
    var nextSlots = {};
    for (var key in stored) {
      if (!Object.prototype.hasOwnProperty.call(stored, key)) continue;
      if (declaredIds.indexOf(key) >= 0) nextSlots[key] = stored[key];
      else changed = true;
    }
    if (changed) config.slots = nextSlots;
  }

  var cache = modelsCache(config);
  var nextCache = {};
  var dropped = false;
  for (var profile in cache) {
    if (!Object.prototype.hasOwnProperty.call(cache, profile)) continue;
    if (profiles.indexOf(profile) >= 0) nextCache[profile] = cache[profile];
    else dropped = true;
  }
  if (dropped) {
    config.models = nextCache;
    changed = true;
  }

  return changed;
}

async function modelsFor(slot, cache, collected, allowProbe) {
  var hit = cachedModels(cache, slot.profile);
  if (hit) return hit;
  // 探测会启动 Hermes 的 gateway，所以只有用户主动要求时才做。
  if (!allowProbe) return null;

  var response;
  try {
    response = await cindy.node.request({
      method: 'hermes/models',
      params: { profile: slot.profile },
      timeoutMs: 100000
    });
  } catch (error) {
    return null;
  }
  if (!response || response.ok !== true || !response.result || response.result.ok !== true) return null;

  var models = Array.isArray(response.result.models) ? response.result.models : [];
  collected[slot.profile] = {
    at: Date.now(),
    current: String(response.result.current || ''),
    models: models
  };
  return models;
}

function entryFor(slot, probe) {
  if (!probe || probe.available !== true) {
    var reason = (probe && probe.reason) || 'not-installed';
    return {
      id: slot.id,
      available: false,
      reason: reason === 'not-runnable' ? 'not-runnable' : 'not-installed',
      message: reason === 'not-runnable' ? TEXT.notRunnable : TEXT.notInstalled
    };
  }

  if (!slot.profile) {
    var total = Array.isArray(probe.profiles) ? probe.profiles.length : 0;
    return {
      id: slot.id,
      available: false,
      reason: 'profile-missing',
      version: truncate(probe.version, 64),
      message: truncate(TEXT.noProfile(slot.index + 1, total), 200)
    };
  }

  return { id: slot.id, available: true, version: truncate(probe.version, 64) };
}

function describeState(declared, enabled, cache, status) {
  if (!channel) return;
  channel.postMessage({
    type: 'slots',
    payload: {
      lang: ZH ? 'zh' : 'en',
      slots: declared.map(function (slot) {
        return {
          id: slot.id,
          index: slot.index,
          profile: slot.profile,
          enabled: enabled[slot.id] === true
        };
      }),
      models: summarize(cache),
      publish: status
    }
  });
}

async function publishOnce(allowProbe) {
  var response;
  try {
    response = await cindy.node.request({ method: 'hermes/probe', timeoutMs: 40000 });
  } catch (error) {
    return { status: 'probe-failed' };
  }
  if (!response || response.ok !== true) return { status: 'probe-failed' };

  var probe = response.result || {};
  var declared = Array.isArray(probe.slots) ? probe.slots : [];
  if (!declared.length) return { status: 'no-slots' };

  declaredIds = declared.map(function (slot) {
    return slot.id;
  });

  var config = await readConfig();
  var enabled = enabledMap(config);
  var cache = modelsCache(config);
  var collected = {};

  // 先把开关状态回给设置页，模型探测可能要二十秒。
  describeState(declared, enabled, cache, 'working');

  var harnesses = [];
  // 探测本身成功、但回答说「找到了 hermes 却跑不起来」时，多半是冷启动撞上 CPU
  // 抢占（Cindy 升级、hermes 自更新），一次超时不代表装坏了，值得再试。
  var transient = false;
  for (var i = 0; i < declared.length; i += 1) {
    var slot = declared[i];

    // Cindy 的引擎列表来自 ghost.json 的声明，插件运行时删不掉已声明的引擎，
    // 只能标成不可用，所以未启用的槽位照样上报。
    if (!enabled[slot.id]) {
      harnesses.push({
        id: slot.id,
        available: false,
        reason: 'disabled',
        message: truncate(TEXT.disabled, 200)
      });
      continue;
    }

    var entry = entryFor(slot, probe);
    if (!entry.available && entry.reason === 'not-runnable') transient = true;
    if (entry.available) {
      var models = await modelsFor(slot, cache, collected, allowProbe);
      if (models && models.length) entry.models = models;
    }
    harnesses.push(entry);
  }

  var status = 'published';
  try {
    var put = await fetch('/harnesses', {
      method: 'PUT',
      body: JSON.stringify({ harnesses: harnesses })
    });
    // 旧版 Cindy 没有这个端点，请求会落到静态文件上。
    if (!put.ok) {
      if (put.status === 404 || put.status === 405 || put.status === 501) status = 'unsupported';
      else if (put.status === 403) status = 'not-enabled';
      else status = 'failed';
    }
  } catch (error) {
    status = 'failed';
  }

  // 写回前重读一次，避免盖掉设置页刚存的槽位开关。
  var latest = await readConfig();
  var profiles = declared
    .map(function (slot) {
      return slot.profile;
    })
    .filter(Boolean);
  var pruned = pruneConfig(latest, profiles);
  if (pruned || Object.keys(collected).length) {
    latest.models = Object.assign(modelsCache(latest), collected);
    await writeConfig(latest);
  }

  describeState(declared, enabled, modelsCache(await readConfig()), status);
  return { status: status, transient: transient };
}

/** 值得重试的两种结果：宿主通道断掉，和「hermes 在但跑不起来」的瞬时失败。 */
function retryable(result) {
  if (!result) return false;
  if (result.status === 'probe-failed') return true;
  // 旧版 Cindy 没有 /harnesses，重试也不会变好。
  return result.transient === true && result.status !== 'unsupported';
}

async function publish(allowProbe) {
  if (publishing) return { status: 'busy' };
  publishing = true;
  try {
    var result = await publishOnce(allowProbe === true);
    for (var attempt = 0; attempt < PUBLISH_RETRIES && retryable(result); attempt += 1) {
      await new Promise(function (resolve) {
        setTimeout(resolve, PUBLISH_RETRY_DELAY_MS);
      });
      result = await publishOnce(allowProbe === true);
    }
    return result;
  } finally {
    publishing = false;
    lastSignature = signature(await readConfig());
  }
}

// 启动只发布引擎与可用性，不探测模型（避免装完插件就拉起 Hermes gateway）。
publish(false);

/**
 * 设置页改动会通过 BroadcastChannel 通知，但频道不可用时不能就这么丢掉。
 * 每 20 秒对一次 /kv 的"签名"：启用的槽位或模型缓存变了就重新发布。
 */
function signature(config) {
  var enabled = enabledMap(config);
  var cache = modelsCache(config);
  var parts = [];
  for (var slotId in enabled) {
    if (Object.prototype.hasOwnProperty.call(enabled, slotId) && enabled[slotId]) parts.push('s:' + slotId);
  }
  for (var profile in cache) {
    if (!Object.prototype.hasOwnProperty.call(cache, profile)) continue;
    var entry = cache[profile];
    parts.push('m:' + profile + ':' + (entry && typeof entry.at === 'number' ? entry.at : 0));
  }
  return parts.sort().join('|');
}

setInterval(function () {
  if (publishing) return;
  readConfig().then(function (config) {
    var next = signature(config);
    if (lastSignature === null) {
      lastSignature = next;
      return;
    }
    if (next !== lastSignature) publish(true);
  });
}, 20000);

if (channel) {
  channel.onmessage = function (event) {
    var message = event.data || {};
    if (message.type === 'slots-request') publish(false);
    else if (message.type === 'settings-changed') publish(true);
  };
}

cindy.onHostMessage(function (message) {
  if (message && message.type === 'harnesses-refresh-requested') publish(true);
});
