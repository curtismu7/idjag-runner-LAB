import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api.js';
import { ClaimsTable, TokenView, TraceSteps, ErrorBox } from './components.jsx';
import DiagramView from './DiagramView.jsx';
import SignInDialog from './SignInDialog.jsx';
import { subjectTokenAvailable, traceErrorDetail } from './flow-helpers.js';
import ConsoleViews, { nextConsoleStep } from './agent-run/ConsoleViews.jsx';
import AgentColumn from './agent-run/AgentColumn.jsx';
import EvidenceColumn from './agent-run/EvidenceColumn.jsx';
import useRevealedHops from './agent-run/useRevealedHops.js';
import { nowOf } from './agent-run/nowLine.js';
import Json from './components/JsonPane.jsx';
import RunObservability from './run-observability/RunObservability.jsx';
import { loadDiagram } from './diagrams/index.js';
import { labPrefKey, readPref, writePref } from './evidence/lanes';

const ACT1_DEFAULTS = { username: 'demouser', password: '', clientId: 'idjag-ac-client', scope: 'openid chat.read chat.history' };
const ACT2_DEFAULTS = { resource: 'https://api.resource.example.com/', scope: 'chat.read chat.history' };
// Demo client credentials from the SE guide. The full values are never written to storage.
export const DEMO_CLIENTS = {
  'idjag-ac-client': 'idjagAcSecret1234',
  'idjag-ras-client': 'rasSecret1234',
  'idjag-introspect': 'introSecret1234',
};
const maskSecret = (s) => (s ? `${s.slice(0, 3)}${'•'.repeat(Math.max(s.length - 3, 3))}` : '');

const ACT4_CASES = [
  { name: 'unauthorized_client', label: 'Resource AS: wrong client redeems', expect: 'unauthorized_client' },
  { name: 'invalid_target', label: 'Enterprise issuer: wrong resource', expect: 'invalid_target' },
  { name: 'invalid_grant', label: 'Resource AS: forged assertion', expect: 'invalid_grant' },
  { name: 'access_denied', label: 'IdP grant: scope outside client allowlist', expect: 'invalid_scope' },
];
export const PROTOCOL_COMMANDS = [
  { id: 'act1', text: 'Sign in with pi.flow', category: 'Act 1 · Sign in' },
  { id: 'act2', text: 'Exchange for an ID-JAG', category: 'Act 2 · Exchange' },
  { id: 'redeem', text: 'Redeem ID-JAG', category: 'Act 3 · Redeem and inspect' },
  { id: 'introspect', text: 'Introspect access token', category: 'Act 3 · Redeem and inspect' },
  ...ACT4_CASES.map((c) => ({ id: c.name, text: c.label, category: 'Act 4 · Expected refusals' })),
];
export function isRecordedRefusal(data) {
  return data?.expected === true && data?.refused === true && typeof data?.pfError === 'string' && data.pfError.trim() !== ''
    && Number(data?.pfStatus) >= 400 && Number(data?.pfStatus) < 500;
}
const normalized = (text) => String(text || '').trim().replace(/\s+/g, ' ').toLowerCase();
export function commandFor(text) { return PROTOCOL_COMMANDS.find((command) => normalized(command.text) === normalized(text)) || null; }
function summaryOf(data, command, mode = 'real') {
  const peer = mode === 'mock' ? 'The synthetic peer' : 'PingFederate';
  if (data?.cancelled) return 'Sign-in dialog closed before completion. No completed sign-in is claimed.';
  if (isRecordedRefusal(data)) return `${peer} returned the expected refusal: ${data.pfError}. ${mode === 'mock' ? 'This is simulated protocol evidence' : 'This is a recorded protocol outcome'}, not a tool-call decision.`;
  if (data?.failed) return `${command?.text || 'The command'} did not complete. The failed run retains only its recorded responses; start a fresh sign-in when instructed.`;
  if (data?.tokens?.idToken) return 'Sign-in completed. The recorded responses and masked tokens are ready to inspect; the refresh grant supplied the ID token.';
  if (data?.idJag !== undefined) return 'Token exchange completed. Inspect the masked ID-JAG and its decoded claims; no MCP/tool call was made.';
  if (data?.tokens?.accessToken) return 'ID-JAG redemption returned an access token. The recorded response is ready to inspect.';
  if (data?.introspection) return 'Introspection returned token metadata. No MCP/tool call or resource-server decision was fabricated.';
  return `${command?.text || 'The command'} completed. Only the recorded PF replies appear in the evidence.`;
}
function decisionOf(data) {
  if (data?.failed) return { outcome: 'FAILED', text: 'The action stopped at its recorded failure. No tool-call decision is claimed.' };
  if (isRecordedRefusal(data)) return { outcome: 'REFUSED', text: `Expected OAuth refusal: ${data.pfError}. No tool call followed.` };
  return null;
}


function SecretInput({ id, label, value, onChange, required = false, ...props }) {
  return <label htmlFor={id}>{label}<input id={id} type="text" autoComplete="off" value={value} required={required} onChange={(e) => onChange(e.target.value)} data-testid={id} {...props} /></label>;
}
function Field({ id, label, ...props }) {
  return <label htmlFor={id}>{label}<input id={id} {...props} /></label>;
}
// The existing topology remains available without replacing the shared default Console graph.
function FlowDiagramDetails() {
  const [open, setOpen] = useState(false);
  return <details className="card card--neutral flow-diagram-details" onToggle={(e) => setOpen(e.currentTarget.open)}>
    <summary>The flow on one diagram — PingFederate as IdP + enterprise issuer and resource AS, then introspection</summary>
    {open && <DiagramView id="idjagrunner-flow" />}
  </details>;
}

export default function FlowTab({ shellBar, onReset, externalHeader = false, onViewChange, mode = 'real' }) {
  const [draft, setDraft] = useState('');
  const [history, setHistory] = useState([]);
  const [turns, setTurns] = useState([]);
  const [hops, setHops] = useState([]);
  const [record, setRecord] = useState(null);
  const recordKey = labPrefKey('cal.ev.record', 'idjag-runner');
  const [recordVisible, setRecordVisible] = useState(() => readPref(recordKey, (v) => v === 'on' || v === 'off', 'off') === 'on');
  useEffect(() => {
    // Native storage events cover another tab. Same-page updates arrive directly
    // from EvidenceColumn after its one preference write has settled.
    const sync = (event) => {
      if (event.key !== null && event.key !== recordKey) return;
      setRecordVisible(readPref(recordKey, (v) => v === 'on' || v === 'off', 'off') === 'on');
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [recordKey]);
  const [runKey, setRunKey] = useState('empty');
  const [selected, setSelected] = useState(null);
  const [decision, setDecision] = useState(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const generation = useRef(0);
  const commands = useRef({});
  // The in-flight Act 1 promise owns busy state until the dialog completes or closes.
  const releaseAct1 = useRef(() => {});
  const live = useRevealedHops({ hops, runKey });
  const skipReveal = useRef(live.skip);
  skipReveal.current = live.skip;
  const onEvidence = (data, command, id) => { // both modes consume the same recorded outcome
    if (id !== undefined && generation.current !== id) return;
    if (!data || typeof data !== 'object') return;
    const evidence = Array.isArray(data.hops) ? data.hops : [];
    const nextRunKey = data.runId || `no-hops-${id ?? generation.current}`;
    // Stop the presentation timer when the PF action is terminal, not half of its responses later.
    setHops(evidence); setRecord(data.runId ? data.record || null : null); setRunKey(nextRunKey);
    requestAnimationFrame(() => { if (generation.current === id) skipReveal.current(); });
    setSelected(evidence[0]?.n || null);
    setDecision(decisionOf(data));
    setTurns((all) => all.map((turn) => turn.id === id || (id === undefined && turn.working) ? { ...turn, working: false, text: summaryOf(data, command, mode), steps: evidence, outcome: decisionOf(data)?.outcome } : turn));
  };
  const commandError = (error, command, id) => {
    // A transport wrapper need not repeat failed:true; every caught command is terminal.
    onEvidence({ ...(error?.body || {}), failed: true }, command, id);
    setDraft(command?.text || '');
    setTurns((all) => all.map((turn) => turn.id === id ? { ...turn, working: false, text: `${error.message} ${error.body?.hops?.length ? 'The recorded calls remain available below.' : 'No PF call was recorded for this attempt.'}`, steps: error.body?.hops || [], outcome: 'FAILED' } : turn));
  };
  const submitCommand = async (text) => {
    const command = commandFor(text);
    if (!command) {
      setTurns((all) => [...all, { id: `local-${Date.now()}`, you: 'Unmatched text (not repeated)', text: 'This tester has no LLM. Type an exact protocol command or pick a preset; unmatched text makes no PingFederate call and is not echoed. Choices: Sign in with pi.flow; Exchange for an ID-JAG; Redeem ID-JAG; Introspect access token; or an Act 4 refusal label.' }]);
      return;
    }
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    const id = generation.current + 1; generation.current = id;
    setHistory((all) => [...all, command.text]);
    setTurns((all) => [...all, { id, you: command.text, working: true, text: '', steps: [] }]);
    // Keep the last completed response inspectable until a replacement response arrives.
    // In particular, cancelling a fresh sign-in after a terminal refresh failure must not erase it.
    setDraft('');
    try {
      const pending = await commands.current[command.id]?.({ generation: id });
      if (generation.current !== id) return;
      if (pending?.local) setTurns((all) => all.map((turn) => turn.id === id ? { ...turn, working: false, text: pending.local } : turn));
    } catch (error) {
      if (generation.current === id) commandError(error, command, id);
    } finally {
      if (generation.current === id) { busyRef.current = false; setBusy(false); }
    }
  };
  const restartAct1 = () => {
    const act1Command = commandFor('Sign in with pi.flow');
    if (busyRef.current) return false;
    busyRef.current = true; setBusy(true);
    const id = generation.current + 1; generation.current = id;
    setHistory((all) => [...all, act1Command.text]);
    setTurns((all) => [...all, { id, you: act1Command.text, working: true, text: '', steps: [] }]);
    setDraft('');
    const pending = commands.current.act1({ generation: id });
    pending.then(() => {
      if (generation.current === id) { busyRef.current = false; setBusy(false); }
    });
    return true;
  };
  const localSettled = (data, command, failed = false, id) => {
    // A cancelled replacement attempt has no response to publish. Settle only its
    // turn, retaining the last completed recorded response in Console and Details.
    if (data?.local && command?.id === 'act1') setTurns((all) => all.map((turn) => turn.id === id ? { ...turn, working: false, text: data.local } : turn));
    else if (data?.cancelled) setTurns((all) => all.map((turn) => turn.id === id ? { ...turn, working: false, text: summaryOf(data, command, mode), steps: [], outcome: undefined } : turn));
    else onEvidence(failed ? { ...data, failed: true } : data, command, id);
  };
  const startOver = () => {
    releaseAct1.current();
    generation.current += 1; busyRef.current = false; setBusy(false);
    setDraft(''); setHistory([]); setTurns([]); setHops([]); setRecord(null); setRunKey(`cleared-${generation.current}`); setSelected(null); setDecision(null);
  };
  useEffect(() => () => { generation.current += 1; busyRef.current = false; }, []);
  const manual = <ManualActs mode={mode} onEvidence={localSettled} commands={commands} submitCommand={submitCommand} restartAct1={restartAct1} releaseAct1={releaseAct1} />;
  const intro = {
    title: `ID-JAG Runner · ${mode === 'mock' ? 'simulated protocol peer' : 'real PingFederate'}`,
    summary: mode === 'mock'
      ? 'Drive every Act against the in-process synthetic peer. Tokens, traces, JWKS and observations are simulated and no outbound system is called. There is no LLM or MCP tool call.'
      : 'Drive a two-party ID-JAG flow against the configured PingFederate. Presets run named protocol acts; typed text only runs an exact listed command. There is no LLM or MCP tool call.',
    steps: [
      { label: '1 · Sign in', text: 'Open the existing two-phase pi.flow dialog. Its password and client secret never appear in Chat.' },
      { label: '2 · Exchange', text: 'Exchange the available subject token for an ID-JAG, using the retained settings below.' },
      { label: '3 · Redeem and inspect', text: 'Redeem the grant with the resource client, then introspect the resulting access token.' },
      { label: '4 · Probe refusals', text: 'Exercise a listed invalid request and inspect PF’s actual OAuth error response.' },
    ],
    apis: [
      { term: 'pi.flow + authorization code + PKCE', description: 'PF Authentication API drives sign-in without a redirect. The authorization code is redeemed with the in-memory PKCE verifier; refresh returns the ID token.' },
      { term: 'RFC 8693 token exchange', description: 'The enterprise issuer exchanges an available subject token for an ID-JAG. It is an authorization grant, not an access token.' },
      { term: 'JWT bearer grant + RFC 7662', description: 'The resource client redeems the ID-JAG and the introspection client observes token metadata. Neither is an MCP tool call.' },
    ],
  };
  const details = (slot) => <main className="page console-details-workspace">{slot}</main>;
  const runFile = recordVisible ? <RunObservability record={record} source={mode} /> : null;
  const agent = <AgentColumn agent={{ name: 'ID-JAG protocol tester', role: 'Runs the protocol command you choose; no LLM or MCP tool call.' }}
    turns={turns} live={live} status={busy ? 'running' : 'ready'} now={nowOf(live)}
    starter={<><p>This is a protocol tester, not an LLM chatbot. Pick a preset or type an exact listed command.</p><p>Client secrets and the sign-in password are accepted only in the existing sign-in dialog.</p></>}
    panel={<details className="card card--neutral runner-controls">
      <summary>Protocol controls · Acts 1–4 (same routes and two-phase sign-in)</summary>
      {manual}
    </details>}
    composer={{ kind: 'chat', value: draft, onChange: setDraft, onSubmit: () => submitCommand(draft), running: busy, history,
      step: { disabled: !nextConsoleStep({ hops, live }), onStep: live.stepForward, title: 'Reveal one recorded response entry; sends nothing.' } }} />;
  return <>
    <ConsoleViews labId="idjag-runner" prompts={PROTOCOL_COMMANDS} usedPrompts={history} busy={busy} onFill={setDraft} onAsk={submitCommand}
    agent={agent} shellBar={shellBar} externalHeader={externalHeader} onViewChange={onViewChange} run={{ hops, shown: live.shown, live, selected, onSelect: setSelected, runKey, JsonView: Json, mode }}
    graph={loadDiagram('idjagrunner-flow')} intro={intro} details={details}
    layoutProps={{ labId: 'idjag-runner', onStartOver: startOver, evidence: <EvidenceColumn hops={hops} shown={live.shown} selected={selected} onSelect={setSelected}
      onCloseDetail={() => setSelected(null)} decision={decision} started={Boolean(hops.length || record || decision)} working={busy}
      runKey={runKey} live={live} flowControls={live} onReplay={live.replay} onSkip={live.skip} saveTurns={turns.slice(-1)} JsonView={Json} graph={loadDiagram('idjagrunner-flow')}
      starterCast={['browser', 'bff', 'idp']} real={mode === 'real'} onRecordVisible={setRecordVisible} /> }}
    runFile={runFile} />
  </>;
}

function ManualActs({ mode, onEvidence, commands, submitCommand, restartAct1, releaseAct1 }) {
  const isMock = mode === 'mock';
  const peerName = isMock ? 'Synthetic peer' : 'PingFederate';
  const [username, setUsername] = useState(isMock ? 'mock-user' : ACT1_DEFAULTS.username);
  const [password, setPassword] = useState('');
  const [clientId, setClientId] = useState(isMock ? 'mock-auth-client' : ACT1_DEFAULTS.clientId);
  const [clientSecret, setClientSecret] = useState(isMock ? '' : DEMO_CLIENTS[ACT1_DEFAULTS.clientId] || '');
  const [resourceClientId, setResourceClientId] = useState(isMock ? 'mock-resource-client' : 'idjag-ras-client');
  const [resourceClientSecret, setResourceClientSecret] = useState(isMock ? '' : DEMO_CLIENTS['idjag-ras-client'] || '');
  const [introspectionClientId, setIntrospectionClientId] = useState(isMock ? 'mock-introspection-client' : 'idjag-introspect');
  const [introspectionClientSecret, setIntrospectionClientSecret] = useState(isMock ? '' : DEMO_CLIENTS['idjag-introspect'] || '');
  const chooseClient = (id, setId, setSecret) => { setId(id); setSecret(isMock ? '' : DEMO_CLIENTS[id] || ''); };
  const [scope, setScope] = useState(ACT1_DEFAULTS.scope);
  const [subjectKind, setSubjectKind] = useState('id_token');
  const [resource, setResource] = useState(ACT2_DEFAULTS.resource);
  const [exchangeScope, setExchangeScope] = useState(ACT2_DEFAULTS.scope);
  const [act1Result, setAct1Result] = useState(null);
  const [piFlow, setPiFlow] = useState(null);
  const [act2Result, setAct2Result] = useState(null);
  const [redeemResult, setRedeemResult] = useState(null);
  const [introResult, setIntroResult] = useState(null);
  const [refusal, setRefusal] = useState(null);
  const [busy, setBusy] = useState(false);
  const [signinOpen, setSigninOpen] = useState(false);
  const [signinError, setSigninError] = useState(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  const [error, setError] = useState(null);
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; running.current = false; releaseAct1.current(); releaseAct1.current = () => {}; }; }, [releaseAct1]);
  const signinGeneration = useRef(null);
  const signinSettled = useRef(false);
  const dialogAttempt = useRef(0);

  const request = async (path, body, id) => {
    if (running.current) throw new Error('An action is already running. Wait for its recorded response.');
    running.current = true; setBusy(true); setError(null);
    try { return await api(path, { method: 'POST', body }); }
    catch (e) { e.detail = traceErrorDetail(e.body); if (mounted.current) setError(e); onEvidence(e.body || {}, PROTOCOL_COMMANDS.find((c) => path.includes(c.id)), true, id); throw e; }
    finally { running.current = false; if (mounted.current) setBusy(false); }
  };
  const run = (path, body, apply, command, id) => request(path, body, id).then((data) => { apply(data); onEvidence(data, command, false, id); return data; });
  const openSignIn = (id) => {
    if (running.current || signinGeneration.current !== null) return;
    if (id === undefined) { submitCommand(act1Command.text); return; }
    const actionId = id;
    signinGeneration.current = actionId;
    signinSettled.current = false;
    dialogAttempt.current += 1;
    setPassword(''); setSigninError(null); setPiFlow(null); setSigninOpen(true);
    return actionId;
  };
  const finishSignIn = (id) => {
    if (id === null) return;
    releaseAct1.current();
    signinGeneration.current = null; dialogAttempt.current += 1;
    setDialogBusy(false);
  };
  const closeSignIn = () => {
    // A terminal response already published this attempt's evidence and released its command.
    // Closing its error dialog dismisses the form only; it must not turn that record into a cancellation.
    if (signinGeneration.current === null) {
      setSigninOpen(false); setSigninError(null); setPiFlow(null); setPassword('');
      signinSettled.current = false;
      return;
    }
    onEvidence({ cancelled: true }, act1Command, false, signinGeneration.current);
    finishSignIn(signinGeneration.current);
    setSigninOpen(false); setSigninError(null); setPiFlow(null); setPassword('');
  };
  const act1Command = PROTOCOL_COMMANDS.find((c) => c.id === 'act1');
  const submitSignIn = async (event) => {
    event.preventDefault();
    // A terminal failure remains visible in this dialog but releases its Console turn.
    // Give only the following settings submission a new action ID; it starts a new Act 1 request.
    // Open the replacement before sending settings: starting a Console turn cancels
    // any stale preset/reveal, and the settled terminal flag no longer intercepts it.
    const restarting = signinSettled.current;
    if (restarting) {
      if (dialogBusy || running.current || !event.currentTarget.checkValidity()) { event.currentTarget.reportValidity(); return; }
      if (!restartAct1()) return;
      signinSettled.current = false;
      if (signinGeneration.current === null) return;
    } else if (signinGeneration.current === null || dialogBusy || running.current || !event.currentTarget.checkValidity()) { event.currentTarget.reportValidity(); return; }
    const id = signinGeneration.current;
    const attempt = dialogAttempt.current;
    running.current = true;
    setDialogBusy(true); setSigninError(null);
    try {
      const response = await api('/api/flow/act1', { method: 'POST', body: { ...(piFlow ? { flowId: piFlow.flowId, username, password } : {}), clientId, clientSecret, scope } });
      if (!mounted.current || dialogAttempt.current !== attempt) return;
      if (response.flowStarted) setPiFlow({ flowId: response.flowId, status: response.status });
      else if (response.tokens) {
        onEvidence(response, act1Command, false, id);
        finishSignIn(id);
        setAct1Result(response); setPassword(''); setSigninError(null); setPiFlow(null); setSigninOpen(false);
      }
    } catch (e) {
      e.detail = traceErrorDetail(e.body);
      if (mounted.current && dialogAttempt.current === attempt) {
        setSigninError(e); onEvidence(e.body || {}, act1Command, true, id);
        // A failed response with a run id is terminal, just as a successful token response is.
        // Leave the dialog open for its alert, but settle the Console command exactly once.
        // Its failed flow cannot be resumed: return to settings so the next submit starts a new Act 1 action.
        if (e.body?.runId) {
          signinSettled.current = true;
          running.current = false;
          finishSignIn(id);
          setPiFlow(null); setPassword('');
        }
      }
    } finally {
      running.current = false;
      // Closing while the first phase is pending detaches its response instead of publishing it to a later action.
      if (mounted.current && dialogAttempt.current === attempt) setDialogBusy(false);
    }
  };

  // Real uses the three distinct clients provisioned by the SE guide. Mock keeps its existing in-process shortcuts.
  const credentials = (id, secret) => isMock ? {} : { clientId: id, clientSecret: secret };
  // Presets invoke exactly these named actions, not a second protocol implementation.
  commands.current = {
    // Command turns stay working until sign-in settles or is cancelled; direct buttons own a new numeric generation too.
    act1: ({ generation: id } = {}) => {
      const opened = openSignIn(id);
      return opened === id ? new Promise((done) => { releaseAct1.current = done; })
        : Promise.resolve({ local: 'The sign-in dialog is already open. Complete or cancel it before starting another action.' });
    },
    act2: ({ generation: id } = {}) => !subjectTokenAvailable(act1Result?.tokens, subjectKind)
      ? Promise.resolve({ local: `Act 1 has not supplied ${subjectKind}. Complete the two-phase sign-in or select an available subject token kind; no PF call was made.` })
      : run('/api/flow/act2', { subjectKind, resource, scope: exchangeScope, ...(isMock ? {} : { clientId, clientSecret }) }, setAct2Result, PROTOCOL_COMMANDS.find((c) => c.id === 'act2'), id),
    redeem: ({ generation: id } = {}) => !act2Result
      ? Promise.resolve({ local: 'Run Act 2 first to supply an ID-JAG; no PF call was made and no previous run was substituted.' })
      : run('/api/flow/act3/redeem', { ...credentials(resourceClientId, resourceClientSecret), scope: exchangeScope }, setRedeemResult, PROTOCOL_COMMANDS.find((c) => c.id === 'redeem'), id),
    introspect: ({ generation: id } = {}) => !redeemResult?.tokens?.accessToken
      ? Promise.resolve({ local: 'Redeem an ID-JAG successfully first to supply an access token; no PF call was made.' })
      : run('/api/flow/act3/introspect', credentials(introspectionClientId, introspectionClientSecret), setIntroResult, PROTOCOL_COMMANDS.find((c) => c.id === 'introspect'), id),
    ...Object.fromEntries(ACT4_CASES.map((c) => [c.name, ({ generation: id } = {}) => run(`/api/flow/act4/${c.name}`, isMock ? {} : c.name === 'invalid_grant'
      ? { ...credentials(resourceClientId, resourceClientSecret), resourceClientId }
      : credentials(c.name === 'unauthorized_client' ? introspectionClientId : clientId, c.name === 'unauthorized_client' ? introspectionClientSecret : clientSecret), setRefusal, PROTOCOL_COMMANDS.find((p) => p.id === c.name), id)])),
  };
  return <div>
    <FlowDiagramDetails />
    <section className="card card--neutral" aria-labelledby="act1-h">
      <h3 id="act1-h"><span className="step-num" aria-hidden="true">1</span>{peerName} · IdP — sign in (pi.flow, then refresh grant)</h3>
      <p className="card-sub">Proves: {isMock ? 'the synthetic peer simulates' : 'a real PingFederate issues'} access + refresh tokens via a pi.flow sign-in (authorize + the flows API password step — no redirect, no password grant), and the refresh grant returns the ID token.</p>
      <p className="secret-note">Sign in in the modal. Your password is used once for the pi.flow credentials step; client settings stay in this tab's memory for the later acts.</p>
      <div className="actions"><button className="primary" disabled={busy || dialogBusy || (!isMock && !clientSecret)} onClick={() => openSignIn()} data-testid="open-signin">{act1Result ? 'Sign in again (pi.flow)' : 'Start pi.flow sign-in'}</button></div>
      {act1Result && <div className="token-panel"><TokenView label="ID token" view={act1Result.tokens.idToken} /><TokenView label="Access token" view={act1Result.tokens.accessToken} /><TokenView label="Refresh token" view={act1Result.tokens.refreshToken} /><TraceSteps steps={act1Result.trace} /></div>}
    </section>
    <section className="card card--neutral" aria-labelledby="act2-h">
      <h3 id="act2-h"><span className="step-num" aria-hidden="true">2</span>{peerName} · Enterprise issuer — exchange the subject token for the ID-JAG</h3>
      <p className="card-sub">Proves: the {isMock ? 'synthetic peer simulates' : 'PF issues'} an ID-JAG whose header typ is oauth-id-jag+jwt — an authorization grant, not an access token.</p>
      <div className="form-grid">
        <label htmlFor="f-kind">Subject token kind<select id="f-kind" value={subjectKind} onChange={(e) => setSubjectKind(e.target.value)}><option value="id_token">id_token</option><option value="refresh_token">refresh_token</option><option value="access_token">access_token</option></select></label>
        <Field id="f-res" label="Resource (audience URI)" value={resource} onChange={(e) => setResource(e.target.value)} placeholder="https://resource.example/api" />
        <Field id="f-escope" label="Grant scope" value={exchangeScope} onChange={(e) => setExchangeScope(e.target.value)} />
      </div>
      <div className="actions"><button className="primary" disabled={busy || (!isMock && !clientSecret) || !subjectTokenAvailable(act1Result?.tokens, subjectKind)} onClick={() => submitCommand('Exchange for an ID-JAG')}>Run Act 2</button></div>
      {!act1Result ? <p className="secret-note">Sign in with Act 1 first to provide the subject token for Act 2.</p> : !subjectTokenAvailable(act1Result.tokens, subjectKind) ? <p className="secret-note">Act 1 did not return {subjectKind}. Choose another subject token kind, or sign in with the required scope.</p> : null}
      <p className="secret-note">Secrets stay in this tab's memory only.</p>
      {act2Result && <div className="token-panel" data-testid="act2-result"><TokenView label="ID-JAG" view={act2Result.idJag} /><TraceSteps steps={act2Result.trace} /></div>}
    </section>
    <section className="card card--neutral" aria-labelledby="act3-h">
      <h3 id="act3-h"><span className="step-num" aria-hidden="true">3</span>{peerName} · Resource AS — redeem the ID-JAG (jwt-bearer), then introspect</h3>
      <p className="card-sub">Proves: only the resource client can redeem the grant (jwt-bearer), and the result is an ordinary {isMock ? 'simulated' : ''} access token.</p>
      {!isMock && <div className="form-grid">
        <Field id="f-rcid" label="Resource client ID" value={resourceClientId} required onChange={(e) => chooseClient(e.target.value, setResourceClientId, setResourceClientSecret)} />
        <SecretInput id="f-rsec" label="Resource client secret" value={resourceClientSecret} required onChange={setResourceClientSecret} />
        <Field id="f-icid" label="Introspection client ID" value={introspectionClientId} required onChange={(e) => chooseClient(e.target.value, setIntrospectionClientId, setIntrospectionClientSecret)} />
        <SecretInput id="f-isec" label="Introspection client secret" value={introspectionClientSecret} required onChange={setIntrospectionClientSecret} />
      </div>}
      <div className="actions">
        <button className="primary" disabled={busy || (!isMock && !resourceClientSecret) || !act2Result} onClick={() => submitCommand('Redeem ID-JAG')}>Redeem ID-JAG</button>
        <button disabled={busy || (!isMock && !introspectionClientSecret) || !redeemResult} onClick={() => submitCommand('Introspect access token')}>Introspect access token</button>
      </div>
      {!act2Result && <p className="secret-note">Run Act 2 first — Act 3 redeems the ID-JAG that Act 2 minted (it lives about 5 minutes).</p>}
      {redeemResult?.redeemRefusal ? <div className="result-ok" data-testid="redeem-refusal">{peerName}{isMock ? ' simulated' : ' refused'} the redeem as designed: <span className="mono">{redeemResult.pfError}</span>{redeemResult.pfErrorDescription && <span> — {redeemResult.pfErrorDescription}</span>}<p className="card-sub">The ID-JAG is single-purpose and short-lived (~5 minutes): run Act 2 again for a fresh one.</p><TraceSteps steps={redeemResult.trace} /></div> : redeemResult && <div className="token-panel"><TokenView label="Redeemed access token" view={redeemResult.tokens.accessToken} /><TraceSteps steps={redeemResult.trace} /></div>}
      {introResult && <div className="token-panel" data-testid="introspection"><h4>Introspection result</h4><ClaimsTable claims={introResult.introspection} /><TraceSteps steps={introResult.trace} /></div>}
    </section>
    <section className="card card--neutral" aria-labelledby="act4-h">
      <h3 id="act4-h"><span className="step-num" aria-hidden="true">4</span>Policy checks — what each server refuses</h3>
      <p className="card-sub">Proves: policy still holds when a caller does the wrong thing. A refusal here is the expected result.</p>
      <div className="actions">{ACT4_CASES.map((c) => <button key={c.name} disabled={busy} onClick={() => submitCommand(c.label)}>{c.label} (expect {c.expect})</button>)}</div>
      {refusal && isRecordedRefusal(refusal) && <div className="result-ok" data-testid="act4-result">{isMock ? 'Synthetic peer simulated' : 'PF refused as designed:'} <span className="mono">{refusal.pfError}</span>{refusal.pfErrorDescription && <span> — {refusal.pfErrorDescription}</span>}<TraceSteps steps={refusal.trace} /></div>}
    </section>
    {/* Keep the native modal outside the collapsed details. React events still reach this persistent component. */}
    {createPortal(<SignInDialog mode={mode} open={signinOpen} step={piFlow ? 'credentials' : 'settings'} busy={dialogBusy} error={signinError} onSubmit={submitSignIn} onCancel={closeSignIn}>
      <div className="form-grid">{piFlow ? <>
        <Field id="f-user" label="Username" value={username} autoComplete="username" required onChange={(e) => setUsername(e.target.value)} />
        <Field id="f-pass" label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} data-testid="f-pass" />
      </> : <>
        <Field id="f-cid" label="Client ID" value={clientId} required onChange={(e) => { setClientId(e.target.value); if (DEMO_CLIENTS[e.target.value]) setClientSecret(DEMO_CLIENTS[e.target.value]); }} />
        <SecretInput id="f-csec" label={isMock ? 'Mock client secret (leave blank; supplied by the offline peer)' : `Client secret (demo: ${maskSecret(DEMO_CLIENTS[clientId] || '')})`} value={clientSecret} required={!isMock} disabled={isMock} placeholder={isMock ? 'Not needed in Mock' : ''} onChange={setClientSecret} />
        <Field id="f-scope" label="Scope" value={scope} required onChange={(e) => setScope(e.target.value)} />
      </>}</div>
    </SignInDialog>, document.body)}
    <ErrorBox error={error} />
  </div>;
}
