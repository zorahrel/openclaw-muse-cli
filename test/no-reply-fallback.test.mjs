import { strict as assert } from "node:assert";
import { parseMuseLine } from "../lib.js";

// Incidente 26/10: turno Muse con tool eseguiti che chiude NO_REPLY.
// Se il core non vede chiamate tool (toolSummary.calls == 0) scatta il
// ripiego su un altro modello e gli effetti collaterali partono due volte
// (WhatsApp 13:19:20Z e 13:25:11Z allo stesso numero).
// Ogni riga qui sotto ha la forma reale di `muse exec --json` vista nel
// log del gateway il 26/10.

// Intenzione di chiamata tool: arriva quando il task parte (dopo il via
// della policy), quindi il tool gira anche se la riga tool.result non
// arriva mai (turno troncato o ucciso dopo l'esecuzione).
const intentBash = JSON.stringify({
  stream: { kind: "session", id: "s" },
  payload_type: "task.lifecycle.side_effect_intent",
  payload: {
    kind: "task_lifecycle",
    task_id: "t-bash-1",
    event: {
      kind: "side_effect_intent",
      task_id: "t-bash-1",
      operation: "tool:bash",
      idempotency_key: "tool:call_bash1",
      policy_decision: "allow:policy",
    },
  },
});

// Stessa chiamata, esito arrivato: il core distingue per call_id, quindi
// intenzione + esito contano come UNA chiamata, non due.
const resultBash = JSON.stringify({
  stream: { kind: "session", id: "s" },
  payload_type: "tool.result",
  payload: {
    kind: "tool_result",
    call_id: "call_bash1",
    text: '{"exit_code": 0}',
    correlation_facts: { tool_name: "bash", outcome: "success" },
  },
});

// Intenzione SENZA esito successivo: la finestra che oggi perde il conteggio.
const intentOrfano = JSON.stringify({
  stream: { kind: "session", id: "s" },
  payload_type: "task.lifecycle.side_effect_intent",
  payload: {
    kind: "task_lifecycle",
    task_id: "t-msg-1",
    event: {
      kind: "side_effect_intent",
      task_id: "t-msg-1",
      operation: "tool:mcp__openclaw__message",
      idempotency_key: "tool:call_msg1",
      policy_decision: "allow:policy",
    },
  },
});

// bash in background: esito senza correlation_facts (visto il 23/10).
const resultBg = JSON.stringify({
  stream: { kind: "session", id: "s" },
  payload_type: "tool.result",
  payload: { kind: "tool_result", call_id: "call_bg1", text: "execution_state: background_running" },
});

const terminalNoReply = JSON.stringify({
  stream: { kind: "session", id: "s" },
  payload_type: "run.terminal.completed",
  payload: { kind: "run_terminal", terminal: "completed", text: "NO_REPLY", reason: null },
});

// L'intenzione orfana deve contare da sola: un tool partito e' un tool contato.
assert.deepEqual(parseMuseLine(intentOrfano), [
  { kind: "toolStart", toolCallId: "call_msg1", name: "mcp__openclaw__message" },
]);

// L'intenzione con esito usa lo stesso call_id dell'esito: niente doppi conteggi.
assert.deepEqual(parseMuseLine(intentBash), [
  { kind: "toolStart", toolCallId: "call_bash1", name: "bash" },
]);

// Sequenza intera del turno: almeno un evento tool, altrimenti il ripiego riparte.
const toolEvents = [];
for (const line of [intentBash, resultBash, intentOrfano, resultBg, terminalNoReply]) {
  const ev = parseMuseLine(line);
  if (!ev) continue;
  for (const e of (Array.isArray(ev) ? ev : [ev])) {
    if (e.kind === "toolStart" || e.kind === "toolResult") toolEvents.push(e);
  }
}
assert.ok(toolEvents.length >= 1, "il turno con tool deve produrre eventi tool");
assert.deepEqual(parseMuseLine(terminalNoReply), { kind: "result", text: "NO_REPLY", sessionId: "s" });

// Le intenzioni non-tool non contano: solo operation "tool:*" e' un'esecuzione.
const intentModello = JSON.stringify({
  payload_type: "task.lifecycle.side_effect_intent",
  payload: { event: { kind: "side_effect_intent", operation: "model.meta.response" } },
});
assert.equal(parseMuseLine(intentModello), null);

// Senza idempotency_key non c'e' un id stabile: meglio niente che un id inventato.
const intentSenzaId = JSON.stringify({
  payload_type: "task.lifecycle.side_effect_intent",
  payload: { event: { kind: "side_effect_intent", operation: "tool:bash" } },
});
assert.equal(parseMuseLine(intentSenzaId), null);

console.log(`no-reply-fallback.test.mjs: ${toolEvents.length} eventi tool sul turno, OK`);
