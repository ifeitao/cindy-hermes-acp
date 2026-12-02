# Hermes

把本机安装的 Hermes Agent 作为任务执行引擎接入 Cindy。每个引擎对应一个 Hermes bot
（profile），用它自己的模型、记忆、skill 和会话历史运行。

## 新增一个 bot

三处机械修改，不涉及逻辑：

1. `node/slots.js` 加一行 `{ id: '<槽位>', profile: '<Hermes 里的 bot 名>' }`；
2. 复制 `node/hermes-acp-yumi.js` 为 `node/hermes-acp-<槽位>.js`，把 `runSlot(...)`
   的参数改成你的槽位 id；
3. `ghost.json` 里把该文件加进 `node.entries`，并在 `harnesses` 加一项指向它。

`main.js` 和 `node/worker.cjs` 都从 `node/slots.js` 读，别处不用动。重新安装插件后
新引擎才会出现在模型选择器里。

## 哪些引擎会出现

声明了 4 个槽位，每个在启动时绑定本机的第 N 个 bot（default 优先，其余按名字排序）。
默认只启用第一个，其余在插件设置页里勾选；设置页逐行显示每个槽位当前绑定的真实 bot。

因为绑定是按位置来的，**加减 bot 会让它漂移**。为了让它可见，非首个槽位发布的模型名
带 bot 前缀（`yumi · deepseek-v4.1-flash`），模型选择器里能看出每一行属于哪个 bot。

声明槽位要重新打包，但选择 bot 不用——同一个包在任何机器、任何 bot 名下都能用。

## 模型清单

启用的引擎最多发布 200 个模型，取自该 bot 自己的选择器：当前模型排最前，然后是同一
provider 的模型，再是其余。Cindy 的上限是 200，Hermes 一次会报六七百个。

清单靠在 ACP 里起一次临时会话读出，这会在该 bot 的历史里留下一个空会话（Hermes 没有
删除会话的接口），所以缓存一周；要提前刷新用设置页的「重新探测」。

## 明确不支持

- **远程任务与分享任务**：有意拒绝启动。`hermes acp` 无法为单次启动关掉 Hermes
  自带的文件与命令工具，硬跑会在错的电脑上读写文件。
- **Cindy 自己的系统提示词**不会交给插件引擎。任务里生效的是 Hermes 的人格、记忆和
  skill。
- **任务运行中插话**：Hermes 的 ACP 适配器没有声明 `steering`，输入会排队到这一轮结束。
- **聊天渠道的权限闸**（群聊、访客）：适配器没有声明 `permissionGate`，这类轮次不运行。
- **plan 模式**：Hermes 只有 ask / accept edits / don't ask 三种编辑策略。

## 模型与思考档位

引擎默认使用该 bot `config.yaml` 里的模型，改模型在终端跑 `hermes -p <profile> model`。
思考档位可以在任务里切换：Hermes 公布的名字是 `reasoning_effort`，本插件会改名成
Cindy 认的 `thought_level`，并把 Cindy 的选择翻译回去。

## 归属说明

非官方社区插件，与 Nous Research 无隶属关系。插件名称只用于指代它所驱动的本机命令行；
图标由插件作者提供。见 [NOTICE.md](NOTICE.md) 与 [TRADEMARKS.zh-CN.md](TRADEMARKS.zh-CN.md)。
