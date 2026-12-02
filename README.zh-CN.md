# Hermes

把本机已安装的 Hermes Agent 接入 Cindy，作为任务执行引擎。任务在 Hermes 的默认 bot
（profile `default`）里运行，用的是它自己的模型、记忆、skill 与会话历史。

## 加第二个引擎

引擎由 `ghost.json` 声明，所以加引擎等于重新打包：

1. `node/slots.js` 加 `{ id: '<槽位>', index: <第几个 bot> }`（0 是 default）；
2. 复制 `node/hermes-acp.js`，把 `runSlot(...)` 换成新槽位 id；
3. `ghost.json` 的 `node.entries` 和 `harnesses` 各加一项。

重新安装时 Cindy 会再确认一次「提供执行引擎」。`index` 是位置不是名字：按 default 优先、
其余按名字排序后取第 N 个，所以加减 bot 会让绑定漂移；设置页会显示每个槽位当前绑定的
真实 bot。

## 模型清单

最多发布 200 个，取自该 bot 自己的选择器：当前模型排最前，然后是同一 provider 的模型，
再是其余。

**默认不读取**——读取要起一次 `hermes acp`，会在本机启动 Hermes 的 gateway，并在该 bot
的历史里留下一个空会话（Hermes 没有删除会话的接口）。要看时打开一次模型选择器，或点
设置页的「重新探测」；结果缓存一周。

## 明确不支持

- **远程与分享任务**：`hermes acp` 无法为单次启动关掉自带的文件与命令工具，硬跑会在错的
  电脑上读写文件，所以直接拒绝启动。
- **Cindy 的系统提示词**：不会交给插件引擎，任务里生效的是 Hermes 的人格、记忆与 skill。
- **运行中插话**：Hermes 没有声明 `steering`，输入会排队到这一轮结束。
- **聊天渠道的权限闸**（群聊、访客）：没有声明 `permissionGate`，这类轮次不运行。
- **plan 模式**：Hermes 只有 ask / accept edits / don't ask 三种编辑策略。

## 模型与思考档位

默认用该 bot `config.yaml` 里的模型，改模型在终端跑 `hermes -p default model`。思考档位
可以在任务里切：Hermes 公布的名字是 `reasoning_effort`，插件会改名成 Cindy 认的
`thought_level`，并把选择翻译回去。

## 归属

非官方社区插件，与 Nous Research 无隶属关系；名称仅用于指代所驱动的本机命令行，图标由
作者提供。见 [NOTICE.md](NOTICE.md) 与 [TRADEMARKS.zh-CN.md](TRADEMARKS.zh-CN.md)。
