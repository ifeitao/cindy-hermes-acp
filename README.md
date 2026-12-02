# Hermes

Runs Cindy tasks on the Hermes Agent already installed on this computer. Tasks run inside
Hermes' default bot (profile `default`), with that bot's own models, memory, skills and
session history.

## Adding a second engine

Engines are declared in `ghost.json`, so adding one is a rebuild:

1. `node/slots.js` — add `{ id: '<slot>', index: <which bot> }` (0 is default);
2. copy `node/hermes-acp.js` and change the `runSlot(...)` argument to the new slot id;
3. `ghost.json` — add the entry to `node.entries` and a matching `harnesses` item.

Cindy asks you to confirm the new engine on install. `index` is positional, not a name: it
takes the N-th bot after sorting default first, then the rest by name, so adding or removing
bots shifts the binding. The settings page always shows the bot each slot is bound to.

## Models

Up to 200 are published, taken from that bot's own picker: the current model first, then
models from the same provider, then the rest.

They are **not read by default**. Reading starts one `hermes acp` process, which brings up
Hermes' gateway on this machine and leaves an empty session in that bot's history (Hermes has
no API to delete a session). Open the model picker once, or press "Refresh" in the settings
page; the result is cached for a week.

## What does not work

- **Remote and shared tasks** are refused on purpose: `hermes acp` cannot turn off Hermes'
  built-in file and shell tools for a single launch, so such a task would read and write the
  wrong computer.
- **Cindy's own system prompt** is not passed to a plugin engine; the task runs with Hermes'
  persona, memory and skills.
- **Live steering**: the adapter does not declare `steering`, so input queues until the turn
  ends.
- **Chat-channel permission gates** (group chats, guests): no `permissionGate`, so those
  turns do not run.
- **Plan mode**: Hermes only has ask / accept edits / don't ask.

## Model and reasoning effort

The engine uses the bot's own model from its `config.yaml`; change it with
`hermes -p default model`. Reasoning effort is switchable inside a task: Hermes publishes it
as `reasoning_effort`, this plugin renames it to `thought_level` for Cindy and translates the
choice back.

## Attribution

Unofficial community plugin; not affiliated with Nous Research. The name is used only to
identify the local CLI it drives; the icon is supplied by the author. See
[NOTICE.md](NOTICE.md) and [TRADEMARKS.md](TRADEMARKS.md).
