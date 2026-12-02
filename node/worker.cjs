'use strict';

/**
 * Hermes 插件的 Node 工作进程。
 *
 * 两个方法：
 *   hermes/probe   本机 Hermes 是否可用、版本、有哪些 bot，以及每个槽位当前绑定到哪个 bot。
 *   hermes/models  某个 bot 的模型清单（起一次临时 ACP 会话读它的 model 配置项）。
 *
 * 它不执行任何用户输入；profile 只来自 slots.js 的序号解析。
 */

const readline = require('node:readline');
const { spawn, execFileSync } = require('node:child_process');
const path = require('node:path');

const { resolveHermes, listProfiles, resolveProfileAt } = require('./hermes-acp-core.js');
const slots = require('./slots.js');

const PROBE_TIMEOUT_MS = 20000;
// 读模型要起一次 hermes acp 并做 session/new，实测 5–25 秒。
const MODEL_TIMEOUT_MS = 75000;
// Cindy 的模型列表上限。
const MAX_MODELS = 200;

const PROFILE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function reply(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function hermesVersion(binary) {
  try {
    const output = execFileSync(binary, ['--version'], {
      timeout: PROBE_TIMEOUT_MS,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const match = /v(\d+\.\d+\.\d+)/.exec(output) || /(\d+\.\d+\.\d+)/.exec(output);
    return match ? match[1] : '';
  } catch {
    return '';
  }
}

/** 槽位与它当前绑定的 bot；没有对应 bot 的槽位 profile 为 null。 */
function declaredSlots() {
  return slots.map((slot) => ({
    id: slot.id,
    index: slot.index,
    profile: resolveProfileAt(slot.index),
  }));
}

function probe() {
  const declared = declaredSlots();
  const profiles = listProfiles();

  const binary = resolveHermes();
  if (!binary) {
    return { available: false, reason: 'not-installed', version: '', profiles, slots: declared };
  }
  const version = hermesVersion(binary);
  if (!version) {
    return { available: false, reason: 'not-runnable', version: '', profiles, slots: declared };
  }
  return { available: true, version, profiles, slots: declared };
}

/** `custom:opencode-go:xxx` → `custom:opencode-go:`，用来把同 provider 的模型排在一起。 */
function providerPrefix(modelId) {
  const index = String(modelId).lastIndexOf(':');
  return index > 0 ? String(modelId).slice(0, index + 1) : '';
}

/**
 * 当前模型优先，然后同一 provider 的模型，最后是其余；去重后截到 MAX_MODELS。
 * Cindy 的列表上限是 200，Hermes 一次能报六七百个。
 */
function capModels(current, options) {
  const seen = new Set();
  const out = [];
  const currentPrefix = current ? providerPrefix(current) : '';
  const currentGroup = [];
  const sameGroup = [];
  const rest = [];

  for (const option of options) {
    if (!option || typeof option.value !== 'string') continue;
    const item = {
      id: option.value,
      name: String(option.name || option.value).slice(0, 200),
    };
    if (option.value === current) currentGroup.push(item);
    else if (currentPrefix && providerPrefix(option.value) === currentPrefix) sameGroup.push(item);
    else rest.push(item);
  }

  for (const item of [...currentGroup, ...sameGroup, ...rest]) {
    if (out.length >= MAX_MODELS) break;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

/**
 * 起一次临时 ACP 会话读模型清单。会话会留在该 bot 的 history 里（Hermes 没有删会话的接口），
 * 所以调用方要把它缓存住，不要频繁探测。
 */
function probeModels(profile) {
  return new Promise((resolve) => {
    const binary = resolveHermes();
    if (!binary) return resolve({ ok: false, reason: 'not-installed' });

    let child;
    try {
      child = spawn(binary, ['-p', profile, 'acp'], { stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      return resolve({ ok: false, reason: 'spawn-failed' });
    }

    let settled = false;
    let buffer = '';
    const timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }), MODEL_TIMEOUT_MS);

    function finish(result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill('SIGTERM');
      } catch {
        /* 已经退出 */
      }
      resolve(result);
    }

    function send(message) {
      try {
        child.stdin.write(JSON.stringify(message) + '\n');
      } catch {
        finish({ ok: false, reason: 'write-failed' });
      }
    }

    child.on('error', () => finish({ ok: false, reason: 'spawn-failed' }));
    child.on('exit', () => finish({ ok: false, reason: 'exited' }));

    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }

        if (message.id === 1 && message.result) {
          send({
            jsonrpc: '2.0',
            id: 2,
            method: 'session/new',
            params: { cwd: require('node:os').tmpdir(), mcpServers: [] },
          });
        } else if (message.id === 2) {
          if (!message.result) return finish({ ok: false, reason: 'session-failed' });
          const options = Array.isArray(message.result.configOptions) ? message.result.configOptions : [];
          const picker = options.find((option) => option && option.id === 'model');
          if (!picker) return finish({ ok: false, reason: 'no-model-picker' });
          const current = typeof picker.currentValue === 'string' ? picker.currentValue : '';
          finish({
            ok: true,
            current,
            models: capModels(current, Array.isArray(picker.options) ? picker.options : []),
          });
        }
      }
    });

    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: 1, clientCapabilities: {} },
    });
  });
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    reply({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }

  if (request.method === 'hermes/probe') {
    reply({ jsonrpc: '2.0', id: request.id, result: probe() });
    return;
  }

  if (request.method === 'hermes/models') {
    const profile = request.params && request.params.profile;
    if (typeof profile !== 'string' || !PROFILE_PATTERN.test(profile)) {
      reply({ jsonrpc: '2.0', id: request.id, error: { code: -32602, message: 'Invalid profile' } });
      return;
    }
    probeModels(profile).then((result) => {
      reply({ jsonrpc: '2.0', id: request.id, result });
    });
    return;
  }

  reply({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } });
});
