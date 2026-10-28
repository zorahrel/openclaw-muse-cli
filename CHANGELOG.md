# Changelog

## Unreleased

Muse as a sub-agent model. `sessions_spawn` with `model: "muse-cli/muse-spark-1.3"`,
or a spawn that relies on `agents.defaults.subagents.model`, was rejected with
"Unknown model ... no matching models.providers["muse-cli"].models[] entry": OpenClaw
validates the model ref against its catalog, and the manifest catalog of a plugin
loaded from a path is ignored.

- Register a `muse-cli` provider that resolves `muse-spark-1.3` only (never
  `-contributor`) and declare it in the manifest `providers`, so `models list`
  shows it too. No `models.providers` entry in `openclaw.json`, no API key.
- Set `modelProvider` on the backend. Manual compaction of a Muse session now
  answers that the backend owns compaction, instead of failing with
  "No API key found for provider muse-cli".
- Checked on OpenClaw 2026.9.5 and 2026.9.8, see [VALIDATION.md](VALIDATION.md).

Exact tool cap. A cron with `toolsAllow` (for example the nightly reflection,
`exec`, `read`, `write`) failed with "CLI backend muse-cli cannot enforce this
run's tool cap", because the backend did not declare exact tool availability.

- Declare `nativeToolMode: "selectable"` and `toolAvailabilityEnforcement:
  "execution-args"`, as claude-cli does. A run with no native tools gets
  `--preset empty` and the disable flags, and its user MCP servers are left out
  of the staged Muse config; only the OpenClaw bridge stays.
- A run that admits some native tools is refused by the core instead of getting
  more tools than allowed: Muse cannot pick a subset of its native tools.

## 0.7.0 — 2026-10-07

Muse turns now receive the full OpenClaw system prompt and fresh MCP capture
settings through the standard `prepareExecution.execute` SDK contract. The old
stdio proxy and static user-message prefix have been removed. No core patch is
required.

- Refresh role, extra memory files, system prompt and MCP settings on every turn,
  including native session resume.
- Preserve native authentication, trust and skills in private per-turn settings.
- Translate HTTP transport into Muse's `streamable-http` dialect after the host
  has issued the current capture grant.
- Normalize native terminal events to the SDK result contract. Non-zero exits
  fail; aborted children are terminated and awaited.
- Keep native shell and file tools enabled. Different sessions run concurrently;
  OpenClaw still serializes turns within one session.
- Declare the model's reasoning capabilities and forward explicit effort levels.
  Set per-model `params.thinking: "high"`; `off` maps to native `minimal` because
  Meta rejects `none`.
- Require OpenClaw 2026.9.5 and its supported Node.js versions. Publish a
  compiled JavaScript archive on GitHub Releases, replacing the unregistered
  npm package command. `npm pack` emits the runtime from TypeScript using
  Node.js's built-in type stripping, with no compiler dependency.

This fixes adapter integration, not the model's general reliability. A private
replay still produced a promise of later work at `max` without starting a task.
An explicit task used five tool calls and delivered a verified JSON artifact.
See [VALIDATION.md](VALIDATION.md) for the scope of the checks.
