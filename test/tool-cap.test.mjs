import { strict as assert } from "node:assert";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeMuse, isNoNativeToolsRun, stageMuseConfig } from "../execution.mjs";
import { buildMuseCliBackend, MUSE_NO_NATIVE_TOOLS_ARGS } from "../lib.js";

// Il core ammette il tool cap esatto solo se il backend dichiara entrambi.
const backend = buildMuseCliBackend({});
assert.equal(backend.nativeToolMode, "selectable", "tool cap dichiarato");
assert.equal(backend.toolAvailabilityEnforcement, "execution-args", "tool cap applicato con gli argomenti");
assert.equal(typeof backend.resolveExecutionArgs, "function");

// Nessun limite: gli argomenti restano quelli di sempre, nessun flag di cap.
assert.deepEqual(backend.resolveExecutionArgs({ baseArgs: ["exec", "{prompt}"] }), ["exec", "{prompt}"]);
assert.equal(isNoNativeToolsRun(backend.resolveExecutionArgs({ baseArgs: ["exec"] })), false);

// Nessuno strumento nativo ammesso (come il cron di riflessione: exec, read, write
// arrivano dal ponte OpenClaw): preset empty e spegnimento degli altri, dopo la base.
const none = backend.resolveExecutionArgs({
  baseArgs: ["exec", "--json", "{prompt}"],
  thinkingLevel: "low",
  toolAvailability: { native: [], openClaw: ["exec", "read", "write", "skill_workshop"] },
});
assert.deepEqual(none.slice(0, 3), ["exec", "--json", "{prompt}"], "base invariata");
assert.deepEqual(none.slice(3, 5), ["--reasoning-effort", "low"], "effort invariato");
assert.deepEqual(none.slice(5), MUSE_NO_NATIVE_TOOLS_ARGS, "cap nativo completo");
for (const flag of ["--disable-shell", "--disable-write", "--disable-web-tools", "--disable-reminders", "--disable-request-user-input"]) {
  assert.ok(none.includes(flag), `flag ${flag}`);
}
assert.equal(isNoNativeToolsRun(none), true, "il preset riconosce il turno senza nativi");
assert.equal(isNoNativeToolsRun(["exec", "--preset", "native-basic"]), false);

// Strumenti nativi ammessi: Muse non ne sceglie un sottoinsieme, il turno non parte.
assert.equal(
  backend.resolveExecutionArgs({ baseArgs: ["exec", "{prompt}"], toolAvailability: { native: ["bash"], openClaw: [] } }),
  undefined,
  "sottoinsieme nativo rifiutato",
);

// Esecuzione vera (mock CLI): il turno senza nativi non vede i server MCP dell'utente,
// solo quelli del ponte OpenClaw; il turno normale li conserva; il file reale non cambia.
const root = mkdtempSync(join(tmpdir(), "muse-toolcap-test-"));
const real = join(root, "real");
mkdirSync(real);
const original = { schema_version: 1, mcpServers: { gateway: { command: "echo" } } };
writeFileSync(join(real, "settings.json"), JSON.stringify(original));
const bridge = join(root, "bridge.json");
writeFileSync(bridge, JSON.stringify({ mcpServers: { openclaw: { type: "http", url: "http://127.0.0.1:1/mcp" } } }));
const cli = join(root, "mock-cli.mjs");
writeFileSync(cli, `
  import { readFileSync } from "node:fs";
  import { join } from "node:path";
  const s = JSON.parse(readFileSync(join(process.env.XDG_CONFIG_HOME, "muse", "settings.json")));
  console.log(JSON.stringify({ payload_type: "run.terminal.completed", payload: { text: JSON.stringify({ servers: s.mcpServers, args: process.argv.slice(2) }) } }));
`);

async function runMock(extraArgs, withBridge) {
  const staged = stageMuseConfig(real);
  const env = { ...process.env, XDG_CONFIG_HOME: staged.stagedXdg };
  delete env.GEMINI_CLI_SYSTEM_SETTINGS_PATH;
  if (withBridge) env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = bridge;
  const rows = [];
  try {
    for await (const row of executeMuse({
      command: process.execPath,
      args: [cli, "USER", ...extraArgs],
      prompt: "USER",
      cwd: root,
      env,
      systemPrompt: "SYSTEM",
      useResume: false,
      modelId: "fixture",
    })) rows.push(row);
  } finally {
    await staged.cleanup();
  }
  return JSON.parse(rows[0].payload.text);
}

const restricted = await runMock(MUSE_NO_NATIVE_TOOLS_ARGS, true);
assert.deepEqual(Object.keys(restricted.servers), ["openclaw"], "solo il ponte OpenClaw");
assert.equal(restricted.servers.openclaw.type, "streamable-http");
assert.ok(restricted.args.includes("--preset") && restricted.args.includes("empty"), "preset arriva a muse");

const normal = await runMock([], true);
assert.ok("gateway" in normal.servers, "turno normale: server utente conservati");
assert.ok("openclaw" in normal.servers);

assert.deepEqual(JSON.parse(readFileSync(join(real, "settings.json"), "utf8")), original, "config reale intatta");
console.log("tool-cap: ok");
