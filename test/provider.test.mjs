import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import {
  buildMuseCliBackend,
  buildMuseCliProvider,
  MUSE_CLI_MODEL_ID,
  MUSE_CLI_MODEL_REF,
  MUSE_CLI_PROVIDER_ID,
} from "../lib.js";

const manifest = JSON.parse(readFileSync(new URL("../openclaw.plugin.json", import.meta.url), "utf8"));
const backend = buildMuseCliBackend({});
const provider = buildMuseCliProvider();
const resolve = (modelId) => provider.resolveDynamicModel({ provider: MUSE_CLI_PROVIDER_ID, modelId });

// Un solo id per provider, backend e manifest: il prefisso del model-ref.
assert.equal(MUSE_CLI_PROVIDER_ID, "muse-cli");
assert.equal(provider.id, backend.id);
assert.equal(`${provider.id}/${MUSE_CLI_MODEL_ID}`, MUSE_CLI_MODEL_REF);
assert.equal(backend.liveTest.defaultModelRef, MUSE_CLI_MODEL_REF);
// Senza `providers` nel manifest il core non assegna il provider al plugin
// (models list vuoto). Con il provider ma senza modelProvider la compaction
// manuale ricade nel riassuntore generico e chiede una API key.
assert.deepEqual(manifest.providers, [MUSE_CLI_PROVIDER_ID]);
assert.ok(manifest.cliBackends.includes(MUSE_CLI_PROVIDER_ID));
assert.equal(backend.modelProvider, provider.id);
assert.equal(backend.ownsNativeCompaction, true);

// Il modello base si risolve: è quello che sessions_spawn valida.
const model = resolve(MUSE_CLI_MODEL_ID);
assert.equal(model.id, "muse-spark-1.3");
assert.equal(model.provider, "muse-cli");
assert.equal(model.reasoning, true);
assert.deepEqual(model.input, ["text", "image"]);
assert.deepEqual(manifest.modelCatalog.providers["muse-cli"].models.map((m) => m.id), [model.id]);
// Nessuna superficie HTTP: il turno lo esegue la CLI, mai una richiesta API.
assert.equal(model.baseUrl, "");

// Mai la variante -contributor (addestra sui prompt, dati NDA) né altri id.
for (const id of ["muse-spark-1.3-contributor", "MUSE-SPARK-1.3-CONTRIBUTOR", "muse-spark-1.3 ", "muse-spark-2", ""]) {
  assert.equal(resolve(id), undefined, `id "${id}" non deve risolversi`);
}
assert.ok(!JSON.stringify(manifest).includes("contributor"), "manifest senza contributor");

// Nessun catalogo che crei una voce models.providers implicita (servirebbe un
// baseUrl inventato) e nessun flusso di login: l'accesso è quello della CLI `muse`.
assert.deepEqual(provider.auth, []);
assert.equal(provider.catalog, undefined);
assert.equal(provider.staticCatalog, undefined);

// L'entry runtime deve registrare il provider insieme al backend: senza,
// sessions_spawn con model muse-cli/* torna "Unknown model". index.ts non e'
// importabile qui (l'SDK arriva dall'host), quindi si controlla la sorgente.
const entry = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
assert.match(entry, /api\.registerCliBackend\(buildMuseCliBackend\(/);
assert.match(entry, /api\.registerProvider\(buildMuseCliProvider\(\)\)/);
console.log("provider: ok");
