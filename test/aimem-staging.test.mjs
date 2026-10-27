import { strict as assert } from "node:assert";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stageMuseConfig } from "../execution.mjs";

// I turni OpenClaw su Muse non devono ereditare hook e MCP di ai-memory:
// li gestisce il plugin del gateway, che esclude gruppi ed estranei.
const root = mkdtempSync(join(tmpdir(), "muse-aimem-test-"));
const real = join(root, "real");
mkdirSync(real);
const aim = (ev) => ({ type: "command", command: `/x/.local/bin/ai-memory --data-dir '/x' hook --event ${ev} --agent muse` });
const guard = { type: "command", command: "/x/offload-guard.sh", timeout: 5 };
writeFileSync(join(real, "settings.json"), JSON.stringify({
  schema_version: 1,
  mcpServers: { "ai-memory": { command: "ai-memory" }, gateway: { command: "gw" } },
  hooks: {
    PreToolUse: [{ matcher: "bash", hooks: [guard] }, { matcher: "", hooks: [aim("pre-tool-use")] }],
    UserPromptSubmit: [{ matcher: "", hooks: [aim("user-prompt-submit")] }],
  },
}));
const staged = stageMuseConfig(real);
const s = JSON.parse(readFileSync(join(staged.stagedXdg, "muse", "settings.json"), "utf8"));
assert.equal(s.schema_version, 1);
assert.deepEqual(Object.keys(s.mcpServers), ["gateway"], "MCP ai-memory tolto, gli altri restano");
assert.deepEqual(Object.keys(s.hooks), ["PreToolUse"], "evento con solo ai-memory sparisce");
assert.deepEqual(s.hooks.PreToolUse, [{ matcher: "bash", hooks: [guard] }], "hook non ai-memory intatti");
assert.ok(!JSON.stringify(s).includes("hook --event"), "nessun hook ai-memory nello staging");
const orig = JSON.parse(readFileSync(join(real, "settings.json"), "utf8"));
assert.ok(orig.mcpServers["ai-memory"] && orig.hooks.UserPromptSubmit, "la config vera di Muse non si tocca");
await staged.cleanup();
rmSync(root, { recursive: true, force: true });
console.log("aimem-staging ok");
