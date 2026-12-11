import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp, DEMO, errorHandler } from '../src/app.js';
import { createFakePf, USER, AC, RESOURCE, INTROSPECT, RESOURCE_URI, ID_JAG } from './fakepf.js';

// Act 1 as the page does it: open the pi.flow, then submit the credentials. Returns the submit response.
async function act1Flow(call, { scope = 'openid', clientId = AC.clientId, clientSecret = AC.clientSecret, password = USER.password, username = USER.username } = {}) {
  const start = await call('/api/flow/act1', { username, scope, clientId, clientSecret });
  if (!start.body?.flowStarted) return start;
  return call('/api/flow/act1', { flowId: start.body.flowId, username, password, scope, clientId, clientSecret });
}
import { validateRuntimeUrl, SettingsError } from '../src/settings.js';
import { assertAllowed } from '../src/outbound.js';

const start = async (pfOptions = {}) => {
  const pf = await createFakePf(pfOptions);
  // Reserve an ephemeral port first: the app's Host allow-list is built from the port, so the port must be
  // known before createApp. The placeholder is closed immediately; the port is ours for this test.
  const placeholder = http.createServer();
  await new Promise((done) => placeholder.listen(0, '127.0.0.1', done));
  const port = placeholder.address().port;
  await new Promise((done) => placeholder.close(done));
  const app = createApp({ port, defaultRuntimeUrl: pf.origin, env: { ...process.env, ...(pfOptions.env || {}) } });
  const server = app.listen(port, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  const base = `http://127.0.0.1:${port}`;
  return { pf, server, app, base, close: async () => { await new Promise((d) => server.close(d)); await pf.close(); } };
};

const post = async (base, path, body, headers = {}) => {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base, ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json(), headers: res.headers };
};
const get = async (base, path, headers = {}) => {
  // Raw http.request so a Host header can be set explicitly (undici refuses to override it).
  const url = new URL(`${base}${path}`);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: url.hostname, port: url.port, path: url.pathname + url.search, headers: { ...headers, Host: headers.Host || url.host } }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let body = null;
        try { body = JSON.parse(raw); } catch { /* non-JSON */ }
        resolve({ status: res.statusCode, body, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.end();
  });
};
const cookieOf = (headers) => headers.get('set-cookie')?.split(';')[0] || '';

test('health returns the demo-health/1 shape', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const r = await get(ctx.base, '/api/health', { Host: new URL(ctx.base).host });
  assert.equal(r.status, 200);
  assert.equal(r.body.schema, 'demo-health/1');
  assert.equal(r.body.demo.id, DEMO.id);
  assert.ok(r.body.at);
  assert.ok(r.body.state);
  assert.ok(r.body.runtime);
});

test('info exposes the runtime and default', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const r = await get(ctx.base, '/api/info', { Host: new URL(ctx.base).host });
  assert.equal(r.body.runtimeUrl, ctx.pf.origin);
  assert.ok(r.body.demo);
});

test('settings validation: rejects non-https non-loopback, accepts https and loopback http', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  const bad = await post(ctx.base, '/api/settings', { runtimeUrl: 'http://runtime.example' }, { Host: host });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'invalid_setting');
  const good = await post(ctx.base, '/api/settings', { runtimeUrl: 'https://runtime.example' }, { Host: host });
  assert.equal(good.status, 200);
  assert.equal(good.body.runtimeUrl, 'https://runtime.example');
  const loop = await post(ctx.base, '/api/settings', { runtimeUrl: 'http://127.0.0.1:9031' }, { Host: host });
  assert.equal(loop.status, 200);
  // Restore the fake PF so the flow tests keep hitting it.
  const restore = await post(ctx.base, '/api/settings', { runtimeUrl: ctx.pf.origin }, { Host: host });
  assert.equal(restore.status, 200);
});

test('recorded trace is read-only and empty before a step has run', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const r = await post(ctx.base, '/api/trace/last', { step: 'redeem' }, { Host: new URL(ctx.base).host });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { trace: [] });
  assert.equal(ctx.pf.hops.length, 0, 'reading a trace must not submit to PF');
});

test('full happy flow: act1 password+refresh, act2 all three exchange variants, act3 redeem+introspect, jwks', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  const jar = {};

  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, ...(jar.cookie ? { Cookie: jar.cookie } : {}) });
    const cookie = r.headers.get('set-cookie');
    if (cookie) jar.cookie = cookie.split(';')[0];
    return r;
  };

  // Act 1 (pi.flow, two phases): open the flow, then submit the credentials
  const start1 = await call('/api/flow/act1', { username: USER.username, scope: 'openid profile', clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(start1.status, 200, JSON.stringify(start1.body));
  assert.equal(start1.body.flowStarted, true);
  assert.match(start1.body.status, /USERNAME_PASSWORD_REQUIRED/);
  const act1 = await call('/api/flow/act1', { flowId: start1.body.flowId, username: USER.username, password: USER.password, scope: 'openid profile', clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(act1.status, 200, JSON.stringify(act1.body));
  assert.ok(act1.body.tokens.accessToken);
  assert.ok(act1.body.tokens.refreshToken);
  assert.ok(act1.body.tokens.idToken);
  assert.ok(Array.isArray(act1.body.trace) && act1.body.trace.length === 3); // pi.flow credentials, authorization-code exchange, then refresh
  for (const s of act1.body.trace) {
    assert.match(s.request.headers.traceparent, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  }

  // Act 2, all three subject variants
  const expected = { id_token: act1.body.tokens.idToken.claims, access_token: act1.body.tokens.accessToken.claims };
  for (const kind of ['id_token', 'refresh_token', 'access_token']) {
    const act2 = await call('/api/flow/act2', { subjectKind: kind, resource: RESOURCE_URI, scope: 'bank.read', clientId: AC.clientId, clientSecret: AC.clientSecret });
    assert.equal(act2.status, 200, `${kind}: ${JSON.stringify(act2.body)}`);
    assert.ok(act2.body.idJag);
    assert.equal(act2.body.idJagHeader.typ, 'oauth-id-jag+jwt');
    assert.ok(act2.body.idJagClaims.iss);
    assert.ok(act2.body.idJagClaims.aud);
    assert.ok(act2.body.idJagClaims.sub);
    assert.ok(act2.body.idJagClaims.exp);
    if (expected[kind]) assert.equal(act2.body.idJagClaims.sub, expected[kind].sub);
    assert.equal(act2.body.tokenType, 'urn:ietf:params:oauth:token-type:id-jag');
  }

  // Act 3a redeem (session still holds the last ID-JAG)
  const redeem = await call('/api/flow/act3/redeem', { clientId: RESOURCE.clientId, clientSecret: RESOURCE.clientSecret, scope: 'bank.read' });
  assert.equal(redeem.status, 200, JSON.stringify(redeem.body));
  assert.ok(redeem.body.tokens.accessToken);
  const recordedRedeem = await call('/api/trace/last', { step: 'redeem' });
  assert.deepEqual(recordedRedeem.body.trace, redeem.body.trace);
  assert.deepEqual((await call('/api/trace/last', { step: 'introspect' })).body, { trace: [] }, 'a different act must not be presented as the introspection trace');

  // Act 3b introspection
  const intro = await call('/api/flow/act3/introspect', { clientId: INTROSPECT.clientId, clientSecret: INTROSPECT.clientSecret });
  assert.equal(intro.status, 200, JSON.stringify(intro.body));
  assert.equal(intro.body.introspection.active, true);
  assert.deepEqual((await call('/api/trace/last', { step: 'introspect' })).body.trace, intro.body.trace);
  assert.deepEqual((await call('/api/trace/last', { step: 'redeem' })).body.trace, redeem.body.trace, 'introspection must not discard the recorded redeem');
  assert.deepEqual((await call('/api/trace/last', { step: '__proto__' })).body, { trace: [] }, 'unexpected keys are not session-store lookups');

  // JWKS
  const jwks = await get(ctx.base, '/api/jwks', { Host: host });
  assert.equal(jwks.status, 200, JSON.stringify(jwks.body));
  assert.ok(Array.isArray(jwks.body.keys) && jwks.body.keys.length > 0);
});

test('local prerequisites and a failed act1 do not fabricate an empty run; both sign-in phases share one run', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  const jar = {};
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, ...(jar.cookie ? { Cookie: jar.cookie } : {}) });
    const cookie = r.headers.get('set-cookie');
    if (cookie) jar.cookie = cookie.split(';')[0];
    return r;
  };
  const missing = await call('/api/flow/act2', { subjectKind: 'id_token', clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(missing.status, 409);
  assert.equal(missing.body.error, 'no_subject_token');
  assert.equal('runId' in missing.body, false);
  assert.equal(ctx.pf.hops.length, 0);
  const start1 = await call('/api/flow/act1', { scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(start1.body.flowStarted, true);
  const finish = await call('/api/flow/act1', { flowId: start1.body.flowId, username: USER.username, password: USER.password, scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(finish.status, 200);
  assert.equal(start1.body.runId, undefined, 'phase 1 is not a completed evidence run');
  assert.deepEqual(finish.body.hops.map((hop) => hop.response.status), [200, 200, 200, 200]);
  assert.deepEqual(finish.body.hops.map((hop) => hop.kind), ['sign-in', 'sign-in', 'sign-in', 'sign-in']);
  assert.deepEqual(finish.body.trace.map((hop) => hop.id), ['act1-piflow-credentials', 'act1-token', 'act1-refresh'], 'the public phase-2 trace retains credentials, code exchange and refresh');
  assert.match(finish.body.trace[0].request.url, /\/pf-ws\/authn\/flows\//);
  assert.equal(finish.body.trace[0].request.params.username, USER.username);
  assert.equal(finish.body.trace[0].response.status, 200);
  assert.deepEqual(finish.body.record.rows.map((row) => row.detail?.step).filter(Boolean), ['act1-piflow-start', 'act1-piflow-credentials', 'act1-token', 'act1-refresh'], 'the run record retains every actual call in order');
  assert.equal(finish.body.runId.length, 32);
  assert.equal(finish.body.record.runId, '<id>', 'the shared record masks the correlation id');
  const refused = await act1Flow(call, { password: 'wrong' });
  assert.equal(refused.status, 401);
  assert.equal(refused.body.failed, true);
  assert.equal(refused.body.hops.at(-1).verdict, 'deny');
  assert.equal(refused.body.record.rows.some((row) => row.origin === 'logged' || row.origin === 'simulated'), false);
});

test('local LabErrors retain their JSON response without a protocol run', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  let cookie = '';
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, ...(cookie ? { Cookie: cookie } : {}) });
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
    return r;
  };
  const cases = [
    ['Act4 case', '/api/flow/act4/does-not-exist', {}, 404, 'unknown_case'],
    ['Act4 secret', '/api/flow/act4/invalid_grant', { clientId: 'custom' }, 400, 'missing_field'],
    ['act2', '/api/flow/act2', { subjectKind: 'id_token', clientId: AC.clientId, clientSecret: AC.clientSecret }, 409, 'no_subject_token'],
    ['bad subjectKind', '/api/flow/act2', {}, 400, 'bad_subject_kind'],
    ['Act2 secret', '/api/flow/act2', { subjectKind: 'id_token', clientId: 'custom' }, 400, 'missing_field'],
    ['Act3 redeem', '/api/flow/act3/redeem', { clientId: RESOURCE.clientId, clientSecret: RESOURCE.clientSecret }, 409, 'no_id_jag'],
    ['Act3 introspect', '/api/flow/act3/introspect', { clientId: INTROSPECT.clientId, clientSecret: INTROSPECT.clientSecret }, 409, 'no_token'],
    ['Act1 foreign flow', '/api/flow/act1', { flowId: 'foreign', password: 'synthetic-password' }, 409, 'flow_mismatch'],
  ];
  for (const [label, path, body, status, error] of cases) {
    const result = await call(path, body);
    assert.equal(result.status, status, `${label}: ${JSON.stringify(result.body)}`);
    assert.equal(result.body.error, error, label);
    for (const key of ['runId', 'hops', 'record', 'failed']) assert.equal(key in result.body, false, `${label} fabricates ${key}`);
  }
  const started = await call('/api/flow/act1', { scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const emptyPassword = await call('/api/flow/act1', { flowId: started.body.flowId, password: '' });
  assert.equal(emptyPassword.status, 400, JSON.stringify(emptyPassword.body));
  assert.equal(emptyPassword.body.error, 'missing_field');
  for (const key of ['runId', 'hops', 'record', 'failed']) assert.equal(key in emptyPassword.body, false);
  const mismatched = await call('/api/flow/act1', { flowId: 'foreign', password: 'synthetic-password' });
  assert.equal(mismatched.status, 409, JSON.stringify(mismatched.body));
  assert.equal(mismatched.body.error, 'flow_mismatch');
  for (const key of ['runId', 'hops', 'record', 'failed']) assert.equal(key in mismatched.body, false);
  const completed = await call('/api/flow/act1', { flowId: started.body.flowId, username: USER.username, password: USER.password, scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(completed.status, 200, JSON.stringify(completed.body));
  assert.equal(completed.body.hops.length, 4, 'local errors leave the parked sign-in usable');
  const failedStart = await call('/api/flow/act1', { scope: 'invalid-scope', clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(failedStart.status, 502, JSON.stringify(failedStart.body));
  assert.equal(failedStart.body.error, 'act1_start_failed');
  assert.equal(failedStart.body.hops.length, 1);
  assert.equal(failedStart.body.failed, true);
});

test('a failing read-only JWKS request retains its JSON error without a stored evidence session', async (t) => {
  const ctx = await start({ failJwks: true });
  t.after(() => ctx.close());
  const response = await get(ctx.base, '/api/jwks');
  assert.equal(response.status, 502, JSON.stringify(response.body));
  assert.equal(response.body.error, 'jwks_failed');
  for (const key of ['runId', 'hops', 'record', 'failed']) assert.equal(key in response.body, false);
});

test('an unrelated JWKS failure cannot consume the pending sign-in run', async (t) => {
  const ctx = await start({ failJwks: true });
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  let cookie = '';
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, ...(cookie ? { Cookie: cookie } : {}) });
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
    return r;
  };
  const started = await call('/api/flow/act1', { scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(started.status, 200);
  const failure = await get(ctx.base, '/api/jwks', { Host: host, Cookie: cookie });
  assert.equal(failure.status, 502, JSON.stringify(failure.body));
  assert.equal(failure.body.error, 'jwks_failed');
  assert.equal(failure.body.runId, undefined, 'an unadmitted inspector request must not finish a flow run');
  const completed = await call('/api/flow/act1', { flowId: started.body.flowId, username: USER.username, password: USER.password, scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(completed.status, 200, JSON.stringify(completed.body));
  assert.equal(completed.body.hops.length, 4);
  assert.ok(completed.body.runId);
  assert.equal(completed.body.failed, false);
});

test('local no-trace validation errors do not consume active-run slots or pending evidence', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  let cookie = '';
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, ...(cookie ? { Cookie: cookie } : {}) });
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
    return r;
  };
  const started = await call('/api/flow/act1', { scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(started.status, 200);
  for (let index = 0; index < 24; index += 1) {
    const local = await call('/api/flow/act4/does-not-exist', {});
    assert.equal(local.status, 404, JSON.stringify(local.body));
    assert.equal(local.body.error, 'unknown_case');
    assert.equal(local.body.runId, undefined);
  }
  const valid = await call('/api/flow/act4/invalid_grant', { clientId: RESOURCE.clientId, clientSecret: RESOURCE.clientSecret });
  assert.equal(valid.status, 200, JSON.stringify(valid.body));
  assert.ok(valid.body.runId, '24 rejected validations must not fill the active-run store');
  const completed = await call('/api/flow/act1', { flowId: started.body.flowId, username: USER.username, password: USER.password, scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(completed.status, 200, JSON.stringify(completed.body));
  assert.equal(completed.body.hops.length, 4, 'unrelated local failures keep the sign-in run parked');
});

test('unmatched action requests and unexpected failures discard only their own allocated runs', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  const session = await post(ctx.base, '/api/trace/last', { step: 'redeem' }, { Host: host });
  const cookie = cookieOf(session.headers);
  assert.ok(cookie);
  const unmatched = [
    ['GET', '/api/flow/act2'],
    ['POST', '/api/flow/act2/unmatched'],
    ['POST', '/api/flow/act3/redeem/unmatched'],
    ['POST', '/api/flow/act4/invalid_grant/unmatched'],
  ];
  for (let index = 0; index < 24; index += 1) {
    const [method, path] = unmatched[index % unmatched.length];
    const missing = method === 'GET'
      ? await get(ctx.base, path, { Host: host, Cookie: cookie })
      : await post(ctx.base, path, {}, { Host: host, Cookie: cookie });
    assert.equal(missing.status, 404, `${method} ${path}: ${JSON.stringify(missing.body)}`);
  }
  const warnings = [];
  const originalConsoleError = console.error;
  console.error = (...args) => warnings.push(args);
  t.after(() => { console.error = originalConsoleError; });
  for (let index = 0; index < 23; index += 1) {
    const ownHandle = { testHandle: index };
    const discarded = [];
    const res = { locals: { runAllocated: true, runHandle: ownHandle }, headersSent: false, status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
    await errorHandler(new Error('synthetic-unexpected-secret'), { session: { evidence: { discard(handle) { discarded.push(handle); } } } }, res, () => {});
    assert.equal(res.code, 500);
    assert.deepEqual(res.body, { error: 'server_error' });
    assert.deepEqual(discarded, [ownHandle], 'a generic error releases only its own request allocation');
  }
  const body = { subjectKind: 'id_token', subjectToken: 'synthetic-subject-token', resource: RESOURCE_URI, scope: 'bank.read', clientId: AC.clientId, clientSecret: AC.clientSecret };
  const valid = await post(ctx.base, '/api/flow/act2', body, { Host: host, Cookie: cookie });
  assert.equal(valid.status, 200, JSON.stringify(valid.body));
  assert.ok(valid.body.runId, 'unmatched GETs and unexpected failures must not consume active-run slots');
  assert.equal(ctx.pf.hops.length, 1, 'only the valid POST reaches PF');
  assert.equal(warnings.length, 23);
});

test('a refused sign-in, repeated refusal, and successful retry each return their own complete run evidence', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  let cookie = '';
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, ...(cookie ? { Cookie: cookie } : {}) });
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
    return r;
  };
  const started = await call('/api/flow/act1', { scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret });
  const submit = (password) => call('/api/flow/act1', { flowId: started.body.flowId, username: USER.username, password, scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret });
  const refused = await submit('wrong');
  assert.equal(refused.status, 401);
  assert.equal(refused.body.failed, true);
  assert.equal(refused.body.hops.length, 2);
  const refusedAgain = await submit('wrong-again');
  assert.equal(refusedAgain.status, 401, JSON.stringify(refusedAgain.body));
  assert.equal(refusedAgain.body.failed, true);
  assert.equal(refusedAgain.body.hops.length, 2);
  assert.ok(refusedAgain.body.runId);
  assert.notEqual(refusedAgain.body.runId, refused.body.runId);
  const retried = await submit(USER.password);
  assert.equal(retried.status, 200, JSON.stringify(retried.body));
  assert.equal(retried.body.failed, false, JSON.stringify(retried.body));
  assert.ok(retried.body.runId);
  assert.notEqual(retried.body.runId, refused.body.runId);
  assert.notEqual(retried.body.runId, refusedAgain.body.runId);
  assert.equal(retried.body.hops.length, 4);
  assert.equal(retried.body.record.rows.some((row) => row.origin === 'response'), true);
});

test('a non-400 credential rejection publishes a fresh retry run and usable session tokens', async (t) => {
  const ctx = await start({ failCredentialStatus: 401 });
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  let cookie = '';
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, Cookie: cookie });
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
    return r;
  };
  const credentials = { username: USER.username, password: USER.password, scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret };
  const started = await call('/api/flow/act1', credentials);
  const rejected = await call('/api/flow/act1', { ...credentials, flowId: started.body.flowId });
  assert.equal(rejected.status, 502);
  assert.equal(rejected.body.error, 'act1_failed');
  assert.equal(rejected.body.hops.at(-1).response.status, 401);
  const retried = await call('/api/flow/act1', { ...credentials, flowId: started.body.flowId });
  assert.equal(retried.status, 200, JSON.stringify(retried.body));
  assert.equal(retried.body.runId.length, 32, 'a finished handle must not be reused for a retry');
  assert.notEqual(retried.body.runId, rejected.body.runId);
  assert.equal(retried.body.hops.length, 4);
  const exchanged = await call('/api/flow/act2', { subjectKind: 'id_token', resource: RESOURCE_URI, clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(exchanged.status, 200, JSON.stringify(exchanged.body));
  assert.ok(exchanged.body.idJag);
});

test('a refresh refusal finishes Act 1 as failed, commits no partial tokens, and permits a complete retry', async (t) => {
  const ctx = await start({ failRefreshStatus: 400 });
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  let cookie = '';
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, ...(cookie ? { Cookie: cookie } : {}) });
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
    return r;
  };
  const credentials = { username: USER.username, password: USER.password, scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret };
  const started = await call('/api/flow/act1', credentials);
  const rejected = await call('/api/flow/act1', { ...credentials, flowId: started.body.flowId });
  assert.equal(rejected.status, 502, JSON.stringify(rejected.body));
  assert.equal(rejected.body.error, 'act1_refresh_failed');
  assert.equal(rejected.body.failed, true);
  assert.equal(rejected.body.trace.at(-1).id, 'act1-refresh');
  assert.equal(rejected.body.trace.at(-1).response.status, 400);
  assert.equal(rejected.body.hops.at(-1).response.status, 400, 'the Run file retains the failed refresh');
  assert.equal(rejected.body.record.source, 'real');
  assert.equal(rejected.body.tokens, undefined, 'a partial authorization-code result is not exposed as success');
  const unavailable = await call('/api/flow/act2', { subjectKind: 'id_token', resource: RESOURCE_URI, clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(unavailable.status, 409);
  assert.equal(unavailable.body.error, 'no_subject_token', 'no partial ID token was committed');
  const restarted = await call('/api/flow/act1', credentials);
  assert.equal(restarted.status, 200, JSON.stringify(restarted.body));
  assert.notEqual(restarted.body.flowId, started.body.flowId);
  const retried = await call('/api/flow/act1', { ...credentials, flowId: restarted.body.flowId });
  assert.equal(retried.status, 200, JSON.stringify(retried.body));
  assert.notEqual(retried.body.runId, rejected.body.runId);
  assert.equal(retried.body.hops.length, 4);
  assert.ok(retried.body.tokens.idToken);
});

test('a refresh transport error keeps the available Act 1 trace with its failed run', async (t) => {
  const ctx = await start({ interruptRefresh: true });
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  let cookie = '';
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, ...(cookie ? { Cookie: cookie } : {}) });
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
    return r;
  };
  const credentials = { username: USER.username, password: USER.password, scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret };
  const started = await call('/api/flow/act1', credentials);
  const rejected = await call('/api/flow/act1', { ...credentials, flowId: started.body.flowId });
  assert.equal(rejected.status, 502, JSON.stringify(rejected.body));
  assert.equal(rejected.body.error, 'outbound_unreachable');
  assert.equal(rejected.body.failed, true);
  assert.deepEqual(rejected.body.trace.map((step) => step.id), ['act1-piflow-start', 'act1-piflow-credentials', 'act1-token']);
  assert.equal(rejected.body.hops.length, 3);
  assert.equal(rejected.body.record.source, 'real');
  assert.equal(rejected.body.tokens, undefined);
});

test('wrong-state and incomplete-flow retries each publish a fresh complete run', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  let cookie = '';
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, Cookie: cookie });
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
    return r;
  };
  const credentials = { username: USER.username, password: USER.password, scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret };
  for (const [outcome, status, error] of [['bad-state', 502, 'act1_failed'], ['incomplete', 409, 'act1_step_unsupported']]) {
    const started = await call('/api/flow/act1', credentials);
    ctx.pf.rejectSubmission(outcome);
    const rejected = await call('/api/flow/act1', { ...credentials, flowId: started.body.flowId });
    assert.equal(rejected.status, status, JSON.stringify(rejected.body));
    assert.equal(rejected.body.error, error);
    assert.ok(rejected.body.runId);
    const retried = await call('/api/flow/act1', { ...credentials, flowId: started.body.flowId });
    assert.equal(retried.status, 200, `${outcome}: ${JSON.stringify(retried.body)}`);
    assert.equal(retried.body.runId?.length, 32, `${outcome}: a finished run must not be reused`);
    assert.notEqual(retried.body.runId, rejected.body.runId);
    assert.equal(retried.body.hops?.length, 4);
    assert.equal(retried.body.failed, false);
  }
});

test('an overlapping sign-in cannot mix flow evidence or clear the newer flow', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  let cookie = '';
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, Cookie: cookie });
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
    return r;
  };
  const credentials = { username: USER.username, password: USER.password, scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret };
  const first = await call('/api/flow/act1', credentials);
  assert.equal(first.status, 200);
  ctx.pf.delaySubmission(first.body.flowId);
  const firstPending = call('/api/flow/act1', { ...credentials, flowId: first.body.flowId });
  const deadline = Date.now() + 1_000;
  while (ctx.pf.receivedSubmission(first.body.flowId) < 1 && Date.now() < deadline) await new Promise((done) => setTimeout(done, 5));
  assert.equal(ctx.pf.receivedSubmission(first.body.flowId), 1);
  const duplicatePending = call('/api/flow/act1', { ...credentials, flowId: first.body.flowId });
  const duplicate = await Promise.race([duplicatePending, new Promise((done) => setTimeout(() => done({ status: 0, body: { error: 'test_timeout' } }), 250))]);
  t.after(() => ctx.pf.releaseSubmission(first.body.flowId));
  assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));
  assert.equal(duplicate.body.error, 'act1_in_progress', 'a duplicate must not take the first request handle');
  assert.equal(duplicate.body.runId, undefined);
  const second = await call('/api/flow/act1', credentials);
  assert.equal(second.status, 200);
  assert.notEqual(second.body.flowId, first.body.flowId);
  ctx.pf.releaseSubmission(first.body.flowId);
  const completedFirst = await firstPending;
  assert.equal(completedFirst.status, 200, JSON.stringify(completedFirst.body));
  assert.equal(completedFirst.body.hops[0].request.params.state, first.body.trace[0].request.params.state, 'the older response must retain its own authorize trace');
  assert.notEqual(completedFirst.body.hops[0].request.params.state, second.body.trace[0].request.params.state);
  const completedSecond = await call('/api/flow/act1', { ...credentials, flowId: second.body.flowId });
  assert.equal(completedSecond.status, 200, JSON.stringify(completedSecond.body));
  assert.equal(completedSecond.body.hops[0].request.params.state, second.body.trace[0].request.params.state, 'the older success must leave the newer flow parked');
  assert.equal(completedSecond.body.hops.length, 4);
  assert.notEqual(completedSecond.body.runId, completedFirst.body.runId);
});

test('concurrent sessions have independent recorded run ids and responses', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  const make = () => {
    let cookie = '';
    return async (path, body) => {
      const r = await post(ctx.base, path, body, { Host: host, ...(cookie ? { Cookie: cookie } : {}) });
      cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
      return { ...r, cookie };
    };
  };
  const [first, second] = await Promise.all([make(), make()].map((call) => call('/api/flow/act4/invalid_grant', { clientId: RESOURCE.clientId, clientSecret: RESOURCE.clientSecret })));
  assert.notEqual(first.body.runId, second.body.runId);
  assert.notEqual(first.cookie, second.cookie);
  assert.equal(first.body.pfError, 'invalid_grant');
  assert.equal(second.body.pfError, 'invalid_grant');
});

test('a credential refusal at the active-run cap returns its evidence without evicting a live action', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  let cookie = '';
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, ...(cookie ? { Cookie: cookie } : {}) });
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
    return r;
  };
  let flowId;
  for (let i = 0; i < 24; i += 1) {
    const response = await call('/api/flow/act1', { scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    flowId = response.body.flowId;
  }
  const refused = await call('/api/flow/act1', { flowId, password: 'synthetic-wrong-password', username: USER.username, scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret });
  // The current session's flow was opened by the 24th start; its response must not depend on parking another run.
  assert.equal(refused.status, 401, JSON.stringify(refused.body));
  assert.equal(refused.body.failed, true);
  assert.equal(refused.body.hops.length, 2);
});

test('a stale flow id has no evidence even when all remaining runs are active', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  let cookie = '';
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, ...(cookie ? { Cookie: cookie } : {}) });
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
    return r;
  };
  const starts = [];
  for (let i = 0; i < 24; i += 1) {
    const started = await call('/api/flow/act1', { scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    starts.push(started);
  }
  const before = ctx.pf.hops.length;
  const stale = await call('/api/flow/act1', { flowId: starts[0].body.flowId, username: USER.username, password: USER.password, scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, 'flow_mismatch');
  assert.equal(stale.body.runId, undefined, 'a stale local rejection never fabricates a late record');
  assert.deepEqual(Object.keys(stale.body).sort(), ['error', 'message'], 'the newest parked run is not consumed by stale evidence');
  assert.equal(ctx.pf.hops.length, before, 'flow validation happens before PF');
  const latest = await call('/api/flow/act1', { flowId: starts.at(-1).body.flowId, username: USER.username, password: USER.password, scope: 'openid', clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(latest.status, 200, JSON.stringify(latest.body));
  assert.equal(latest.body.runId.length, 32, 'a stale flow id must not consume the newest sign-in run');
  assert.equal(latest.body.hops.length, 4);
});

test('the active-run bound refuses new work before PF and retains every delayed response', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  const call = async (path, body, cookie) => {
    try { return await post(ctx.base, path, body, { Host: host, Cookie: cookie, signal: AbortSignal.timeout(250) }); }
    catch (error) { return { deadline: true, error: error.name }; }
  };
  const session = await post(ctx.base, '/api/trace/last', { step: 'redeem' }, { Host: host });
  const cookie = session.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie);
  ctx.pf.delayExchanges();
  const pending = [];
  const body = { subjectKind: 'id_token', subjectToken: 'synthetic-subject-token', resource: RESOURCE_URI, scope: 'bank.read', clientId: AC.clientId, clientSecret: AC.clientSecret };
  for (let i = 0; i < 24; i += 1) {
    pending.push(call('/api/flow/act2', body, cookie));
    await new Promise((done) => setImmediate(done));
  }
  const deadline = Date.now() + 1_000;
  while (ctx.pf.receivedExchanges() < 24 && Date.now() < deadline) await new Promise((done) => setTimeout(done, 5));
  assert.equal(ctx.pf.receivedExchanges(), 24, 'PF has 24 active exchanges');
  const before = ctx.pf.hops.length;
  const excess = await post(ctx.base, '/api/flow/act2', body, { Host: host, Cookie: cookie, signal: AbortSignal.timeout(1_000) });
  assert.equal(excess.status, 429, JSON.stringify(excess.body));
  assert.equal(excess.body.error, 'active_run_limit');
  assert.deepEqual(Object.keys(excess.body).sort(), ['error', 'message']);
  assert.equal(ctx.pf.hops.length, before, 'a rejected excess action must not call PF');
  ctx.pf.releaseExchanges();
  const responses = await Promise.all(pending);
  const ids = new Set();
  for (const [i, response] of responses.entries()) {
    assert.equal(response.status, 200, `${i}: ${JSON.stringify(response.body)}`);
    assert.equal(response.body.hops.length, 1);
    assert.equal(response.body.failed, false);
    assert.ok(response.body.record);
    ids.add(response.body.runId);
  }
  assert.equal(ids.size, 24, 'every active request keeps its own run, including the oldest');
});

test('Reset invalidates a first in-flight Act 2 or Act 4 response and its session mutations', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  const exchangeBody = { subjectKind: 'id_token', subjectToken: 'synthetic-first-subject', resource: RESOURCE_URI, scope: 'bank.read', clientId: AC.clientId, clientSecret: AC.clientSecret };
  ctx.pf.delayExchanges();
  const firstAct2 = post(ctx.base, '/api/flow/act2', exchangeBody, { Host: host, signal: AbortSignal.timeout(5_000) });
  for (let wait = 0; !ctx.pf.receivedExchanges() && wait < 2000; wait += 1) await new Promise((done) => setTimeout(done, 5));
  assert.equal(ctx.pf.receivedExchanges(), 1, 'delayed Act 2 reaches fake PF');
  // The initial action has not committed its browser cookie; this Reset has no session cookie either.
  const reset = await post(ctx.base, '/api/reset', {}, { Host: host });
  assert.equal(reset.status, 200, JSON.stringify(reset.body));
  ctx.pf.releaseExchanges();
  const staleAct2 = await firstAct2;
  assert.equal(staleAct2.status, 409, JSON.stringify(staleAct2.body));
  assert.equal(staleAct2.body.error, 'session_reset');
  for (const key of ['runId', 'hops', 'record', 'idJag', 'trace']) assert.equal(staleAct2.body[key], undefined, `reset Act 2 publishes ${key}`);
  const resetCookie = cookieOf(reset.headers);
  assert.ok(resetCookie);
  const noJag = await post(ctx.base, '/api/flow/act3/redeem', { clientId: RESOURCE.clientId, clientSecret: RESOURCE.clientSecret }, { Host: host, Cookie: resetCookie });
  assert.equal(noJag.body.error, 'no_id_jag', 'a late exchange must not restore the ID-JAG after Reset');
  const noSecret = await post(ctx.base, '/api/flow/act4/invalid_grant', { clientId: 'unregistered-reset-check' }, { Host: host, Cookie: resetCookie });
  assert.equal(noSecret.body.error, 'missing_field', 'a late exchange must not restore stored client secrets');

  ctx.pf.delayExchanges();
  const firstAct4 = post(ctx.base, '/api/flow/act4/invalid_target', { subjectToken: 'synthetic-first-subject', clientId: AC.clientId, clientSecret: AC.clientSecret }, { Host: host, signal: AbortSignal.timeout(5_000) });
  for (let wait = 0; ctx.pf.receivedExchanges() !== 1 && wait < 2000; wait += 1) await new Promise((done) => setTimeout(done, 5));
  assert.equal(ctx.pf.receivedExchanges(), 1, 'delayed Act 4 reaches fake PF');
  const workspaceReset = await post(ctx.base, '/api/workspaces/default/reset', {}, { Host: host });
  assert.equal(workspaceReset.status, 200, JSON.stringify(workspaceReset.body));
  ctx.pf.releaseExchanges();
  const staleAct4 = await firstAct4;
  assert.equal(staleAct4.status, 409, JSON.stringify(staleAct4.body));
  assert.equal(staleAct4.body.error, 'session_reset');
  assert.deepEqual(Object.keys(staleAct4.body).sort(), ['error', 'message'], 'Reset publishes no stale refusal evidence');
});

test('the standard issued_token response is masked in Act 2 trace and evidence, including opaque tokens', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  let cookie = '';
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, ...(cookie ? { Cookie: cookie } : {}) });
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
    return r;
  };
  await act1Flow(call, { scope: 'openid' });
  const exchanged = await call('/api/flow/act2', { subjectKind: 'id_token', resource: RESOURCE_URI, scope: 'bank.read', clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(exchanged.status, 200, JSON.stringify(exchanged.body));
  assert.ok(exchanged.body.runId);
  assert.equal(exchanged.body.idJag.kind, 'JWT');
  const rawIssued = exchanged.body.trace[0].response.body.issued_token;
  assert.equal(typeof rawIssued, 'object');
  assert.equal(rawIssued.kind, 'JWT');
  assert.equal(rawIssued.masked.endsWith('...esig'), true);
  assert.deepEqual(exchanged.body.hops[0].response.body.issued_token, rawIssued);
  assert.equal(JSON.stringify(exchanged.body).includes(ctx.pf.lastIssuedToken()), false, 'raw JWT issued token leaked into the response');
  await ctx.close();
  const opaqueCtx = await start({ opaqueIdJag: true });
  t.after(() => opaqueCtx.close());
  const opaqueHost = new URL(opaqueCtx.base).host;
  let opaqueCookie = '';
  const opaqueCall = async (path, body) => {
    const r = await post(opaqueCtx.base, path, body, { Host: opaqueHost, ...(opaqueCookie ? { Cookie: opaqueCookie } : {}) });
    opaqueCookie = r.headers.get('set-cookie')?.split(';')[0] || opaqueCookie;
    return r;
  };
  const second = await opaqueCall('/api/flow/act2', { subjectKind: 'id_token', subjectToken: 'synthetic-subject-token', resource: RESOURCE_URI, scope: 'bank.read', clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.idJag.kind, 'opaque');
  const opaque = opaqueCtx.pf.lastIssuedToken();
  assert.equal(JSON.stringify(second.body).includes(opaque), false, 'opaque issued token leaked into the response');
});

test('act4 refusal cases surface PingFederate errors', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  const jar = {};
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, ...(jar.cookie ? { Cookie: jar.cookie } : {}) });
    const cookie = r.headers.get('set-cookie');
    if (cookie) jar.cookie = cookie.split(';')[0];
    return r;
  };

  const act1 = await act1Flow(call, { scope: 'openid' });
  assert.equal(act1.status, 200);

  // unauthorized_client: a third, valid client (the introspection client) redeems the ID-JAG; PF authenticates it
  // but refuses the grant because only the resource client may redeem.
  const act2 = await call('/api/flow/act2', { subjectKind: 'id_token', resource: RESOURCE_URI, scope: 'bank.read', clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(act2.status, 200);
  const wrong = await call('/api/flow/act4/unauthorized_client', { clientId: INTROSPECT.clientId, clientSecret: INTROSPECT.clientSecret });
  assert.equal(wrong.status, 200);
  assert.equal(wrong.body.pfError, 'unauthorized_client');

  // invalid_target: wrong resource
  const target = await call('/api/flow/act4/invalid_target', { clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(target.status, 200);
  assert.equal(target.body.pfError, 'invalid_target');

  // invalid_grant: garbage assertion
  const grant = await call('/api/flow/act4/invalid_grant', { clientId: RESOURCE.clientId, clientSecret: RESOURCE.clientSecret });
  assert.equal(grant.status, 200);
  assert.equal(grant.body.pfError, 'invalid_grant');
  assert.equal(grant.body.refused, true);

  // access_denied: scope outside the client's allowlist -> the GRANT is refused
  const denied = await call('/api/flow/act4/access_denied', { clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(denied.status, 200);
  assert.equal(denied.body.pfError, 'invalid_scope');

  // unknown case -> 404
  assert.equal((await call('/api/flow/act4/nope', {})).status, 404);
});

test('a PF success for an Act 4 probe is not called a refusal', async (t) => {
  const ctx = await start({ permitInvalidTarget: true });
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  let cookie = '';
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, ...(cookie ? { Cookie: cookie } : {}) });
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
    return r;
  };
  assert.equal((await act1Flow(call, { scope: 'openid' })).status, 200);
  const accepted = await call('/api/flow/act4/invalid_target', { clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.pfStatus, 200);
  assert.equal(accepted.body.pfError, null);
  assert.equal(accepted.body.refused, false);
  assert.equal(accepted.body.hops[0].response.status, 200);
  assert.equal(accepted.body.hops[0].verdict, 'ok');
});

test('client secrets never appear in any trace, response or error body (redaction)', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  const jar = {};
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, ...(jar.cookie ? { Cookie: jar.cookie } : {}) });
    const cookie = r.headers.get('set-cookie');
    if (cookie) jar.cookie = cookie.split(';')[0];
    return r;
  };
  const secrets = [AC.clientSecret, RESOURCE.clientSecret, INTROSPECT.clientSecret];
  const act1 = await act1Flow(call, { scope: 'openid' });
  assert.equal(act1.status, 200);
  await call('/api/flow/act2', { subjectKind: 'id_token', resource: RESOURCE_URI, scope: 'bank.read', clientId: AC.clientId, clientSecret: AC.clientSecret });
  const refusedRedeem = await call('/api/flow/act3/redeem', { clientId: INTROSPECT.clientId, clientSecret: INTROSPECT.clientSecret });
  assert.equal(refusedRedeem.body.redeemRefusal, true);
  assert.deepEqual((await call('/api/trace/last', { step: 'redeem' })).body.trace, refusedRedeem.body.trace, 'a refused Act 3 redeem remains available as a trace');
  const redeem = await call('/api/flow/act3/redeem', { clientId: RESOURCE.clientId, clientSecret: RESOURCE.clientSecret });
  assert.equal(redeem.status, 200);
  const intro = await call('/api/flow/act3/introspect', { clientId: INTROSPECT.clientId, clientSecret: INTROSPECT.clientSecret });
  assert.equal(intro.status, 200);
  const failed = await act1Flow(call, { password: 'wrong' });
  const every = JSON.stringify([act1.body, redeem.body, intro.body, failed.body]);
  for (const secret of secrets) assert.ok(!every.includes(secret), 'a client secret leaked into a response');
  // The password grant's Basic header is redacted too.
  // The password grant's Basic credential is redacted: the scheme stays, the credential never does.
  assert.ok(!/Basic [^<]/.test(every));
});

test('proxied Host and Origin (any port, same name) are accepted behind the lab-proxy', async (t) => {
  const ctx = await start({ env: { LAB_ALLOWED_HOSTS: 'idjag-runner.local.ping-devops.com' } });
  t.after(() => ctx.close());
  // Simulate the lab-proxy: Host rewritten to name:PORT, browser Origin keeping :8443.
  const r = await post(ctx.base, '/api/settings', { runtimeUrl: ctx.pf.origin }, {
    Host: 'idjag-runner.local.ping-devops.com:4780',
    Origin: 'https://idjag-runner.local.ping-devops.com:8443',
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const health = await get(ctx.base, '/api/health', { Host: 'idjag-runner.local.ping-devops.com:4780' });
  assert.equal(health.status, 200);
  // A different host name is still refused.
  const evil = await get(ctx.base, '/api/health', { Host: 'evil.example:4780' });
  assert.equal(evil.status, 403);
});

test('host check, cross-origin writes and non-JSON writes are refused', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  // A raw socket writes so the Host header can be forged (undici refuses to override Host).
  const evil = await new Promise((resolve) => {
    const req = http.request({ hostname: '127.0.0.1', port: new URL(ctx.base).port, path: '/api/flow/act1', method: 'POST', setHost: false, headers: { Host: 'evil.example', 'Content-Type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.end('{}');
  });
  assert.equal(evil, 403);
  const cross = await post(ctx.base, '/api/flow/act1', {}, { Host: host, Origin: 'https://evil.example' });
  assert.equal(cross.status, 403);
  const form = await post(ctx.base, '/api/flow/act1', {}, { Host: host, Origin: ctx.base, 'Content-Type': 'application/x-www-form-urlencoded' });
  assert.equal(form.status, 415);
});

test('netguard: the running app makes zero outbound attempts to non-configured origins', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  const before = { ...ctx.app.locals.netguard.stats() };
  const host2 = new URL(ctx.base).host;
  await post(ctx.base, '/api/settings', { runtimeUrl: 'https://somewhere-else.example' }, { Host: host2 });
  await post(ctx.base, '/api/flow/act1', { username: 'u', password: 'p', clientId: 'c', clientSecret: 's' }, { Host: host2, Cookie: '' });
  const after = ctx.app.locals.netguard.stats();
  // Only calls to the configured runtime origin are attempted; the refused-elsewhere counter must be unchanged
  assert.equal(after.refused, before.refused, 'netguard should never see a refused attempt in normal flows');
  assert.ok(after.allowedCalls >= before.allowedCalls);
});

test('redaction pins: act1 password, returned refresh_token and act2 subject_token never appear in any trace', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  const jar = {};
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, ...(jar.cookie ? { Cookie: jar.cookie } : {}) });
    const cookie = r.headers.get('set-cookie');
    if (cookie) jar.cookie = cookie.split(';')[0];
    return r;
  };
  // Run act1 + act2 (refresh_token variant, so the raw subject_token is the raw refresh token) and serialize
  // every trace JSON in the responses. The fake PF's raw values are known here, so the raw values can be
  // asserted absent — not just that params look redacted.
  const rawResponses = [];
  const pfCalls = [];
  const act1 = await act1Flow(call, { scope: 'openid' });
  assert.equal(act1.status, 200);
  rawResponses.push(JSON.stringify(act1.body));
  // A raw refresh_token in the fake PF's format (the exact shape the lab's tokens carry).
  const rawRefreshToken = ctx.pf.mintRefreshToken();
  assert.ok(rawRefreshToken);
  const act2 = await call('/api/flow/act2', { subjectKind: 'refresh_token', resource: RESOURCE_URI, scope: 'bank.read', clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(act2.status, 200, JSON.stringify(act2.body));
  rawResponses.push(JSON.stringify(act2.body));
  const every = rawResponses.join('');
  // The raw secret values must never appear anywhere in any trace.
  assert.ok(!every.includes(USER.password), 'the act1 password value appears in a response/trace');
  assert.ok(!every.includes(rawRefreshToken), 'the raw refresh_token value appears in a response/trace');
  assert.ok(!every.includes(AC.clientSecret), 'a client secret appears in a response/trace');
  // And by shape: every secret/token param in the traces is redacted or masked, never raw.
  for (const step of [...act1.body.trace, ...act2.body.trace]) {
    const params = step.request.params || {};
    for (const [k, v] of Object.entries(params)) {
      if (['password', 'refresh_token', 'subject_token', 'client_secret', 'assertion'].includes(k)) {
        if (k === 'subject_token') {
          // TOKEN_KEYS render as { masked, length, kind }: the raw value is never present.
          assert.ok(v && typeof v === 'object' && typeof v.masked === 'string' && v.masked.includes('...'),
            'trace subject_token view is not the masked shape');
          continue;
        }
        assert.ok(String(typeof v === 'string' ? v : JSON.stringify(v)).startsWith('<'), `trace param ${k} is not redacted: ${v}`);
      }
    }
  }
});

test('wire traceparent: the fake PF receives a well-formed W3C traceparent on every hop', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  const jar = {};
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, ...(jar.cookie ? { Cookie: jar.cookie } : {}) });
    const cookie = r.headers.get('set-cookie');
    if (cookie) jar.cookie = cookie.split(';')[0];
    return r;
  };
  const act1 = await act1Flow(call, { scope: 'openid' });
  assert.equal(act1.status, 200);
  await call('/api/flow/act2', { subjectKind: 'id_token', resource: RESOURCE_URI, scope: 'bank.read', clientId: AC.clientId, clientSecret: AC.clientSecret });
  await call('/api/flow/act3/redeem', { clientId: RESOURCE.clientId, clientSecret: RESOURCE.clientSecret, scope: 'bank.read' });
  await call('/api/flow/act3/introspect', { clientId: INTROSPECT.clientId, clientSecret: INTROSPECT.clientSecret });
  assert.ok(ctx.pf.hops.length >= 5, `expected at least 5 hops, got ${ctx.pf.hops.length}`);
  for (const hop of ctx.pf.hops) {
    assert.match(hop.traceparent || '', /^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/,
      `wire traceparent missing or malformed on ${hop.url}`);
  }
});

test('runtime URL is an any-https-PF field: [::1]:22 and arbitrary https origins accepted, non-https rejected', (t) => {
  assert.equal(validateRuntimeUrl('https://[::1]:22/'), 'https://[::1]:22');
  assert.equal(validateRuntimeUrl('https://pf.corp.example:8443'), 'https://pf.corp.example:8443');
  assert.throws(() => validateRuntimeUrl('file:///etc/passwd'), SettingsError);
  assert.throws(() => validateRuntimeUrl('http://pf.corp.example'), SettingsError);
  assert.throws(() => validateRuntimeUrl('ftp://pf.corp.example'), SettingsError);
  // loopback http stays allowed for tests
  assert.equal(validateRuntimeUrl('http://localhost:9031'), 'http://localhost:9031');
});

test('outbound.assertAllowed unit: origin mismatch and non-https non-loopback throw; allowed loopback http passes', (t) => {
  const httpsOrigin = new URL('https://pf.example');
  assertAllowed('https://pf.example/as/token.oauth2', httpsOrigin); // pass
  assert.throws(() => assertAllowed('https://other.example/x', httpsOrigin), (e) => e.reason === 'other_origin');
  assert.throws(() => assertAllowed('http://pf.example/x', httpsOrigin), (e) => e.reason === 'not_https');
  assert.throws(() => assertAllowed('not a url', httpsOrigin), (e) => e.reason === 'bad_url');
  const httpLoopback = new URL('http://127.0.0.1:9031');
  assertAllowed('http://127.0.0.1:9031/as/token.oauth2', httpLoopback); // pass
  assert.throws(() => assertAllowed('https://127.0.0.1:9031/x', httpLoopback), (e) => e.reason === 'not_https');
  assert.throws(() => assertAllowed('http://127.0.0.1:9031/x', null), (e) => e.reason === 'not_configured');
});

test('introspection endpoint comes from discovery when advertised (non-default JWKS path case)', async (t) => {
  const ctx = await start({ altJwks: true });
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  const jar = {};
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, ...(jar.cookie ? { Cookie: jar.cookie } : {}) });
    const cookie = r.headers.get('set-cookie');
    if (cookie) jar.cookie = cookie.split(';')[0];
    return r;
  };
  const act1 = await act1Flow(call, { scope: 'openid' });
  assert.equal(act1.status, 200);
  await call('/api/flow/act2', { subjectKind: 'id_token', resource: RESOURCE_URI, scope: 'bank.read', clientId: AC.clientId, clientSecret: AC.clientSecret });
  const redeem = await call('/api/flow/act3/redeem', { clientId: RESOURCE.clientId, clientSecret: RESOURCE.clientSecret, scope: 'bank.read' });
  assert.equal(redeem.status, 200);
  const intro = await call('/api/flow/act3/introspect', { clientId: INTROSPECT.clientId, clientSecret: INTROSPECT.clientSecret });
  assert.equal(intro.status, 200, JSON.stringify(intro.body));
  assert.equal(intro.body.introspection.active, true);
  const url = intro.body.trace[0].request.url;
  assert.ok(url.endsWith('/as/token-introspect.custom'), `introspect should use the advertised endpoint, got ${url}`);
  assert.ok(!url.includes('/my/custom/jwks.json'), 'introspect must not splice the JWKS path');
});

test('act4 falls back to the session-stored secret when the body omits clientSecret', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  const jar = {};
  const call = async (path, body) => {
    const r = await post(ctx.base, path, body, { Host: host, ...(jar.cookie ? { Cookie: jar.cookie } : {}) });
    const cookie = r.headers.get('set-cookie');
    if (cookie) jar.cookie = cookie.split(';')[0];
    return r;
  };
  const act1 = await act1Flow(call, { scope: 'openid' });
  assert.equal(act1.status, 200);
  const act2 = await call('/api/flow/act2', { subjectKind: 'id_token', resource: RESOURCE_URI, scope: 'bank.read', clientId: AC.clientId, clientSecret: AC.clientSecret });
  assert.equal(act2.status, 200);
  // No clientSecret in the body: the session's act1/act2 secret is used.
  const denied = await call('/api/flow/act4/access_denied', { clientId: AC.clientId });
  assert.equal(denied.status, 200, JSON.stringify(denied.body));
  assert.equal(denied.body.pfError, 'invalid_scope');
  const target = await call('/api/flow/act4/invalid_target', { clientId: AC.clientId });
  assert.equal(target.status, 200);
  assert.equal(target.body.pfError, 'invalid_target');
  // With no session secret and no body secret, it is refused.
  const ctx2 = await start();
  t.after(() => ctx2.close());
  const r2 = await post(ctx2.base, '/api/flow/act4/invalid_grant', { clientId: RESOURCE.clientId }, { Host: new URL(ctx2.base).host });
  assert.equal(r2.status, 400);
  assert.equal(r2.body.error, 'missing_field');
});

test('only the SE guide page may be framed, and only by the same origin', async (t) => {
  const ctx = await start();
  t.after(() => ctx.close());
  const host = new URL(ctx.base).host;
  const guide = await get(ctx.base, '/idjag-se-guide.html', { Host: host });
  assert.equal(guide.headers['x-frame-options'], 'SAMEORIGIN');
  assert.match(guide.headers['content-security-policy'], /frame-ancestors 'self'(;|$)/);
  assert.doesNotMatch(guide.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.match(guide.headers['content-security-policy'], /script-src 'self';/); // scripts stay locked down
  for (const p of ['/api/health', '/', '/idjag-se-guide.html.bak', '/api/idjag-se-guide.html', '/index.html']) {
    const r = await get(ctx.base, p, { Host: host });
    assert.equal(r.headers['x-frame-options'], 'DENY', p);
    assert.match(r.headers['content-security-policy'], /frame-ancestors 'none'/, p);
    assert.doesNotMatch(r.headers['content-security-policy'], /unsafe-inline/, p);
  }
  // A foreign Host is still refused on the guide path, and the refusal itself is not frameable.
  const bad = await get(ctx.base, '/idjag-se-guide.html', { Host: 'evil.example:80' });
  assert.equal(bad.status, 403);
});
