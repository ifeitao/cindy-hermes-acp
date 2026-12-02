'use strict';

/**
 * 槽位表：插件声明几个引擎，每个引擎绑定本机 Hermes 的第几个 bot。
 *
 * 声明（ghost.json 的 harnesses 与这里的 id）在打包时就固定了，运行时改不了。
 * 当前只声明一个：第 1 个 bot，也就是 default profile —— 任何 Hermes 安装都有的那个。
 *
 * 要加第二个具名引擎，需要同时改三处再重新安装（安装时会重新确认「提供执行引擎」）：
 *   1. 这里加 { id, index }；
 *   2. 加一个入口文件 node/hermes-acp-<id>.js，内容只有 runSlot('<id>')；
 *   3. ghost.json 的 node.entries 与 harnesses 各加一项。
 */

module.exports = [
  { id: 'hermes', index: 0 },
];
