import { existsSync, readFileSync } from "node:fs";
import { executeMuse, stageMuseConfig } from "./execution.mjs";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";

// Parser dei record terminali di `muse exec --json` (record grezzi di
// session-log). Solo record terminale: niente streaming dei delta.
export function parseMuseLine(line: string) {
  let rec: any;
  try {
    rec = JSON.parse(line);
  } catch {
    return null;
  }
  const streamId: unknown = rec?.stream?.id;
  const session = typeof streamId === "string" ? { sessionId: streamId } : null;
  const payloadType: unknown = rec?.payload_type;
  if (payloadType === "run.terminal.completed") {
    const text: unknown = rec?.payload?.text;
    return {
      kind: "result" as const,
      text: typeof text === "string" ? text : "",
      ...session,
    };
  }
  if (typeof payloadType === "string" && payloadType.startsWith("run.terminal.")) {
    const p = rec?.payload ?? {};
    return {
      kind: "result" as const,
      errorText: String(p.reason ?? p.text ?? payloadType),
      ...session,
    };
  }
  // Intenzione di chiamata tool: arriva quando il task parte (dopo il via
  // della policy), quindi il tool gira anche se la riga tool.result non
  // arriva mai (turno troncato o ucciso dopo l'esecuzione, esito in
  // background). Senza questo avvio il core conta zero chiamate e su un
  // terminale NO_REPLY fa ripartire il turno su un altro modello,
  // rieseguendo gli effetti collaterali (doppio WhatsApp il 26/10).
  // L'id e' lo stesso dell'esito (via il prefisso "tool:"), quindi il core
  // conta una chiamata sola. Solo l'avvio: l'esito resta di tool.result.
  if (payloadType === "task.lifecycle.side_effect_intent") {
    const ev = rec?.payload?.event;
    const operation: unknown = ev?.operation;
    const idem: unknown = ev?.idempotency_key;
    if (typeof operation === "string" && operation.startsWith("tool:") && typeof idem === "string" && idem.startsWith("tool:")) {
      const name = operation.slice("tool:".length);
      const toolCallId = idem.slice("tool:".length);
      if (name && toolCallId) return [{ kind: "toolStart" as const, toolCallId, name }];
    }
    return null;
  }
  // Chiamata tool già eseguita dal backend: una sola riga tool.result porta
  // sia l'avvio sia l'esito (lo stdout non lega call_id al task_id, quindi la
  // coppia condivide il call_id). Esecuzione mai ripetuta dall'host.
  if (payloadType === "tool.result") {
    const p = rec?.payload ?? {};
    const callId: unknown = p.call_id;
    if (typeof callId !== "string" || !callId) return null;
    const facts = p.correlation_facts;
    // Un bash andato in background (background_running) arriva senza correlation_facts: senza nome il core
    // chiama name.startsWith su undefined e il run muore (14 sottoagenti in 7 giorni, riprodotto il 23/10).
    const name: string = typeof facts?.tool_name === "string" && facts.tool_name ? facts.tool_name : "muse_tool";
    const outcome: unknown = facts?.outcome;
    const start = {
      kind: "toolStart" as const,
      toolCallId: callId,
      name,
    };
    const result = {
      kind: "toolResult" as const,
      toolCallId: callId,
      name,
      ...(outcome !== undefined && outcome !== "success" ? { isError: true } : {}),
      ...(typeof p.text === "string" ? { result: p.text } : {}),
    };
    return [start, result];
  }
  return null;
}

// Flag base di `muse exec`: tool nativi ACCESI (shell+scrittura, parità
// claude-cli che gira con --dangerously-skip-permissions). --disable-approval
// tiene il run non interattivo (niente hang headless); --disable-sandbox apre
// rete/filesystem della shell (default proxy-only blocca il loopback verso il
// gateway, EPERM sui tool browser: visto il 06/10). Vietato riaggiungere
// --disable-shell/--disable-write: i turni DEVONO poter eseguire (NOSHELL 06/10).
export const MUSE_EXEC_BASE_ARGS = [
  "exec",
  "--json",
  "--disable-web-tools",
  "--disable-reminders",
  "--user-input-auto-resolve",
  "--disable-approval",
  "--disable-sandbox",
];

// Tool cap di OpenClaw (cliToolAvailability) con nessuno strumento nativo: il
// preset "empty" toglie tutti i muse.* (misurato 28/10: zero voci muse.* con il
// preset), i flag spengono il resto. Vale solo per i turni senza strumenti
// nativi: il divieto di --disable-shell/--disable-write sopra resta per i turni
// normali. I server MCP dell'utente li toglie execution.mjs, che li riconosce
// da --preset empty.
export const MUSE_NO_NATIVE_TOOLS_ARGS = [
  "--preset",
  "empty",
  "--disable-shell",
  "--disable-write",
  "--disable-web-tools",
  "--disable-reminders",
  "--disable-request-user-input",
];

// Ruolo e memorie aggiuntive: lette per turno nel prompt di sistema OpenClaw,
// mai inserite nel messaggio utente né congelate al caricamento del plugin.
export interface MemoryFileRef {
  path: string;
  chars?: number;
  header?: string;
}

export interface SystemPrefixOptions {
  role?: string;
  memoryFiles?: Array<string | MemoryFileRef>;
  memoryChars?: number;
  separator?: string;
}

export const DEFAULT_ROLE =
  "You are a helpful personal assistant running in OpenClaw. " +
  "Follow the current runtime channel and reply delivery rules.";
export const DEFAULT_SEPARATOR = "--- Message ---";
export const DEFAULT_MEMORY_CHARS = 4000;

function asMemoryFileRef(v: unknown): MemoryFileRef | undefined {
  if (typeof v === "string" && v) return { path: v };
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  if (typeof r.path !== "string" || !r.path) return undefined;
  const out: MemoryFileRef = { path: r.path };
  if (typeof r.chars === "number" && r.chars > 0) out.chars = Math.floor(r.chars);
  if (typeof r.header === "string" && r.header) out.header = r.header;
  return out;
}

// Normalizza la config grezza del plugin (tollerante: tipi sbagliati ignorati).
export function readPluginConfig(raw: unknown): SystemPrefixOptions {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const c = raw as Record<string, unknown>;
  const out: SystemPrefixOptions = {};
  if (typeof c.role === "string" && c.role) out.role = c.role;
  if (Array.isArray(c.memoryFiles)) {
    const files = c.memoryFiles.flatMap((v) => {
      const ref = asMemoryFileRef(v);
      return ref ? [ref] : [];
    });
    if (files.length > 0) out.memoryFiles = files;
  }
  if (typeof c.memoryChars === "number" && c.memoryChars > 0) {
    out.memoryChars = Math.floor(c.memoryChars);
  }
  if (typeof c.separator === "string" && c.separator) out.separator = c.separator;
  return out;
}

export function buildSystemPrefix(opts: SystemPrefixOptions = {}): string {
  const parts = [opts.role ?? DEFAULT_ROLE];
  const fallbackChars = opts.memoryChars ?? DEFAULT_MEMORY_CHARS;
  for (const item of opts.memoryFiles ?? []) {
    const ref = typeof item === "string" ? { path: item } : item;
    try {
      if (!ref.path || !existsSync(ref.path)) continue;
      const cap = ref.chars ?? fallbackChars;
      const body = readFileSync(ref.path, "utf8").slice(0, cap);
      parts.push(ref.header ? `${ref.header}\n${body}` : body);
    } catch {
      // file illeggibile: si salta
    }
  }
  return parts.join("\n\n") + `\n\n${opts.separator ?? DEFAULT_SEPARATOR}\n`;
}

// Gli strumenti di Muse girano nel suo processo, non nell'exec del gateway: senza questo, `tools.exec.pathPrepend`
// (gli shim che a Mac carico mandano i test sul PC e mettono in fila i pesanti locali) non toccava mai i comandi di
// un turno Muse. Il 29/10 ffmpeg, vitest e Chromium di due turni Muse giravano insieme sul Mac a carico 159.
export function execPathPrepend(config: any, basePath = ""): string | undefined {
  const pre = config?.tools?.exec?.pathPrepend;
  if (!Array.isArray(pre)) return undefined;
  const have = basePath.split(":");
  const dirs = pre.filter((d) => typeof d === "string" && d && !have.includes(d));
  return dirs.length ? [...dirs, basePath].filter(Boolean).join(":") : undefined;
}

// --- Descrittore backend ---
// Unico builder per entry runtime (index.ts, con pluginConfig personale) e
// setup (setup-api.ts, stessa configurazione): i path senza registry runtime
// (agent exec embedded, discovery) risolvono da qui.
export type MuseCliBackend = Parameters<OpenClawPluginApi["registerCliBackend"]>[0];

export function buildMuseCliBackend(prefixOpts: SystemPrefixOptions): MuseCliBackend {
  return {
    id: "muse-cli",
    // Lega il provider al runtime CLI: senza, la compaction manuale cade nel
    // riassuntore generico e chiede una API key ("No API key found").
    modelProvider: "muse-cli",
    liveTest: {
      defaultModelRef: "muse-cli/muse-spark-1.3",
      defaultImageProbe: false,
      defaultMcpProbe: true,
    },
    // Tool cap esatto come claude-cli: il core ammette il limite degli
    // strumenti solo se il backend lo applica con gli argomenti di esecuzione.
    nativeToolMode: "selectable",
    toolAvailabilityEnforcement: "execution-args",
    // Muse gestisce la propria compaction senza chiedere una API key al core.
    ownsNativeCompaction: true,
    bundleMcp: true,
    bundleMcpMode: "gemini-system-settings",
    autoSelectAuthProfile: false,
    prepareExecution: (ctx) => {
      // Anche senza MCP serve una config privata per il prompt dinamico.
      // Un errore di staging deve fallire: mai degradare in silenzio a solo testo.
      const staged = stageMuseConfig();
      const path = execPathPrepend(ctx.config, ctx.env?.PATH ?? process.env.PATH ?? "");
      return { env: { XDG_CONFIG_HOME: staged.stagedXdg, ...(path ? { PATH: path } : {}) }, cleanup: staged.cleanup, execute: executeMuse };
    },
    parseJsonlEvent: parseMuseLine,
    resolveExecutionArgs: (ctx) => {
      const args = ctx.thinkingLevel && ctx.thinkingLevel !== "adaptive"
        // Meta rifiuta none, anche se compare nell'help della CLI.
        ? [...ctx.baseArgs, "--reasoning-effort", ctx.thinkingLevel === "off" ? "minimal" : ctx.thinkingLevel]
        : ctx.baseArgs;
      // Nessun limite: il turno ha gli strumenti di sempre.
      if (ctx.toolAvailability === undefined) return args;
      // Muse non sceglie un sottoinsieme di strumenti nativi: se il turno ne
      // ammette qualcuno, undefined fa fallire il run (il core lo dice) invece
      // di darne di più di quelli consentiti.
      if (ctx.toolAvailability.native.length > 0) return undefined;
      return [...args, ...MUSE_NO_NATIVE_TOOLS_ARGS];
    },
    transformSystemPrompt: (ctx) => buildSystemPrefix(readPluginConfig(
      ctx.config?.plugins?.entries?.["muse-cli"]?.config ?? prefixOpts,
    )) + ctx.systemPrompt,
    // Tool nativi accesi (shell+scrittura): parità con claude-cli, che gira
    // con --dangerously-skip-permissions. --disable-approval nel base tiene il
    // run non interattivo senza hang headless.
    config: {
      command: "muse",
      args: [...MUSE_EXEC_BASE_ARGS, "{prompt}"],
      resumeArgs: [...MUSE_EXEC_BASE_ARGS, "--session-id", "{sessionId}", "{prompt}"],
      systemPromptWhen: "always",
      output: "jsonl",
      input: "arg",
      modelArg: "--model",
      imageArg: "--image",
      imageMode: "repeat",
      imagePathScope: "workspace",
      sessionMode: "existing",
      // Il core serializza già la singola sessione; canali diversi non si bloccano.
      serialize: false,
    },
  };
}

// --- Provider ---
// Il backend CLI da solo non rende il modello "noto" al core: sessions_spawn
// (e ogni validazione di model-ref) risolve provider/modello dal catalogo, e il
// catalogo statico del manifest vale solo per i plugin bundled. Qui il modello
// si dichiara dal runtime del plugin, senza toccare openclaw.json: una voce
// models.providers obbligherebbe a inventare un baseUrl che nessuno chiama.
export const MUSE_CLI_PROVIDER_ID = "muse-cli";
// Solo il modello base: la variante -contributor addestra sui prompt, e i dati
// Armonia sono sotto NDA. Mai aggiungerla qui.
export const MUSE_CLI_MODEL_ID = "muse-spark-1.3";
export const MUSE_CLI_MODEL_REF = `${MUSE_CLI_PROVIDER_ID}/${MUSE_CLI_MODEL_ID}`;

export type MuseCliProvider = Parameters<OpenClawPluginApi["registerProvider"]>[0];

export function buildMuseCliProvider(): MuseCliProvider {
  return {
    id: MUSE_CLI_PROVIDER_ID,
    label: "Muse CLI",
    // Nessun login da gestire qui: l'accesso è quello della CLI `muse`.
    auth: [],
    resolveDynamicModel: (ctx) => {
      if (ctx.modelId !== MUSE_CLI_MODEL_ID) return undefined;
      return {
        id: MUSE_CLI_MODEL_ID,
        name: "Muse Spark 1.3 (Muse CLI)",
        provider: MUSE_CLI_PROVIDER_ID,
        // Come le righe del catalogo statico di claude-cli: api nominale e
        // baseUrl vuoto, il turno non passa mai da HTTP (lo esegue la CLI).
        api: "openai-responses",
        baseUrl: "",
        reasoning: true,
        input: ["text", "image"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 200000,
        maxTokens: 64000,
      };
    },
  };
}
