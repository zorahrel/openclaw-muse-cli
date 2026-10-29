import { strict as assert } from "node:assert";
import { buildMuseCliBackend, MUSE_EXEC_BASE_ARGS } from "../lib.js";

// I turni DEVONO poter eseguire (parità claude-cli): vietati i flag che
// spengono shell/scrittura (regressione NOSHELL del 06/10).
assert.ok(!MUSE_EXEC_BASE_ARGS.includes("--disable-shell"), "shell nativa accesa");
assert.ok(!MUSE_EXEC_BASE_ARGS.includes("--disable-write"), "scrittura nativa accesa");
// Run non interattivo: senza --disable-approval gli hang headless tornano.
assert.ok(MUSE_EXEC_BASE_ARGS.includes("--disable-approval"), "approval spenta");
assert.ok(MUSE_EXEC_BASE_ARGS.includes("--disable-sandbox"), "sandbox spenta (loopback+rete)");
assert.ok(MUSE_EXEC_BASE_ARGS.includes("--json"), "output json");
assert.equal(MUSE_EXEC_BASE_ARGS[0], "exec");
// Builder unico (index.ts + setup-api.ts): id, comando, niente flag off.
const backend = buildMuseCliBackend({});
assert.equal(backend.id, "muse-cli");
assert.equal(backend.config.command, "muse");
assert.ok(!backend.config.args.includes("--disable-shell"), "args senza disable-shell");
assert.ok(!backend.config.args.includes("--disable-write"), "args senza disable-write");
assert.ok(backend.config.resumeArgs.includes("--session-id"), "resume con session-id");
assert.equal(backend.bundleMcp, true);
assert.equal(backend.config.serialize, false);
assert.equal(backend.config.systemPromptWhen, "always");
assert.equal(backend.config.systemPromptFileArg, undefined);
for (const [thinkingLevel, native] of [["low", "low"], ["max", "max"], ["off", "minimal"]]) {
  assert.deepEqual(backend.resolveExecutionArgs({ baseArgs: ["exec"], thinkingLevel }), ["exec", "--reasoning-effort", native]);
}
const execution = backend.prepareExecution({ workspaceDir: process.cwd(), provider: "muse-cli", modelId: "muse-spark-1.3" });
assert.equal(typeof execution.execute, "function");
assert.equal(execution.env.PATH, undefined, "senza pathPrepend il PATH resta quello del gateway");
await execution.cleanup();
// I comandi di un turno Muse vedono gli stessi shim dell'exec del gateway (tools.exec.pathPrepend), davanti e una volta sola.
const shimmed = backend.prepareExecution({
  workspaceDir: process.cwd(), provider: "muse-cli", modelId: "muse-spark-1.3",
  config: { tools: { exec: { pathPrepend: ["/shims", "/usr/bin"] } } }, env: { PATH: "/usr/bin:/bin" },
});
assert.equal(shimmed.env.PATH, "/shims:/usr/bin:/bin");
assert.ok(shimmed.env.XDG_CONFIG_HOME, "config privata invariata");
await shimmed.cleanup();
console.log("backend-args: ok");
