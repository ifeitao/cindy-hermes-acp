'use strict';

/**
 * Hermes ACP 引擎入口的公共实现。
 *
 * Cindy 以「原样 stdio」模式启动本入口，stdin/stdout 上跑的是 ACP JSON-RPC
 * （一行一条）。本入口负责：找到 hermes、用固定参数启动它、把字节转发过去，
 * 并把 Hermes 的思考档位配置项 `reasoning_effort` 改名成 Cindy 认的 `thought_level`。
 * 日志一律写 stderr —— stdout 上的任何多余字节都会破坏协议。
 */

const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const fs = require('node:fs');
const path = require('node:path');

const slots = require('./slots.js');

// profile 名只允许 Hermes 自己接受的形态，避免拼出意外的命令行参数。
const PROFILE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

const EXIT_UNSUPPORTED = 78;

// Hermes 用 reasoning_effort 这个名字公布思考档位；它的取值就是 Cindy 的档位 id
// （minimal/low/medium/high/xhigh/max），只有 id 对不上。两边都改名，任何一侧
// 认 category 或认 id 都能对上。
const REASONING_FROM_AGENT = 'reasoning_effort';
const REASONING_TO_AGENT = 'thought_level';

function log(message) {
  process.stderr.write(`[hermes-acp] ${message}\n`);
}

function isExecutableFile(candidate) {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * 依次尝试：显式环境变量、用户级安装、Hermes 自己的启动器、PATH。
 * 不依赖 PATH 是否包含 ~/.local/bin，那在 GUI 应用里经常不成立。
 */
function resolveHermes() {
  const candidates = [];
  if (process.env.HERMES_BIN) candidates.push(process.env.HERMES_BIN);

  const home = process.env.HOME || '';
  if (home) {
    candidates.push(path.join(home, '.local', 'bin', 'hermes'));
    candidates.push(path.join(home, '.hermes', 'hermes-agent', '.hermes', 'bin', 'hermes'));
  }

  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir, 'hermes'));
  }

  for (const candidate of candidates) {
    if (candidate && isExecutableFile(candidate)) return candidate;
  }
  return null;
}

/** 本机有哪些 bot：default 恒在，其余是 ~/.hermes/profiles 下的目录，按名字排序。 */
function listProfiles() {
  const profiles = ['default'];
  const home = process.env.HOME || '';
  if (!home) return profiles;
  const root = path.join(home, '.hermes', 'profiles');
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return profiles;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    if (!profiles.includes(entry.name)) profiles.push(entry.name);
  }
  return profiles.sort((a, b) => (a === 'default' ? -1 : b === 'default' ? 1 : a.localeCompare(b)));
}

/** 第 index 个 bot；不存在时返回 null。 */
function resolveProfileAt(index) {
  const profiles = listProfiles();
  return profiles[index] || null;
}

/**
 * 同账号远程任务／跨账号分享任务要求入口关掉 Agent 自带的文件与命令工具，
 * 只在这一次启动生效。`hermes acp` 没有这个开关，做到就会在错的电脑上读写文件，
 * 所以按协议直接拒绝启动，而不是带着自带工具继续跑。
 */
function unsupportedMode(argv) {
  if (argv.includes('--cindy-remote-workspace')) return 'remote-workspace';
  if (argv.includes('--cindy-guest-workspace')) return 'guest-workspace';
  return '';
}

/** Hermes → Cindy：把档位配置项改名。返回是否改动过。 */
function rewriteFromAgent(message) {
  let changed = false;
  const rename = (options) => {
    if (!Array.isArray(options)) return;
    for (const option of options) {
      if (option && option.id === REASONING_FROM_AGENT) {
        option.id = REASONING_TO_AGENT;
        changed = true;
      }
    }
  };

  if (message.result) rename(message.result.configOptions);
  if (message.params && message.params.update) rename(message.params.update.configOptions);
  return changed;
}

/** Cindy → Hermes：把档位改名改回去，否则 Hermes 会当成未知配置项丢掉。 */
function rewriteToAgent(message) {
  if (message.method !== 'session/set_config_option' || !message.params) return false;

  let changed = false;
  for (const key of ['configId', 'config_id']) {
    if (message.params[key] === REASONING_TO_AGENT) {
      message.params[key] = REASONING_FROM_AGENT;
      changed = true;
    }
  }
  return changed;
}

/**
 * 按行切分，只在需要时解析并改写；其余行原样转发，避免无谓的重新序列化。
 */
function createLineRewriter(direction, write) {
  const decoder = new StringDecoder('utf8');
  let pending = '';

  return {
    push(chunk) {
      pending += typeof chunk === 'string' ? chunk : decoder.write(chunk);
      let index;
      while ((index = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, index);
        pending = pending.slice(index + 1);
        write(this.rewrite(line) + '\n');
      }
    },
    rewrite(line) {
      if (!line.includes(REASONING_FROM_AGENT) && !line.includes(REASONING_TO_AGENT)) return line;

      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return line;
      }
      if (!message || typeof message !== 'object') return line;

      const changed = direction === 'fromAgent' ? rewriteFromAgent(message) : rewriteToAgent(message);
      if (!changed) return line;
      try {
        return JSON.stringify(message);
      } catch {
        return line;
      }
    },
    flush() {
      // 对方结束时最后一行可能没有换行符，仍要按行改写后交出去。
      if (!pending) return;
      const line = pending;
      pending = '';
      write(this.rewrite(line) + (line.endsWith('\n') ? '' : '\n'));
    },
  };
}

function spawnAgent(profile) {
  const binary = resolveHermes();
  if (!binary) {
    log('hermes not found. Install it, or run `hermes --version` once in a terminal to confirm it is on PATH.');
    return null;
  }
  return spawn(binary, ['-p', profile, 'acp'], { stdio: ['pipe', 'pipe', 'inherit'], env: process.env });
}

function run(profile) {
  if (!PROFILE_PATTERN.test(profile)) {
    log(`invalid profile name: ${profile}`);
    process.exit(EXIT_UNSUPPORTED);
  }

  const mode = unsupportedMode(process.argv.slice(2));
  if (mode) {
    log(
      `${mode} is not supported: this plugin cannot disable Hermes' built-in file and shell tools ` +
        `for a single launch, so the agent would read and write the wrong computer.`,
    );
    process.exit(EXIT_UNSUPPORTED);
  }

  const child = spawnAgent(profile);
  if (!child) process.exit(EXIT_UNSUPPORTED);

  child.on('error', (error) => {
    log(`failed to start hermes: ${error && error.message ? error.message : String(error)}`);
    process.exit(1);
  });

  const toAgent = createLineRewriter('toAgent', (text) => child.stdin.write(text));
  const toCindy = createLineRewriter('fromAgent', (text) => process.stdout.write(text));

  process.stdin.on('data', (chunk) => toAgent.push(chunk));
  child.stdout.on('data', (chunk) => toCindy.push(chunk));

  // 退出前要让 stdout 缓冲区排空，否则最后一条响应或错误会丢。
  // 'close' 在 stdio 全部关闭之后才触发，正好可以当作"已经转发完"。
  child.on('close', (code, signal) => {
    toCindy.flush();
    toAgent.flush();
    if (signal) {
      log(`hermes exited on ${signal}`);
      process.exit(1);
    }
    process.exit(typeof code === 'number' ? code : 1);
  });

  // 输入结束只关 stdin，让 Hermes 自己收尾；Cindy 结束进程时再整体终止。
  process.stdin.on('end', () => {
    try {
      child.stdin.end();
    } catch {
      /* 已经关闭 */
    }
  });

  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    process.on(signal, () => {
      try {
        child.kill('SIGTERM');
      } catch {
        /* 已经退出 */
      }
    });
  }
}

/** 按 slots.js 里的槽位 id 启动；入口文件只写这一句。 */
function runSlot(slotId) {
  const slot = slots.find((item) => item.id === slotId);
  if (!slot) {
    log(`unknown slot: ${slotId}`);
    process.exit(EXIT_UNSUPPORTED);
  }
  const profiles = listProfiles();
  const profile = profiles[slot.index];
  if (!profile) {
    log(
      `slot ${slotId} needs bot #${slot.index + 1}, but this computer has ${profiles.length}: ` +
        `${profiles.join(', ')}`,
    );
    process.exit(EXIT_UNSUPPORTED);
  }
  run(profile);
}

module.exports = { run, runSlot, resolveHermes, listProfiles, resolveProfileAt };
