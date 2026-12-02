'use strict';

// 槽位 hermes：本机 Hermes 的第 1 个 bot（default profile）。
// 序号解析在 node/hermes-acp-core.js 里，槽位表见 node/slots.js。
require('./hermes-acp-core.js').runSlot('hermes');
