import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { createSessions } from '../src/session.js';
import { createMockPf } from '../src/mockPf.js';
import { createFakePf, USER, AC, RESOURCE, INTROSPECT, RESOURCE_URI } from './fakepf.js';
import { readFileSync } from 'node:fs';

const MOCK_BASIC = { 'X-Test-Mock-Defaults': '1' };
async function start(fetchImpl, mockFactory, sessionStore) {
  const pf = await createFakePf();
  const placeholder = http.createServer();
  await new Promise((done) => placeholder.listen(0, '127.0.0.1', done));
  const port = placeholder.address().port;
  await new Promise((done) => placeholder.close(done));
  const app = createApp({ port, fetchImpl, defaultRuntimeUrl: pf.origin, env: process.env, mockFactory, sessionStore });
  const server = app.listen(port, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  const base = `http://127.0.0.1:${port}`;
  const sessions = new Map();
  const request = async (method, path, body, workspace = 'test-workspace') => {
    const cookie = sessions.get(workspace);
    const res = await fetch(`${base}${path}`, { method, headers: {
      Origin: base, 'X-Lab-Workspace': workspace,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}),
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) sessions.set(workspace, setCookie.split(';')[0]);
    return { status: res.status, body: await res.json() };
  };
  const call = (workspace, path, body) => request('POST', path, body, workspace);
  const act1 = async (workspace = 'test-workspace') => {
    const started = await call(workspace, '/api/flow/act1', { username: 'mock-user', clientId: 'mock-auth-client', clientSecret: 'mock-secret' });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    return call(workspace, '/api/flow/act1', { flowId: started.body.flowId, username: 'mock-user', password: 'mock-password', clientId: 'mock-auth-client', clientSecret: 'mock-secret' });
  };
  return {
    pf, app, netguard: app.locals.netguard, request, call, act1,
    setRuntime: async (origin, workspace = 'test-workspace') => {
      assert.equal((await call(workspace, '/api/settings', { runtimeUrl: origin })).status, 200);
    },
    close: async () => { await new Promise((done) => server.close(done)); await pf.close(); },
  };
}

test('Mock drives all acts through the shared PF client/evidence pipeline, marks simulated records, and makes no outbound calls', async (t) => {
  let outbound = 0;
  const ctx = await start(() => { outbound += 1; throw new Error('Mock tried to use real fetch'); });
  t.after(ctx.close);
  assert.equal((await ctx.request('GET', '/api/info')).body.source, 'real');
  const mock = await ctx.call('test-workspace', '/api/mode', { source: 'mock' });
  assert.equal(mock.status, 200, JSON.stringify(mock.body));
  const act1 = await ctx.act1();
  assert.equal(act1.status, 200, JSON.stringify(act1.body));
  assert.ok(act1.body.tokens.idToken);
  assert.equal(act1.body.record.source, 'mock');
  assert.ok(act1.body.hops.every((hop) => hop.source === 'mock'));
  assert.ok(act1.body.record.rows.filter((row) => row.origin !== 'not-logged').every((row) => row.origin === 'simulated'));
  for (const kind of ['id_token', 'refresh_token', 'access_token']) {
    const act2 = await ctx.call('test-workspace', '/api/flow/act2', { subjectKind: kind, resource: 'https://api.resource.example.com/', clientId: 'mock-auth-client', clientSecret: 'mock-secret' });
    assert.equal(act2.status, 200, `${kind}: ${JSON.stringify(act2.body)}`);
    assert.equal(act2.body.idJagHeader.typ, 'oauth-id-jag+jwt');
    assert.equal(act2.body.idJagClaims.aud, 'mock-resource-client');
  }
  const redeem = await ctx.call('test-workspace', '/api/flow/act3/redeem', { clientId: 'mock-resource-client', clientSecret: 'mock-secret' });
  assert.equal(redeem.status, 200, JSON.stringify(redeem.body));
  assert.ok(redeem.body.tokens.accessToken);
  const intro = await ctx.call('test-workspace', '/api/flow/act3/introspect', { clientId: 'mock-introspection-client', clientSecret: 'mock-secret' });
  assert.equal(intro.body.introspection.active, true);
  assert.equal(intro.body.introspection.client_id, 'mock-resource-client');
  const keys = await ctx.request('GET', '/api/jwks');
  assert.equal(keys.status, 200);
  assert.equal(keys.body.keys[0].kid, 'mock-synthetic-key');
  const repeated = await ctx.call('test-workspace', '/api/flow/act3/redeem', { clientId: 'mock-resource-client', clientSecret: 'mock-secret' });
  assert.equal(repeated.body.redeemRefusal, true);
  assert.equal(repeated.body.pfError, 'invalid_grant');
  assert.equal(outbound, 0);
  assert.equal(ctx.pf.hops.length, 0);
});

test('a Real settings change does not invalidate a parked Mock sign-in', async (t) => {
  const ctx = await start(() => { throw new Error('Mock reached the real fetch path'); });
  const other = await createFakePf();
  t.after(async () => { await ctx.close(); await other.close(); });
  await ctx.call('test-workspace', '/api/mode', { source: 'mock' });
  const started = await ctx.call('test-workspace', '/api/flow/act1', {});
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal((await ctx.call('test-workspace', '/api/settings', { runtimeUrl: other.origin })).status, 200);
  const submitted = await ctx.call('test-workspace', '/api/flow/act1', { flowId: started.body.flowId, username: 'mock-user', password: 'mock-password' });
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  assert.equal(submitted.body.failed, false);
  assert.equal(submitted.body.record.source, 'mock');
  assert.ok(submitted.body.tokens.idToken);
  assert.equal(ctx.pf.hops.length, 0);
  assert.equal(other.hops.length, 0);
});

test('Mock ignores caller-supplied client secrets instead of using or retaining them', async (t) => {
  const seen = [];
  const sessions = createSessions();
  const ctx = await start(undefined, () => {
    const peer = createMockPf();
    return { ...peer, outbound: { ...peer.outbound, async call(target, init) {
      const basic = String(init.headers?.Authorization || '').replace(/^Basic /, '');
      if (basic) seen.push(decodeURIComponent(Buffer.from(basic, 'base64').toString().split(':').slice(1).join(':')));
      return peer.outbound.call(target, init);
    } } };
  }, sessions);
  t.after(ctx.close);
  const real = await ctx.call('test-workspace', '/api/flow/act1', { clientSecret: 'real-looking-secret-that-must-not-enter-mock' });
  assert.equal(real.status, 502); // deliberately unauthenticated: start only, before any password
  const realSession = sessions.inWorkspace('test-workspace')[0];
  assert.ok(realSession);
  await ctx.call('test-workspace', '/api/mode', { source: 'mock' });
  const supplied = { clientSecret: 'real-looking-secret-that-must-not-enter-mock' };
  const started = await ctx.call('test-workspace', '/api/flow/act1', supplied);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const signedIn = await ctx.call('test-workspace', '/api/flow/act1', { flowId: started.body.flowId, username: 'mock-user', password: 'mock-password', ...supplied });
  assert.equal(signedIn.status, 200, JSON.stringify(signedIn.body));
  for (const [path, body] of [
    ['/api/flow/act2', { subjectKind: 'id_token' }],
    ['/api/flow/act3/redeem', {}],
    ['/api/flow/act3/introspect', {}],
    ['/api/flow/act4/unauthorized_client', {}],
    ['/api/flow/act4/invalid_target', {}],
    ['/api/flow/act4/invalid_grant', {}],
    ['/api/flow/act4/access_denied', {}],
  ]) {
    const response = await ctx.call('test-workspace', path, { ...body, ...supplied });
    assert.equal(response.status, 200, `${path}: ${JSON.stringify(response.body)}`);
  }
  assert.equal(seen.length, 8, 'all client-authenticated protocol calls are probed');
  assert.deepEqual(new Set(seen), new Set(['mock-secret']));
  // The ordinary createSessions hook is the same seam the app's reset uses. It
  // observes write-only state without wrapping routes or adding a response field.
  assert.deepEqual(realSession.secrets, { act1: 'mock-secret', act2: 'mock-secret', password: 'mock-password' });
  await ctx.call('test-workspace', '/api/mode', { source: 'real' });
  await ctx.call('test-workspace', '/api/mode', { source: 'mock' });
  const reset = await ctx.call('test-workspace', '/api/flow/act3/redeem', { clientId: 'unknown-resource-client', ...supplied });
  assert.equal(reset.body.error, 'no_id_jag');
});

test('Mock refuses bad flow ids, credentials, prerequisites and preserves all four expected refusals', async (t) => {
  const ctx = await start();
  t.after(ctx.close);
  await ctx.call('test-workspace', '/api/mode', { source: 'mock' });
  assert.equal((await ctx.call('test-workspace', '/api/flow/act2', { subjectKind: 'id_token' })).body.error, 'no_subject_token');
  assert.equal((await ctx.call('test-workspace', '/api/flow/act1', { flowId: 'wrong-flow', password: 'mock-password' })).body.error, 'flow_mismatch');
  const started = await ctx.call('test-workspace', '/api/flow/act1', {});
  assert.equal((await ctx.call('test-workspace', '/api/flow/act1', { flowId: started.body.flowId, username: 'mock-user', password: 'wrong' })).status, 401);
  await ctx.act1();
  for (const [name, expected] of [['unauthorized_client', 'unauthorized_client'], ['invalid_target', 'invalid_target'], ['invalid_grant', 'invalid_grant'], ['access_denied', 'invalid_scope']]) {
    const refusal = await ctx.call('test-workspace', `/api/flow/act4/${name}`, {});
    assert.equal(refusal.status, 200, `${name}: ${JSON.stringify(refusal.body)}`);
    assert.equal(refusal.body.refused, true);
    assert.equal(refusal.body.pfError, expected);
    assert.equal(refusal.body.record.source, 'mock');
  }
  assert.equal(ctx.pf.hops.length, 0);
});

test('mode rejects invalid bodies, resets parked work and run history, and isolates separate workspaces', async (t) => {
  const ctx = await start();
  t.after(ctx.close);
  await ctx.call('one', '/api/mode', { source: 'mock' });
  assert.equal((await ctx.request('GET', '/api/info', undefined, 'one')).body.source, 'mock', 'the accepted mode must survive its unchanged session cookie');
  const parked = await ctx.call('one', '/api/flow/act1', {});
  for (const body of [{}, { source: 'other' }, { source: 'real', extra: true }]) {
    assert.equal((await ctx.call('one', '/api/mode', body)).status, 400);
    assert.equal((await ctx.call('one', '/api/flow/act1', { flowId: parked.body.flowId, password: 'mock-password' })).body.flowStarted, undefined);
  }
  const first = await ctx.act1('one');
  await ctx.call('one', '/api/mode', { source: 'real' });
  assert.equal((await ctx.call('one', '/api/flow/act2', { subjectKind: 'id_token', ...AC })).body.error, 'no_subject_token');
  await ctx.call('two', '/api/mode', { source: 'mock' });
  const second = await ctx.act1('two');
  assert.equal(second.status, 200);
  assert.notEqual(first.body.runId, second.body.runId);
  await ctx.call('two', '/api/mode', { source: 'real' });
  await ctx.call('two', '/api/mode', { source: 'mock' });
  assert.equal((await ctx.call('two', '/api/flow/act3/introspect', { ...INTROSPECT })).body.error, 'no_token');
  assert.equal((await ctx.request('GET', '/api/info', undefined, 'one')).body.source, 'real');
  assert.equal((await ctx.request('GET', '/api/info', undefined, 'two')).body.source, 'mock');
});

test('Real JWKS discovery without jwks_uri stays in the requesting workspace', async (t) => {
  const ctx = await start();
  const omitted = await createFakePf({ omitJwksUri: true });
  const other = await createFakePf();
  t.after(async () => { await ctx.close(); await omitted.close(); await other.close(); });
  await ctx.setRuntime(omitted.origin, 'runtime-a');
  await ctx.setRuntime(other.origin, 'runtime-b');
  const keys = await ctx.request('GET', '/api/jwks', undefined, 'runtime-a');
  assert.equal(keys.status, 200, JSON.stringify(keys.body));
  assert.ok(keys.body.trace.some((step) => step.request?.url === `${omitted.origin}/pf/JWKS`));
  assert.ok(!keys.body.trace.some((step) => String(step.request?.url).startsWith(other.origin)));
  const token = `${Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-key-1' })).toString('base64url')}.${Buffer.from('{}').toString('base64url')}.test`;
  const decoded = await ctx.call('runtime-a', '/api/decode', { token });
  assert.equal(decoded.status, 200, JSON.stringify(decoded.body));
  assert.equal(decoded.body.kidMatch, true);
});

test('workspace Real settings isolate parked Act 1 credentials and netguards', async (t) => {
  const ctx = await start();
  const other = await createFakePf();
  t.after(async () => { await ctx.close(); await other.close(); });
  assert.equal((await ctx.call('runtime-a', '/api/settings', { runtimeUrl: ctx.pf.origin })).status, 200);
  await ctx.call('runtime-a', '/api/flow/act1', {}); // invalid flow: rediscovery would expose another runtime immediately
  await ctx.call('runtime-b', '/api/settings', { runtimeUrl: other.origin });
  await ctx.call('runtime-a', '/api/settings', { runtimeUrl: ctx.pf.origin }); // invalidate an earlier discovery cache too
  const started = await ctx.call('runtime-a', '/api/flow/act1', { username: USER.username, ...AC });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal((await ctx.call('runtime-b', '/api/settings', { runtimeUrl: other.origin })).status, 200);
  assert.equal((await ctx.request('GET', '/api/info', undefined, 'runtime-a')).body.runtimeUrl, ctx.pf.origin);
  assert.equal((await ctx.netguard.selfTestFor('runtime-a')).ok, true);
  assert.equal((await ctx.netguard.selfTestFor('runtime-b')).ok, true);
  assert.equal((await ctx.request('GET', '/api/info', undefined, 'runtime-b')).body.runtimeUrl, other.origin);
  const submitted = await ctx.call('runtime-a', '/api/flow/act1', { flowId: started.body.flowId, username: USER.username, password: USER.password, ...AC });
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  assert.deepEqual(ctx.pf.credentialFlows(), [started.body.flowId], 'credentials stay with the runtime that opened the flow');
  assert.equal(other.credentialFlows().length, 0, 'another workspace setting never receives them');

  const next = await ctx.call('runtime-a', '/api/flow/act1', { username: USER.username, ...AC });
  await ctx.call('runtime-a', '/api/settings', { runtimeUrl: other.origin });
  const refused = await ctx.call('runtime-a', '/api/flow/act1', { flowId: next.body.flowId, username: USER.username, password: USER.password, ...AC });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, 'runtime_changed');
  assert.equal(other.credentialFlows().length, 0, 'even the same workspace may not re-target an already opened flow');
});

test('a delayed Mock action cannot publish after a mode switch or repopulate the next epoch', async (t) => {
  let release;
  const held = new Promise((done) => { release = done; });
  let calls = 0;
  let outbound = 0;
  const ctx = await start(() => { outbound += 1; throw new Error('Mock reached the real fetch path'); }, () => {
    const peer = createMockPf();
    return { ...peer, outbound: { ...peer.outbound, async call(target, init) {
      if (new URL(target).pathname === '/as/token.oauth2' && new URLSearchParams(init.body).get('grant_type') === 'urn:ietf:params:oauth:grant-type:token-exchange') {
        calls += 1;
        await held;
      }
      return peer.outbound.call(target, init);
    } } };
  });
  t.after(() => { release(); return ctx.close(); });
  await ctx.call('test-workspace', '/api/mode', { source: 'mock' });
  await ctx.act1();
  const pending = ctx.call('test-workspace', '/api/flow/act2', { subjectKind: 'id_token' });
  for (let wait = 0; calls !== 1 && wait < 2000; wait += 5) await new Promise((done) => setTimeout(done, 5));
  assert.equal(calls, 1);
  assert.equal((await ctx.call('test-workspace', '/api/mode', { source: 'real' })).status, 200);
  release();
  const stale = await pending;
  assert.equal(stale.status, 409, JSON.stringify(stale.body));
  assert.deepEqual(Object.keys(stale.body).sort(), ['error', 'message']);
  assert.equal(stale.body.error, 'session_reset');
  assert.equal((await ctx.call('test-workspace', '/api/flow/act3/redeem', {})).body.error, 'no_id_jag');
  assert.equal((await ctx.call('test-workspace', '/api/flow/act4/invalid_grant', { clientId: 'old-mock-auth-client' })).body.error, 'missing_field');
  assert.equal(outbound, 0);
  assert.equal(ctx.pf.hops.length, 0);
});

test('a delayed Act 1 start cannot repopulate the next epoch', async (t) => {
  let release;
  const held = new Promise((done) => { release = done; });
  let entered;
  const waiting = new Promise((done) => { entered = done; });
  const ctx = await start(undefined, () => {
    const peer = createMockPf();
    return { ...peer, outbound: { ...peer.outbound, async call(target, init) {
      if (new URL(target).pathname === '/as/authorization.oauth2') { entered(); await held; }
      return peer.outbound.call(target, init);
    } } };
  });
  t.after(() => { release(); return ctx.close(); });
  await ctx.call('test-workspace', '/api/mode', { source: 'mock' });
  const pending = ctx.call('test-workspace', '/api/flow/act1', {});
  await waiting;
  await ctx.call('test-workspace', '/api/mode', { source: 'real' });
  release();
  assert.equal((await pending).body.error, 'session_reset');
  assert.equal((await ctx.call('test-workspace', '/api/flow/act1', { flowId: 'mock-flow-1', password: 'old-secret' })).body.error, 'flow_mismatch');
});

test('a stale Act 1 response cannot clear the next epoch same-flow submission guard', async (t) => {
  const gates = [];
  const entered = [];
  let submissions = 0;
  const sessions = createSessions();
  const ctx = await start(() => { throw new Error('Mock reached the real fetch path'); }, () => {
    const peer = createMockPf();
    return { ...peer, outbound: { ...peer.outbound, async call(target, init) {
      if (new URL(target).pathname === '/pf-ws/authn/flows/mock-flow-1') {
        const slot = submissions++;
        let release;
        const held = new Promise((done) => { release = done; });
        gates.push(release);
        entered[slot]?.();
        await held;
      }
      return peer.outbound.call(target, init);
    } } };
  }, sessions);
  t.after(async () => { for (const release of gates) release(); await ctx.close(); });
  await ctx.call('test-workspace', '/api/mode', { source: 'mock' });
  const waitAt = (slot) => new Promise((done) => { entered[slot] = done; });
  const submit = () => ctx.call('test-workspace', '/api/flow/act1', { flowId: 'mock-flow-1', username: 'mock-user', password: 'mock-password' });
  await ctx.call('test-workspace', '/api/flow/act1', {});
  const oldWaiting = waitAt(0);
  const oldPending = submit();
  await oldWaiting;
  await ctx.call('test-workspace', '/api/mode', { source: 'real' });
  await ctx.call('test-workspace', '/api/mode', { source: 'mock' });
  await ctx.call('test-workspace', '/api/flow/act1', {});
  const newWaiting = waitAt(1);
  const newPending = submit();
  await newWaiting;
  gates[0]();
  assert.equal((await oldPending).body.error, 'session_reset');
  const duplicate = await submit();
  assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));
  assert.equal(duplicate.body.error, 'act1_in_progress');
  gates[1]();
  assert.equal((await newPending).status, 200);
  assert.equal(submissions, 2, 'the duplicate never reaches the Mock peer');
});

test('delayed sign-in, redeem, introspection and refusal responses cannot restore secrets, tokens or traces', async (t) => {
  const gates = new Map();
  const waiting = new Map();
  let outbound = 0;
  const ctx = await start(() => { outbound += 1; return new Response('forbidden', { status: 500 }); }, () => {
    const peer = createMockPf();
    return { ...peer, outbound: { ...peer.outbound, async call(target, init) {
      const path = new URL(target).pathname;
      const params = new URLSearchParams(init.body);
      const kind = path === '/as/introspect.oauth2' ? 'introspect'
        : params.get('grant_type') === 'urn:ietf:params:oauth:grant-type:token-exchange' && params.get('resource') !== 'https://api.resource.example.com/'
          ? 'act4-invalid_target'
          : params.get('grant_type');
      const gate = gates.get(kind);
      if (gate) {
        gates.delete(kind);
        waiting.get(kind)?.();
        await gate;
      }
      return peer.outbound.call(target, init);
    } } };
  });
  t.after(async () => { for (const resolve of gates.values()) resolve(); await ctx.close(); });
  await ctx.call('test-workspace', '/api/mode', { source: 'mock' });
  const hold = (kind) => {
    let release;
    gates.set(kind, new Promise((done) => { release = done; }));
    const pending = new Promise((done) => waiting.set(kind, done));
    return { pending, release };
  };
  const prepare = async () => {
    await ctx.call('test-workspace', '/api/flow/act1', {});
    assert.equal((await ctx.call('test-workspace', '/api/flow/act1', { flowId: 'mock-flow-1', username: 'mock-user', password: 'mock-password' })).status, 200);
    assert.equal((await ctx.call('test-workspace', '/api/flow/act2', { subjectKind: 'id_token' })).status, 200);
  };
  const cases = [
    ['authorization_code', () => ctx.call('test-workspace', '/api/flow/act1', { flowId: 'mock-flow-1', username: 'mock-user', password: 'mock-password' }), null, async () => {
      assert.equal((await ctx.call('test-workspace', '/api/flow/act1', { flowId: 'mock-flow-1', password: 'old-secret' })).body.error, 'flow_mismatch');
    }],
    ['urn:ietf:params:oauth:grant-type:jwt-bearer', () => ctx.call('test-workspace', '/api/flow/act3/redeem', {}), prepare, async () => {
      assert.equal((await ctx.call('test-workspace', '/api/flow/act3/introspect', {})).body.error, 'no_token');
      assert.deepEqual((await ctx.call('test-workspace', '/api/trace/last', { step: 'redeem' })).body.trace, []);
    }],
    ['introspect', () => ctx.call('test-workspace', '/api/flow/act3/introspect', {}), async () => {
      await prepare();
      assert.equal((await ctx.call('test-workspace', '/api/flow/act3/redeem', {})).status, 200);
      await ctx.request('POST', '/api/trace/last', { step: 'introspect' });
    }, async () => {
      assert.deepEqual((await ctx.call('test-workspace', '/api/trace/last', { step: 'introspect' })).body.trace, []);
    }],
    ['act4-invalid_target', () => ctx.call('test-workspace', '/api/flow/act4/invalid_target', {}), prepare, async () => {
      assert.deepEqual((await ctx.call('test-workspace', '/api/trace/last', { step: 'act4:invalid_target' })).body.trace, []);
    }],
  ];
  for (const [kind, action, before, probe] of cases) {
    if (before) await before();
    else await ctx.call('test-workspace', '/api/flow/act1', {});
    const gate = hold(kind);
    const pending = action();
    await gate.pending;
    await ctx.call('test-workspace', '/api/reset', {});
    gate.release();
    assert.equal((await pending).body.error, 'session_reset', kind);
    await probe();
  }
  assert.equal(outbound, 0);
});

test('a refused Act 1 run finishes before a later retry is admitted with its own source', async (t) => {
  const sessions = createSessions();
  const ctx = await start(undefined, undefined, sessions);
  t.after(ctx.close);
  await ctx.call('test-workspace', '/api/mode', { source: 'mock' });
  await ctx.call('test-workspace', '/api/flow/act1', {});
  const session = sessions.inWorkspace('test-workspace')[0];
  const failedHandle = session.act1RunHandle;
  assert.ok(failedHandle, 'phase one admits the handle that the refused submission must finish');
  const refused = await ctx.call('test-workspace', '/api/flow/act1', { flowId: 'mock-flow-1', username: 'mock-user', password: 'wrong' });
  assert.equal(refused.status, 401, JSON.stringify(refused.body));
  assert.equal(refused.body.record.source, 'mock');
  assert.equal(refused.body.failed, true);
  assert.equal(session.act1RunHandle, undefined, 'the finished refusal leaves no stale admission parked');
  assert.equal(await session.evidence.finish(failedHandle, [{ id: 'act1-piflow-credentials', response: { status: 401 } }]), null, 'a completed refusal cannot accept unrelated late evidence');
  const retried = await ctx.act1();
  assert.equal(retried.status, 200, JSON.stringify(retried.body));
  assert.equal(retried.body.record.source, 'mock');
  assert.ok(retried.body.record.rows.filter((row) => row.origin !== 'not-logged').every((row) => row.origin === 'simulated'));
  assert.notEqual(retried.body.runId, refused.body.runId, 'a retry never publishes into the finished refusal run');
  const exchanged = await ctx.call('test-workspace', '/api/flow/act2', { subjectKind: 'id_token' });
  assert.equal(exchanged.status, 200, JSON.stringify(exchanged.body));
  assert.equal(exchanged.body.record.source, 'mock', 'a retry commits its own tokens under the admitted source');
  await ctx.call('test-workspace', '/api/mode', { source: 'real' });
  assert.equal(await session.evidence.finish(failedHandle, [{ id: 'act1-piflow-credentials', response: { status: 200 } }]), null, 'Reset leaves an old handle inert even if a stale reference remains');
});

test('Mock wrong-target precedence, redeem scope and introspection scope match the issued grant', async (t) => {
  const ctx = await start();
  t.after(ctx.close);
  await ctx.call('test-workspace', '/api/mode', { source: 'mock' });
  const wrong = await ctx.call('test-workspace', '/api/flow/act4/invalid_target', {});
  assert.equal(wrong.body.pfError, 'invalid_target');
  assert.equal(wrong.body.refused, true);
  await ctx.act1();
  await ctx.call('test-workspace', '/api/flow/act2', { subjectKind: 'id_token' });
  const forbidden = await ctx.call('test-workspace', '/api/flow/act3/redeem', { scope: 'accounts:read' });
  assert.equal(forbidden.body.redeemRefusal, true);
  assert.equal(forbidden.body.pfError, 'access_denied');
  const widened = await ctx.call('test-workspace', '/api/flow/act3/redeem', { scope: 'chat.read offline_access' });
  assert.equal(widened.body.redeemRefusal, true, JSON.stringify(widened.body));
  assert.equal((await ctx.request('POST', '/api/trace/last', { step: 'redeem' })).body.trace[0].response.body.error, 'access_denied');
  const narrowed = await ctx.call('test-workspace', '/api/flow/act3/redeem', { scope: 'chat.read' });
  assert.equal(narrowed.status, 200, JSON.stringify(narrowed.body));
  const intro = await ctx.call('test-workspace', '/api/flow/act3/introspect', {});
  assert.equal(intro.body.introspection.scope, 'chat.read');
});

test('Real still uses the same fake PingFederate contracts and response observability', async (t) => {
  const ctx = await start();
  t.after(ctx.close);
  const info = await ctx.request('GET', '/api/info');
  assert.equal(info.body.realAvailable, true);
  assert.equal(info.body.source, 'real');
  const started = await ctx.call('test-workspace', '/api/flow/act1', { username: USER.username, ...AC });
  const act1 = await ctx.call('test-workspace', '/api/flow/act1', { flowId: started.body.flowId, username: USER.username, password: USER.password, ...AC });
  assert.equal(act1.status, 200);
  assert.equal(act1.body.record.source, 'real');
  assert.ok(act1.body.hops.every((hop) => hop.source === 'real'));
  assert.ok(act1.body.record.rows.filter((row) => row.origin !== 'not-logged').every((row) => row.origin === 'response'));
  const act2 = await ctx.call('test-workspace', '/api/flow/act2', { subjectKind: 'id_token', resource: RESOURCE_URI, ...AC });
  assert.equal(act2.status, 200);
  const redeem = await ctx.call('test-workspace', '/api/flow/act3/redeem', { ...RESOURCE });
  assert.equal(redeem.status, 200);
  assert.equal((await ctx.call('test-workspace', '/api/flow/act3/introspect', { ...INTROSPECT })).body.introspection.active, true);
  assert.ok(ctx.pf.hops.length > 0);
});

test('the in-process adapter and its tests import no network or settings implementation', () => {
  const source = readFileSync(new URL('../src/mockPf.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /import .*outbound|import .*settings|\bfetch\s*\(|netguard/);
  assert.doesNotMatch(source, /__mockVerifiers|globalThis\.__mock/);
});
