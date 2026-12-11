import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createPfClient, LabError, ID_JAG_TOKEN_TYPE, JWT_BEARER_GRANT, SUBJECT_TYPES } from './pfClient.js';
import { createOutbound } from './outbound.js';
import { createNetguard } from './netguard.js';
import { createMockPf, MOCK_CLIENTS } from './mockPf.js';
import { createSessions, validWorkspace, DEFAULT_WORKSPACE } from './session.js';
import { createSettings, SettingsError, validateRuntimeUrl, DEFAULT_RUNTIME_URL } from './settings.js';
import { newTraceId, tokenView, safeBody } from './trace.js';
import { finishEvidence, NO_PRODUCT_LOG } from './runEvidence.js';
import { mountShelfRoute } from './shelf-link/shelf.js';

export const DEMO = { id: 'idjag-runner', name: 'ID-JAG Runner', version: '0.1.0' };
const DEFAULT_WEB_DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
// Demo client credentials created by the ID-JAG setup collection on the target PingFederate.
// These are demo-only values from the SE guide (idjag-* objects); they let the flow run with
// just a password. A custom PF (different prefix) still works by passing clientId/clientSecret.
const DEMO_CLIENT_SECRETS = {
  'idjag-ac-client': 'idjagAcSecret1234',
  'idjag-ras-client': 'rasSecret1234',
  'idjag-introspect': 'introSecret1234',
};
const csp = ({ styleSrc = "'self'", frameAncestors = "'none'" } = {}) => `default-src 'self'; script-src 'self'; style-src ${styleSrc}; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors ${frameAncestors}; base-uri 'none'; form-action 'self'`;
const CSP = csp();
// The one page the Postman + PF setup tab embeds in an iframe. Only this path may be framed, and only by this
// same origin. The guide is a static file with one inline <style> block and no script, so it also needs inline
// styles; script-src stays 'self'.
export const GUIDE_PATH = '/idjag-se-guide.html';
const GUIDE_CSP = csp({ styleSrc: "'self' 'unsafe-inline'", frameAncestors: "'self'" });

// Every error is JSON with a fixed code; LabError adds a page-ready message and, when PingFederate was already
// called, the redacted trace up to the failure. No stack, path or secret ever reaches the client.
export function beginRun(req, name) {
  const runHandle = req.session.evidence.begin(req.session.workspace, name, req.session.mode === 'mock' ? 'mock' : 'real');
  if (!runHandle) throw new LabError('active_run_limit', 'Too many recent actions are still in progress; wait for one to finish before starting another', 429);
  req.res.locals.runAllocated = true;
  return runHandle;
}

export async function errorHandler(err, req, res, next) {
  const evidence = async () => {
    // Only the request that admitted a run may finish it. Inspectors never consume a parked sign-in run.
    const trace = err.extra?.trace || [];
    const result = await finishEvidence(req, res.locals.runHandle, {}, trace, Boolean(trace.length));
    return { runId: result.runId, hops: result.hops, record: result.record, ...(result.failed === undefined ? {} : { failed: result.failed }) };
  };
  if (res.headersSent) return next(err);
  if (err instanceof LabError) {
    if (req.sessionCapture && !req.app.locals.currentSession(req.sessionCapture)) {
      if (res.locals.runAllocated) req.session?.evidence?.discard(res.locals.runHandle);
      return res.status(409).json({ error: 'session_reset', message: 'This action belongs to a session that was reset; start the action again' });
    }
    const body = { error: err.code, message: err.message, ...(err.extra?.trace ? { trace: err.extra.trace } : {}) };
    if (req.session?.evidence) Object.assign(body, await evidence());
    // A no-trace request that allocated its own slot releases it. A parked Act 1 handle survives local validation.
    if (!err.extra?.trace?.length && res.locals.runAllocated) req.session?.evidence?.discard(res.locals.runHandle);
    return res.status(err.status).json(body);
  }
  // A terminal non-LabError cannot publish a Run record; release only this request's own allocation.
  if (res.locals.runAllocated) req.session?.evidence?.discard(res.locals.runHandle);
  if (err instanceof SettingsError) return res.status(400).json({ error: 'invalid_setting', field: err.field, message: err.message });
  const status = Number(err?.status ?? err?.statusCode);
  if (status === 413) return res.status(413).json({ error: 'payload_too_large' });
  if (status >= 400 && status < 500) return res.status(status).json({ error: 'bad_request' });
  console.error('[idjag-runner] unexpected error:', err?.name || 'Error'); // never the message: it could carry a secret
  return res.status(500).json({ error: 'server_error' });
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).then((body) => {
  if (!res.headersSent) res.set('Cache-Control', 'no-store').json(body);
}).catch(next);

const HOSTNAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
export function labAddresses({ port, env = process.env }) {
  const scheme = env.LAB_TLS_CERT && env.LAB_TLS_KEY ? 'https' : 'http';
  const extra = String(env.LAB_ALLOWED_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  for (const h of extra) if (!HOSTNAME.test(h)) throw Object.assign(new Error(`LAB_ALLOWED_HOSTS: not a host name: ${h}`), { field: 'env' });
  const names = ['127.0.0.1', 'localhost', '[::1]', ...extra];
  // Behind the shared lab-proxy the Host/Origin port differs from the lab's own port (the proxy
  // rewrites Host to name:PORT while the browser Origin keeps :8443). Match hosts by name, any port.
  const hostOf = (v) => String(v || '').toLowerCase().replace(/:\d+$/, '');
  const nameSet = new Set(names);
  return {
    scheme,
    hosts: new Set(names.map((n) => `${n}:${port}`)),
    origins: new Set(names.map((n) => `${scheme}://${n}:${port}`)),
    // same-name any-port matchers for proxied Host/Origin headers
    hostAllowed: (hostHeader) => nameSet.has(hostOf(hostHeader)),
    originAllowed: (origin) => {
      try { return nameSet.has(hostOf(new URL(origin).host)); } catch { return false; }
    },
  };
}

const str = (v) => (typeof v === 'string' ? v.trim() : '');
const requireFields = (body, names) => {
  for (const n of names) if (!str(body?.[n])) throw new LabError('missing_field', `${n} is required`, 400);
};

export function createApp({ port, fetchImpl = globalThis.fetch, now = Date.now, webDist = DEFAULT_WEB_DIST, env = process.env, defaultRuntimeUrl = DEFAULT_RUNTIME_URL, mockFactory = createMockPf, sessionStore = null } = {}) {
  const realFetch = fetchImpl;
  let currentSessions;
  // Capture admission even if this first request's cookie has not reached a concurrent Reset yet.
  // Reset advances the workspace epoch; older actions cannot publish or restore session state.
  function ensureCurrent(req) {
    if (req.sessionCapture && !currentSessions.isCurrent(req.sessionCapture)) {
      throw new LabError('session_reset', 'This action belongs to a session that was reset; start the action again', 409);
    }
  }
  const mockStates = new Map();
  function current(fn) {
    return async (req) => {
      ensureCurrent(req);
      req.pf = protocolFor(req);
      req.outbound = outboundFor(req);
      const body = await fn(req);
      ensureCurrent(req);
      return body;
    };
  }
  const netguard = createNetguard({ getAllowedOrigin: () => { try { return new URL(defaultRuntimeUrl); } catch { return null; } }, realFetch });
  const realStates = new Map();
  function realStateFor(req) {
    const { workspace } = req.session;
    if (!realStates.has(workspace)) {
      const settings = createSettings({ defaultRuntimeUrl });
      const allowedOrigin = () => { try { return new URL(settings.runtimeUrl()); } catch { return null; } };
      // Each workspace owns its allowed origin and discovery cache, so a parked
      // flow cannot move to a runtime configured by another workspace.
      const workspaceGuard = createNetguard({ getAllowedOrigin: allowedOrigin, realFetch });
      const outbound = createOutbound({ getAllowedOrigin: allowedOrigin, fetchImpl: workspaceGuard.fetchImpl });
      realStates.set(workspace, { settings, outbound, peer: createPfClient({ outbound, settings, now }), netguard: workspaceGuard });
      if (realStates.size > 200) realStates.delete(realStates.keys().next().value);
    }
    return realStates.get(workspace);
  }
  function settingsFor(req) { return realStateFor(req).settings; }
  function mockStateFor(req) {
    const key = `${req.session.workspace}|${req.sessionCapture?.epoch ?? currentSessions.epochFor(req.session.workspace)}`;
    if (!mockStates.has(key)) {
      for (const [oldKey, state] of mockStates) if (state.workspace === req.session.workspace && oldKey !== key) mockStates.delete(oldKey);
      const { outbound: mockOutbound, settings: mockSettings } = mockFactory();
      mockStates.set(key, { workspace: req.session.workspace, peer: createPfClient({ outbound: mockOutbound, settings: mockSettings, now: () => 0 }), outbound: mockOutbound });
      if (mockStates.size > 200) mockStates.delete(mockStates.keys().next().value);
    }
    return mockStates.get(key);
  }
  const protocolFor = (req) => isMock(req) ? mockStateFor(req).peer : realStateFor(req).peer;
  const outboundFor = (req) => isMock(req) ? mockStateFor(req).outbound : realStateFor(req).outbound;
  const isMock = (req) => req.session.mode === 'mock';
  const addresses = labAddresses({ port, env });
  const sessions = sessionStore || createSessions({ now, secure: addresses.scheme === 'https' });
  currentSessions = sessions;

  const app = express();
  app.locals.currentSession = (capture) => sessions.isCurrent(capture);
  app.locals.netguard = {
    selfTestFor: (workspace) => realStates.get(workspace)?.netguard.selfTest(),
    selfTest: async () => {
      const results = await Promise.all([netguard, ...[...realStates.values()].map((state) => state.netguard)].map((guard) => guard.selfTest()));
      return { ok: results.every((result) => result.ok), checks: results.flatMap((result) => result.checks) };
    },
    stats: () => [netguard, ...[...realStates.values()].map((state) => state.netguard)].map((guard) => guard.stats()).reduce((sum, value) => ({
      allowedCalls: sum.allowedCalls + value.allowedCalls,
      refused: sum.refused + value.refused,
      realAttempts: sum.realAttempts + value.realAttempts,
    }), { allowedCalls: 0, refused: 0, realAttempts: 0 }),
  };
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const guide = req.path === GUIDE_PATH;
    res.set({ 'X-Frame-Options': guide ? 'SAMEORIGIN' : 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': guide ? GUIDE_CSP : CSP });
    next();
  });
  const allowedHosts = addresses.hosts;
  const allowedOrigins = addresses.origins;

  app.use((req, res, next) => {
    const host = req.headers.host ?? '';
    // Exact name:port match, or same host name behind the proxy (any port).
    if (!allowedHosts.has(host) && !addresses.hostAllowed(host)) return res.status(403).json({ error: 'host_not_allowed' });
    return next();
  });

  // GET only, no detail (demo-health/1). Behind the Host check, so DNS rebinding cannot read it.
  app.get('/api/health', (req, res) => {
    res.set('Cache-Control', 'no-store').json({
      schema: 'demo-health/1',
      at: new Date(now()).toISOString(),
      state: 'ready',
      runtime: 'live',
      demo: DEMO,
    });
  });

  app.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    const origin = req.headers.origin;
    const site = req.headers['sec-fetch-site'];
    if (origin && !allowedOrigins.has(origin) && !addresses.originAllowed(origin)) return res.status(403).json({ error: 'cross_origin_write_refused' });
    if (site && site !== 'same-origin' && site !== 'none') return res.status(403).json({ error: 'cross_origin_write_refused' });
    if (!String(req.headers['content-type'] || '').startsWith('application/json')) return res.status(415).json({ error: 'json_required' });
    return next();
  });
  app.use(express.json({ limit: '16kb' }));
  app.use(sessions.middleware);
  app.use(['/api/flow/act2', '/api/flow/act3/:step', '/api/flow/act4/:case'], (req, res, next) => {
    const name = req.params.case ? `act4-${req.params.case}` : req.params.step || 'act2';
    if (req.method !== 'POST') return next();
    // Admit only executable action routes; Express would otherwise match the same prefix for deeper paths.
    if (req.path && req.path !== '/') return next();
    try {
      res.locals.runHandle = beginRun(req, name);
      next();
    } catch (err) { next(err); }
  });

  // Family convention: GET /api/shelf returns the launcher URL (SHELF_URL env or the shared
  // settings file); unconfigured means shelfUrl null and the header button stays hidden.
  const apiRouter = express.Router();
  mountShelfRoute(apiRouter, { env });
  app.use('/api', apiRouter);

  app.get('/api/info', wrap((req) => ({
    demo: DEMO,
    runtimeUrl: settingsFor(req).runtimeUrl(),
    defaultRuntimeUrl,
    workspace: req.session.workspace,
    mode: 'live',
    source: req.session.mode,
    realAvailable: true,
  })));

  app.post('/api/mode', wrap((req) => {
    const source = req.body?.source;
    if (!['mock', 'real'].includes(source) || Object.keys(req.body || {}).length !== 1) throw new LabError('invalid_mode', 'source must be exactly mock or real', 400);
    sessions.setMode(req.session.workspace, source, req.session);
    return { source };
  }));

  // The runtime URL is the only saved setting; client secrets are per-request and per-session, write-only.
  app.post('/api/settings', wrap(current((req) => {
    const runtimeUrl = validateRuntimeUrl(str(req.body?.runtimeUrl));
    const state = realStateFor(req);
    state.settings.setRuntimeUrl(runtimeUrl);
    state.peer.clearCache();
    return { runtimeUrl };
  })));
  app.get('/api/settings', wrap((req) => settingsFor(req).publicView()));

  // Act 1: the pi.flow sign-in (rule 16), then the refresh grant (which returns the ID token).
  // Phase 1 (no flowId): open the authorize flow (response_mode=pi.flow, PKCE S256) and return its id —
  // the page then collects the password and calls again with it. The PKCE verifier, state and scope stay
  // in session memory so the submit phase and Act 4's wrong-scope probe use exactly what was opened.
  app.post('/api/flow/act1', wrap(current(async (req) => {
    const body = req.body || {};
    const act1ClientId = isMock(req) ? 'mock-auth-client' : str(body.clientId) || 'idjag-ac-client';
    const act1Secret = isMock(req) ? MOCK_CLIENTS[act1ClientId] || '' : str(body.clientSecret) || DEMO_CLIENT_SECRETS[act1ClientId] || '';
    if (act1Secret) req.session.secrets.act1 = act1Secret;
    const traceId = newTraceId();
    const scope = str(body.scope) || 'openid chat.read chat.history';
    // Phase 1 parks its handle for phase 2: authorize, credentials and refresh are one recorded run.
    // The handle lives outside the browser fields, cannot be supplied by a caller, and is reset with the session.
    if (!str(body.flowId)) {
      const runHandle = req.res.locals.runHandle = beginRun(req, 'act1');
      const started = await req.pf.piFlowStart({ scope, clientId: act1ClientId, clientSecret: act1Secret, traceId });
      ensureCurrent(req);
      if (!started.result.ok || !started.flowId) {
        throw new LabError('act1_start_failed', `PingFederate did not open a pi.flow (HTTP ${started.result.status})`, 502, { trace: [started.step] });
      }
      req.session.piFlow = { flowId: started.flowId, verifier: started.verifier, state: started.state, nonce: started.nonce, scope, jar: started.jar, ...(!isMock(req) ? { runtimeUrl: settingsFor(req).runtimeUrl() } : {}) };
      const startTrace = [started.step];
      req.session.act1StartTrace = startTrace;
      req.session.act1RunHandle = runHandle;
      return { flowStarted: true, flowId: started.flowId, status: started.flowStatus, trace: startTrace };
    }

    // Phase 2: submit the credentials (the password is kept in session memory only so Act 4's
    // access-denied case can re-probe with a forbidden scope; never returned by any API).
    // A parked handle already admits this phase; otherwise admit a retry before contacting PF.
    // Admission occurs before local validation so a stale request cannot consume the newest run's handle.
    const runHandle = req.res.locals.runHandle = req.session.act1RunHandle || beginRun(req, 'act1');
    requireFields(body, ['password']);
    const run = req.session.piFlow || {};
    const startTrace = req.session.act1StartTrace || [];
    if (!runHandle) throw new LabError('flow_mismatch', 'This sign-in did not open a recorded run; start Act 1 again', 409);
    if (run.flowId !== str(body.flowId)) throw new LabError('flow_mismatch', 'This flow id is not the one this session opened', 409);
    // Never fresh-discover a parked flow at a runtime changed after admission.
    // This also protects a flow if its bounded workspace client's cache was evicted.
    if (run.runtimeUrl && settingsFor(req).runtimeUrl() !== run.runtimeUrl) throw new LabError('runtime_changed', 'The PingFederate runtime changed during sign-in; start Act 1 again', 409);
    if (req.session.act1SubmittingFlowId === run.flowId && req.session.act1SubmittingEpoch === req.sessionCapture?.epoch) throw new LabError('act1_in_progress', 'This sign-in is already being submitted; wait for its response', 409);
    // A stale response may clean up only its own submission. Mock deliberately reuses mock-flow-1
    // after Reset, so the flow id alone cannot identify ownership of this in-flight guard.
    req.session.act1SubmittingFlowId = run.flowId;
    req.session.act1SubmittingEpoch = req.sessionCapture?.epoch;
    let submitted;
    try {
      // Keep the whole credential-and-refresh phase exclusive for this parked flow.
      submitted = await req.pf.piFlowSubmit({
        flowId: str(body.flowId), verifier: run.verifier, state: run.state, nonce: run.nonce,
        username: str(body.username) || 'demouser', password: str(body.password), scope,
        clientId: act1ClientId, clientSecret: act1Secret, traceId, jar: run.jar ?? {},
      });
      ensureCurrent(req);
      // A refused duplicate must not replace the in-flight attempt's stored credentials.
      if (str(body.password)) req.session.secrets.password = str(body.password);
      if (str(body.username)) req.session.username = str(body.username);
      const trace = submitted.steps || [submitted.step];
      const allTrace = [...startTrace, ...trace];
      if (!submitted.tokens) {
        // This failed run is finished below. A retry may admit only after its PF response;
        // clearing this attempt's own slot cannot replace a newer flow's parked handle.
        if (runHandle === req.session.act1RunHandle) delete req.session.act1RunHandle;
      }
      if (submitted.badState) throw new LabError('act1_failed', 'The code came back with the wrong state; the lab refuses it', 502, { trace: allTrace });
      if (!submitted.tokens) {
        if (submitted.incomplete) throw new LabError('act1_step_unsupported', `PingFederate asked for a step this lab does not drive (${submitted.incomplete})`, 409, { trace: allTrace });
        throw new LabError('act1_failed', `The pi.flow sign-in was refused (HTTP ${submitted.result.status})`, submitted.result.status === 400 ? 401 : 502, { trace: allTrace });
      }
      const tokens = { ...submitted.tokens };
      // Once the code exchange has completed, this flow cannot be submitted again. Clear only this
      // attempt's own current flow; an older response must not disturb a newer one.
      const clearCompletedFlow = () => {
        if (req.session.piFlow?.flowId === run.flowId && (!req.session.act1RunHandle || req.session.act1RunHandle === runHandle)) {
          req.session.piFlow = null;
          delete req.session.act1StartTrace;
          delete req.session.act1RunHandle;
        }
      };
      if (tokens.refresh_token) {
        let refresh;
        try {
          refresh = await req.pf.refreshGrant({
            refreshToken: tokens.refresh_token, scope,
            clientId: act1ClientId, clientSecret: act1Secret, traceId,
          });
        } catch (error) {
          clearCompletedFlow();
          // A transport failure has no refresh hop of its own; preserve the calls that did complete.
          if (error instanceof LabError) error.extra = { ...error.extra, trace: allTrace };
          throw error;
        }
        ensureCurrent(req);
        trace.push(refresh.step);
        allTrace.push(refresh.step);
        // Act 1 promises an ID token from refresh. Never commit a partial authorization-code result as success.
        if (!refresh.result.ok || !refresh.result.json?.id_token) {
          clearCompletedFlow();
          const reason = refresh.result.ok ? `HTTP ${refresh.result.status} returned no ID token` : `HTTP ${refresh.result.status}`;
          throw new LabError('act1_refresh_failed', `The refresh grant did not return an ID token (${reason}); start a new Act 1 sign-in`, 502, { trace: allTrace });
        }
        tokens.id_token = refresh.result.json.id_token;
      }
      // A failed attempt may already have finished its own parked handle; a retry has a fresh handle.
      if (req.session.piFlow?.flowId === run.flowId && (!req.session.act1RunHandle || req.session.act1RunHandle === runHandle)) req.session.tokens.act1 = tokens;
      clearCompletedFlow();
      return finishEvidence(req, runHandle, {
        tokens: {
          accessToken: tokenView(tokens.access_token),
          refreshToken: tokens.refresh_token ? tokenView(tokens.refresh_token) : null,
          idToken: tokens.id_token ? tokenView(tokens.id_token) : null,
        },
        trace,
      }, allTrace);
    } finally {
      if (req.session.act1SubmittingFlowId === run.flowId && req.session.act1SubmittingEpoch === req.sessionCapture?.epoch) {
        req.session.act1SubmittingFlowId = null;
        req.session.act1SubmittingEpoch = undefined;
      }
    }
  })));

  // Act 2: RFC 8693 exchange for the ID-JAG, in three subject variants.
  app.post('/api/flow/act2', wrap(current(async (req) => {
    const body = req.body || {};
    const runHandle = req.res.locals.runHandle || req.session.evidence.begin(req.session.workspace, 'act2');
    const kind = str(body.subjectKind);
    if (!SUBJECT_TYPES.includes(kind)) throw new LabError('bad_subject_kind', `subjectKind must be one of ${SUBJECT_TYPES.join(', ')}`, 400);
    const act2ClientId = isMock(req) ? 'mock-auth-client' : str(body.clientId) || 'idjag-ac-client';
    const act2Secret = isMock(req) ? MOCK_CLIENTS[act2ClientId] || '' : str(body.clientSecret) || DEMO_CLIENT_SECRETS[act2ClientId] || req.session.secrets.act1 || '';
    if (!act2Secret) throw new LabError('missing_field', 'clientSecret is required (or run Act 1 first to store one)', 400);
    if (act2Secret) req.session.secrets.act2 = act2Secret;
    const tokens = req.session.tokens.act1 || {};
    const subjectToken = str(body.subjectToken) ||
      (kind === 'id_token' ? tokens.id_token : kind === 'refresh_token' ? tokens.refresh_token : tokens.access_token);
    if (!subjectToken) throw new LabError('no_subject_token', `No ${kind} available: run Act 1 first, or pass subjectToken`, 409);
    const traceId = newTraceId();
    const ex = await req.pf.tokenExchange({
      subjectToken, subjectKind: kind, resource: str(body.resource) || 'https://api.resource.example.com/', scope: str(body.scope) || 'chat.read chat.history',
      clientId: act2ClientId, clientSecret: act2Secret, traceId,
    });
    // Reset reuses the live session object: reject before an old reply can repopulate it.
    ensureCurrent(req);
    req.session.tracesByStep.act2 = [ex.step];
    if (!ex.result.ok) throw new LabError('act2_failed', `The token exchange was refused (HTTP ${ex.result.status})`, 502, { trace: [ex.step] });
    const idJag = ex.result.json?.issued_token || ex.result.json?.access_token || null;
    req.session.idJag = idJag;
    req.session.tokens.act2 = ex.result.json || {};
    return finishEvidence(req, runHandle, { idJag: tokenView(idJag), idJagHeader: req.pf.jwtView(idJag)?.header || null, idJagClaims: req.pf.jwtView(idJag)?.claims || null, tokenType: ID_JAG_TOKEN_TYPE, trace: [ex.step] }, [ex.step]);
  })));

  // Trace inspection only selects recorded, already-redacted data; unexpected keys are empty, not object lookups.
  app.post('/api/trace/last', wrap((req) => {
    ensureCurrent(req);
    const step = str(req.body?.step);
    return { trace: Object.prototype.hasOwnProperty.call(req.session.tracesByStep, step) ? req.session.tracesByStep[step] : [] };
  }));

  // Act 3a: jwt-bearer redeem of the ID-JAG at the resource-AS client.
  app.post('/api/flow/act3/redeem', wrap(current(async (req) => {
    const body = req.body || {};
    const runHandle = req.res.locals.runHandle;
    // Demo default: the resource-AS client from the SE guide setup, so only the password is required.
    const clientId = isMock(req) ? 'mock-resource-client' : str(body.clientId) || 'idjag-ras-client';
    const clientSecret = isMock(req) ? MOCK_CLIENTS[clientId] || '' : str(body.clientSecret) || DEMO_CLIENT_SECRETS[clientId] || req.session.secrets.act1 || '';
    if (!clientSecret) throw new LabError('missing_field', 'clientSecret is required (or run Act 1 first to store one)', 400);
    const assertion = str(body.assertion) || req.session.idJag;
    if (!assertion) throw new LabError('no_id_jag', 'No ID-JAG available: run Act 2 first, or pass assertion', 409);
    const traceId = newTraceId();
    const r = await req.pf.jwtBearer({
      assertion, scope: str(body.scope), clientId, clientSecret, traceId,
    });
    ensureCurrent(req);
    req.session.tracesByStep.redeem = [r.step];
    if (!r.result.ok) {
      // A refused redeem is a teaching moment (expired ID-JAG, wrong audience, wrong client),
      // not a lab error: surface it as a soft refusal the UI renders green.
      return finishEvidence(req, runHandle, { redeemRefusal: true, expected: true, refused: true, pfStatus: r.result.status, pfError: r.result.json?.error || null, pfErrorDescription: r.result.json?.error_description || null, trace: [r.step] }, [r.step]);
    }
    req.session.tokens.act3 = r.result.json || {};
    return finishEvidence(req, runHandle, { tokens: { accessToken: tokenView(r.result.json?.access_token) }, trace: [r.step] }, [r.step]);
  })));

  // Act 3b: introspection with a third client.
  app.post('/api/flow/act3/introspect', wrap(current(async (req) => {
    const body = req.body || {};
    const runHandle = req.res.locals.runHandle;
    const clientId = isMock(req) ? 'mock-introspection-client' : str(body.clientId) || 'idjag-introspect';
    const clientSecret = isMock(req) ? MOCK_CLIENTS[clientId] || '' : str(body.clientSecret) || DEMO_CLIENT_SECRETS[clientId] || req.session.secrets.act1 || '';
    if (!clientSecret) throw new LabError('missing_field', 'clientSecret is required (or run Act 1 first to store one)', 400);
    const token = str(body.token) || req.session.tokens.act3?.access_token;
    if (!token) throw new LabError('no_token', 'No access token to introspect: run Act 3 redeem first, or pass token', 409);
    const traceId = newTraceId();
    const r = await req.pf.introspect({ token, clientId, clientSecret, traceId });
    ensureCurrent(req);
    req.session.tracesByStep.introspect = [r.step];
    if (!r.result.ok) throw new LabError('act3_introspect_failed', `Introspection was refused (HTTP ${r.result.status})`, 502, { trace: [r.step] });
    return finishEvidence(req, runHandle, { introspection: safeBody(r.result.json), trace: [r.step] }, [r.step]);
  })));

  // Act 4: refusal cases. Each case makes the same kind of call with deliberately wrong inputs and returns
  // PingFederate's error as the teaching payload.
  const ACT4 = {
    unauthorized_client: { desc: 'The wrong client redeems the ID-JAG (unauthorized_client)' },
    invalid_target: { desc: 'The exchange names the wrong resource (invalid_target)' },
    invalid_grant: { desc: 'A forged/garbage assertion is redeemed (invalid_grant)' },
    access_denied: { desc: 'A scope outside the client allowlist is refused at the grant (invalid_scope)' },
  };
  app.post('/api/flow/act4/:case', wrap(current(async (req) => {
    const caseName = req.params.case;
    if (!Object.hasOwn(ACT4, caseName)) throw new LabError('unknown_case', `Unknown refusal case: ${caseName}`, 404);
    const body = req.body || {};
    const runHandle = req.res.locals.runHandle;
    const traceId = newTraceId();
    let step;
    const act1 = req.session.tokens.act1 || {};
    const demoMode = !str(body.clientId) || Object.hasOwn(isMock(req) ? MOCK_CLIENTS : DEMO_CLIENT_SECRETS, str(body.clientId));
    const clients = isMock(req) ? { id: 'mock-auth-client', resource: 'mock-resource-client' } : {
      id: str(body.clientId) || 'idjag-ac-client',
      resource: str(body.resourceClientId) || (demoMode ? 'idjag-ras-client' : str(body.clientId)),
    };
    // Mock always uses its in-process fixture's secret, never a caller's. Real uses
    // the body first, then the demo secret, then session-stored secrets.
    let result;
    const secretFor = (clientId) => isMock(req) ? MOCK_CLIENTS[clientId] || '' : str(body.clientSecret) || DEMO_CLIENT_SECRETS[clientId] || ''
      || req.session.secrets.act1 || req.session.secrets.act2 || '';
    const noSecret = !secretFor(clients.id) && !secretFor(clients.resource);
    if (noSecret) throw new LabError('missing_field', 'clientSecret is required (or run Act 1 or Act 2 first to store one in this session)', 400);
    if (caseName === 'unauthorized_client') {
      // The wrong client: a valid third client (the introspection client) redeems the ID-JAG; PF authenticates it
      // but refuses the grant because only the resource client may redeem.
      const wrongId = isMock(req) ? 'mock-introspection-client' : str(body.clientId) || 'idjag-introspect';
      const r = await req.pf.refusalProbe({
        caseName, clientId: wrongId, clientSecret: secretFor(wrongId),
        params: { grant_type: JWT_BEARER_GRANT, assertion: str(body.assertion) || req.session.idJag || '', ...(str(body.scope) ? { scope: str(body.scope) } : {}) },
        traceId,
      });
      step = r.step; result = r.result;
    } else if (caseName === 'invalid_target') {
      const r = await req.pf.tokenExchange({
        subjectToken: str(body.subjectToken) || act1.id_token || act1.access_token || '',
        subjectKind: act1.id_token ? 'id_token' : 'access_token',
        resource: str(body.wrongResource) || 'https://wrong-resource.example/api',
        scope: str(body.scope) || 'wrong-scope',
        clientId: clients.id, clientSecret: secretFor(clients.id), traceId,
      });
      step = r.step; result = r.result;
    } else if (caseName === 'invalid_grant') {
      const r = await req.pf.refusalProbe({
        caseName, clientId: clients.resource, clientSecret: secretFor(clients.resource),
        params: { grant_type: JWT_BEARER_GRANT, assertion: str(body.assertion) || 'forged.not-a-jwt.assertion' },
        traceId,
      });
      step = r.step; result = r.result;
    } else {
      // access_denied: open a pi.flow asking for a scope outside the client's allowlist. PF refuses the
      // AUTHORIZATION (invalid_scope / access_denied at authorize) — a client cannot widen its grant.
      const r = await req.pf.piFlowStart({
        scope: str(body.wrongScope) || 'accounts:read',
        clientId: clients.id, clientSecret: secretFor(clients.id), traceId,
      });
      step = r.step; result = r.result;
    }
    ensureCurrent(req);
    req.session.tracesByStep[`act4:${caseName}`] = [step];
    const refused = Number(result.status) >= 400 && Number(result.status) < 500 && Boolean(result.json?.error);
    return finishEvidence(req, runHandle, {
      case: caseName,
      description: ACT4[caseName].desc,
      expected: true,
      refused,
      pfStatus: result.status,
      pfError: result.json?.error || null,
      pfErrorDescription: result.json?.error_description || null,
      trace: [step],
    }, [step]);
  })));

  // Config inspector: the runtime's public JWKS. No auth, no secrets.
  app.get('/api/jwks', wrap(current(async (req) => {
    const pf = req.pf;
    const outbound = req.outbound;
    const traceId = newTraceId();
    const { metadata, step: discoveryStep } = await req.pf.discover({ traceId });
    const url = metadata.jwksUri || `${settingsFor(req).runtimeUrl()}/pf/JWKS`;
    const headers = { Accept: 'application/json' };
    const result = await outbound.call(url, { headers, traceId });
    const step = {
      id: 'jwks', title: 'Read the runtime JWKS',
      request: { method: 'GET', url: metadata.jwksUri || url, headers: { ...headers, traceparent: result.traceparent } },
      response: { status: result.status, body: result.json ? { keys: (result.json.keys || []).map((k) => ({ kty: k.kty, kid: k.kid, alg: k.alg, use: k.use })) } : '<not JSON>' },
    };
    if (result.status !== 200 || !Array.isArray(result.json?.keys)) {
      throw new LabError('jwks_failed', `The JWKS answered HTTP ${result.status}`, 502, { trace: discoveryStep ? [discoveryStep, step] : [step] });
    }
    return { keys: result.json.keys, trace: discoveryStep ? [discoveryStep, step] : [step] };
  })));

  // Decode a token locally (no signature verification happens here — the resource AS does that):
  // split the JWT, base64url-decode header + payload, and report whether the header's kid/x5t
  // matches a key in the runtime's JWKS. This is the "what did PF actually sign" teaching view.
  app.post('/api/decode', wrap(current(async (req) => {
    const pf = req.pf;
    const outbound = req.outbound;
    const token = str((req.body || {}).token);
    if (!token) throw new LabError('missing_field', 'token is required', 400);
    const parts = token.split('.');
    if (parts.length < 2) throw new LabError('bad_token', 'Not a JWT (expected three dot-separated parts)', 400);
    const b64 = (p) => { const pad = p + '='.repeat((4 - (p.length % 4)) % 4); return JSON.parse(Buffer.from(pad, 'base64url').toString('utf8')); };
    let header, claims;
    try { header = b64(parts[0]); claims = b64(parts[1]); } catch { throw new LabError('bad_token', 'Header or payload is not valid base64url JSON', 400); }
    const { metadata, step: discoveryStep } = await req.pf.discover({ traceId: newTraceId() });
    const url = metadata.jwksUri || `${settingsFor(req).runtimeUrl()}/pf/JWKS`;
    const result = await outbound.call(url, { headers: { Accept: 'application/json' }, traceId: newTraceId() });
    const jwksKeys = (result.json?.keys || []).map((k) => ({ kid: k.kid, kty: k.kty, alg: k.alg, use: k.use, x5t: k.x5t, n: k.n, e: k.e, x5c: k.x5c }));
    const kidMatch = header.kid ? jwksKeys.some((k) => k.kid === header.kid) : null;
    const x5tMatch = header.x5t ? jwksKeys.some((k) => k.x5t === header.x5t) : null;
    return { header, claims, signaturePart: parts[2] ? `${parts[2].length} chars` : null, jwksKeys, kidMatch, x5tMatch,
      trace: discoveryStep ? [discoveryStep, { id: 'decode', title: 'Decode the token against the runtime JWKS', request: { method: 'POST', url: '/api/decode' }, response: { status: 200, body: { kidMatch, x5tMatch } } }] : [] };
  })));

  app.post('/api/reset', wrap((req) => ({ ok: true, workspace: req.session.workspace, ...sessions.reset(req.session) })));
  app.post('/api/workspaces/:workspace/reset', wrap(async (req) => {
    if (!validWorkspace(req.params.workspace)) throw new LabError('bad_workspace', 'The workspace id is lowercase letters, digits and hyphens (1 to 32 characters)', 400);
    return { ok: true, workspace: req.params.workspace, ...sessions.resetWorkspace(req.params.workspace) };
  }));
  app.get('/api/workspaces', wrap((req) => ({ current: req.session.workspace, default: DEFAULT_WORKSPACE })));

  // The built web UI, when it exists. Registered last so it never shadows an API route.
  if (fs.existsSync(path.join(webDist, 'index.html'))) {
    app.use(express.static(webDist, { index: 'index.html' }));
    app.get(/^\/(?!api(\/|$)).*/, (req, res) => res.sendFile(path.join(webDist, 'index.html')));
  }

  app.use((req, res) => res.status(404).json({ error: 'not_found' }));
  app.use(errorHandler);
  return app;
}
