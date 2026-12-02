# Hermes

Runs Cindy tasks on the Hermes Agent installed on this computer. Each engine is one
Hermes bot (a `profile`), with its own model, memory, skills and session history.

## Adding a bot

Three mechanical edits, no logic changes:

1. `node/slots.js` — add `{ id: '<slot>', profile: '<hermes profile>' }`.
2. Copy `node/hermes-acp-yumi.js` to `node/hermes-acp-<slot>.js` and change the
   `runSlot(...)` argument to your slot id.
3. `ghost.json` — add the file to `node.entries` and add a `harnesses` item whose
   `entry` points at it.

`main.js` and `node/worker.cjs` both read `node/slots.js`, so nothing else needs
editing. Reinstall the plugin to make the new engine appear.

## Which engines are shown

Four slots are declared, and each one binds to the N-th bot on this computer at launch
time — the default profile first, then the rest by name. Only the first slot is enabled by
default; enable the others in the plugin's settings page, which lists every slot next to
the real bot it is currently bound to.

Because the binding is positional, it drifts when bots are added or removed. To keep that
visible, every slot after the first publishes its models with the bot name as a prefix
(`yumi · deepseek-v4.1-flash`), so the model picker shows which bot a row belongs to.

Declaring a slot in the manifest is a rebuild, but choosing a bot is not: the same package
works on any machine with any bot names.

## Models

An enabled engine publishes up to 200 models, taken from that bot's own picker: the
current model first, then models from the same provider, then the rest. Cindy's list
cap is 200 and Hermes reports six to seven hundred.

The list is read by starting one temporary ACP session, which leaves one empty session
in that bot's history (Hermes has no API to delete a session). It is therefore cached for
a week; use "重新探测 / Refresh" in the settings page to probe early.

## What does not work

- **Remote and shared tasks** are refused on purpose. `hermes acp` cannot turn off
  Hermes' built-in file and shell tools for a single launch, so such a task would read
  and write the wrong computer.
- **Cindy's own system prompt** is not passed to a plugin engine. A task runs with
  Hermes' persona, memory and skills.
- **Live steering** is not supported by Hermes' ACP adapter, so text typed while a turn
  is running is queued instead of injected.
- **Chat-channel permission gates** (group chats, guests) are not supported: the adapter
  does not declare `permissionGate`.
- **Plan mode** does not exist in Hermes; the three edit policies are ask / accept edits /
  don't ask.

## Model and reasoning effort

The engine uses the bot's own default model from its `config.yaml`. Change it in a
terminal with `hermes -p <profile> model`. Reasoning effort is switchable per task:
Hermes publishes it as `reasoning_effort`, this plugin renames it to `thought_level`
for Cindy and translates it back on the way in.

## Attribution

Unofficial community plugin; not affiliated with Nous Research. The plugin name is used only to
identify the local CLI it drives; the icon is supplied by the plugin author. See
[NOTICE.md](NOTICE.md) and [TRADEMARKS.md](TRADEMARKS.md).
