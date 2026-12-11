import crypto from 'node:crypto';
import catalog from './vendor/hop-catalog.json' with { type: 'json' };
import { enrichHop, validateHop } from './vendor/hopDetail.mjs';
import { createRunObservability } from './runObservability.js';

const MAX_RUNS = 24;
const ABANDONED_RUN_MS = 15 * 60 * 1000;
export const NO_PRODUCT_LOG = 'This lab does not read PingFederate product logs. Activity and the shared run record contain redacted API replies, not product log lines.';
const KIND = {
  'act1-piflow-start': 'sign-in', 'act1-piflow-credentials': 'sign-in', 'act1-token': 'sign-in',
  'act1-refresh': 'sign-in', 'act2-exchange': 'id-jag-issued', 'act3-redeem': 'id-jag-redeemed',
  'act3-introspect': 'guided', discovery: 'discover',
};
const INTROSPECTION_SPEC = {
  refs: [{ label: 'RFC 7662 §2', title: 'Token introspection', url: 'https://www.rfc-editor.org/rfc/rfc7662#section-2' }],
  mandate: 'The resource server introspects a token at its authorization server rather than trusting an unexamined assertion.',
  why: 'This lab introspects the redeemed access token. It does not call an MCP tool or claim a resource-server decision.',
  failure: 'Presenting introspection as an API call. Introspection observes token metadata; it does not execute a tool.',
};
const REFUSAL_SPEC = {
  none: true,
  why: 'This deliberately invalid request asks PingFederate to refuse it. The redacted response is the evidence of what PF returned.',
  failure: 'Treating an expected OAuth error as a successful grant. No token or downstream tool call follows the refusal.',
};
export function hopsFromTrace(trace = [], source = 'real') {
  return trace.filter(Boolean).map((step, i) => {
    const id = String(step?.id || '');
    const status = step?.response?.status;
    const refusal = Number(status) >= 400 && Number(status) < 500;
    const kind = KIND[id] || (id.startsWith('act4-') ? 'verdict' : 'sign-in');
    const out = enrichHop({ n: i + 1, kind, from: 'bff', to: 'idp', verdict: refusal ? 'deny' : status >= 500 ? 'error' : 'ok',
      source, label: step?.title || id || `Recorded call ${i + 1}`, request: step?.request || {}, response: step?.response || {},
      note: step?.note || (id === 'act3-introspect' ? 'Introspection only: no MCP tool call was made.' : null) }, catalog);
    // pfClient.trace already redacted this header. Keep that exact shape; the shared kit's Basic marker is safe too,
    // but changing it breaks this lab's existing no-credential response contract.
    for (const key of Object.keys(step?.request?.headers || {})) {
      if (key.toLowerCase() === 'authorization' && /^Basic <redacted>$/.test(step.request.headers[key])) out.request.headers[key] = step.request.headers[key];
    }
    out.title = out.narrative;
    if (id === 'act3-introspect') out.spec = INTROSPECTION_SPEC;
    if (id.startsWith('act4-')) out.spec = REFUSAL_SPEC;
    const problems = validateHop(out, catalog);
    if (problems.length) throw new Error(`Invalid recorded evidence: ${problems.join('; ')}`);
    return out;
  });
}
const layerFor = (step) => String(step?.id || '').startsWith('act1') ? 'person' : step?.id === 'act3-introspect' ? 'resource' : 'agent';
function responseRow(step, at, simulated = false) {
  const status = step?.response?.status;
  const body = step?.response?.body;
  const refused = Number(status) >= 400 && Number(status) < 500;
  const code = typeof body?.error === 'string' ? ` ${body.error.replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 60)}` : '';
  return { at, product: simulated ? 'lab mock' : 'pingfederate', outcome: refused ? 'refused' : 'info',
    message: `${simulated ? 'Synthetic peer simulated' : 'PingFederate replied'} HTTP ${Number.isInteger(status) ? status : 'unknown'}${code}`, detail: { step: String(step?.id || '').slice(0, 64) } };
}

// Per-session, core-only observations. A handle binds a response to its own run, even if another action begins later.
export function createRunEvidence({ now = Date.now } = {}) {
  const observability = createRunObservability({ readers: [] });
  const runs = new Map();
  function expireAbandoned() {
    for (const [handle, run] of runs) if (run.finished === false && now() - run.startedAt >= ABANDONED_RUN_MS) runs.delete(handle);
  }
  function makeRoom() {
    expireAbandoned();
    if (runs.size < MAX_RUNS) return true;
    // An active PF request must retain its handle. Refuse extra work rather than silently losing its response evidence.
    const oldest = [...runs].find(([, run]) => run.finished)?.[0];
    if (oldest === undefined) return false;
    runs.delete(oldest);
    return true;
  }
  function begin(workspace, name, source = 'real') {
    if (!makeRoom()) return null;
    if (source !== 'mock' && source !== 'real') throw new Error('Run source must be mock or real');
    const run = { id: crypto.randomBytes(16).toString('hex'), name, workspace, source, startedAt: now(), trace: [], finished: false };
    const handle = { workspace, name, runId: run.id };
    runs.set(handle, run);
    return handle;
  }
  async function finish(handle, trace = [], failed = false) {
    const run = handle && runs.get(handle);
    // There is no dialog-cancel API. A late reply for an expired attempt is inert.
    if (!run || run.finished) return null;
    if (now() - run.startedAt >= ABANDONED_RUN_MS) { runs.delete(handle); return null; }
    const steps = trace.filter(Boolean);
    if (!steps.length) return null;
    run.finished = true;
    run.trace = steps; run.failed = failed; run.endedAt = now();
    const layers = [...new Set(steps.map(layerFor))].map((layer) => ({ layer, products: [], reason: NO_PRODUCT_LOG,
      ...(run.source === 'mock' ? { simulated: steps.filter((s) => layerFor(s) === layer).map((s) => responseRow(s, run.endedAt, true)) } : { responses: steps.filter((s) => layerFor(s) === layer).map((s) => responseRow(s, run.endedAt)) }) }));
    run.record = await observability.collectRun({ runId: run.id, startedAt: run.startedAt, endedAt: run.endedAt, layers, source: run.source });
    console.log(`${new Date(run.endedAt).toISOString()} idjag-runner decision step=${String(run.name).replace(/[^A-Za-z0-9._:-]/g, '_')} actor=bff result=${failed ? 'stopped' : 'no-reply'} run=${run.id}`);
    return { runId: run.id, hops: hopsFromTrace(steps, run.source), record: run.record, failed };
  }
  function discard(handle) { runs.delete(handle); }
  function clear() { runs.clear(); }
  return { begin, finish, discard, clear };
}
export async function finishEvidence(req, handle, body, trace, failed = false) {
  // The handle belongs to the request, not the session: two in-flight actions cannot finish each other's run.
  const evidence = await req.session.evidence.finish(handle, trace, failed);
  return evidence ? { ...body, ...evidence } : body;
}
