import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRunEvidence, hopsFromTrace, NO_PRODUCT_LOG } from '../src/runEvidence.js';

const step = (id = 'act2-exchange', status = 200, overrides = {}) => ({
  id, title: 'Recorded protocol call',
  request: { method: 'POST', url: 'https://pf.example/as/token.oauth2', headers: { Authorization: 'Basic <redacted>' }, params: { subject_token: 'secret' } },
  response: { status, body: status >= 400 ? { error: 'invalid_grant' } : { issued_token: 'secret' } },
  ...overrides,
});

test('hop enrichment validates actual PF replies and retains redacted Basic credentials', () => {
  const [hop] = hopsFromTrace([step()]);
  assert.equal(hop.request.headers.Authorization, 'Basic <redacted>');
  assert.equal(hop.verdict, 'ok');
  assert.equal(hop.source, 'real');
  assert.equal(hopsFromTrace([step('act4-invalid_grant', 400)])[0].verdict, 'deny');
  assert.equal(hopsFromTrace([step('act2-exchange', 500)])[0].verdict, 'error');
});

test('a bounded empty, repeated or foreign handle never fabricates evidence', async () => {
  const evidence = createRunEvidence({ now: () => Date.parse('2026-12-09T00:00:00Z') });
  const handle = evidence.begin('one', 'act2');
  assert.equal(await evidence.finish(null, [step()]), null);
  assert.equal(await evidence.finish(handle, []), null, 'an empty local error never creates or consumes a record');
  assert.ok(await evidence.finish(handle, [step()]), 'a later protocol reply still owns its evidence');
  assert.equal(await evidence.finish(handle, [step()]), null, 'a completed attempt cannot publish later hops');
  assert.equal(await evidence.finish({ workspace: 'one', name: 'act2', runId: 'not-local' }, [step()]), null, 'a foreign handle is inert');
});

test('discarding a local handle neither publishes nor ends the real protocol attempt', async () => {
  const evidence = createRunEvidence({ now: Date.now });
  const protocol = evidence.begin('one', 'act1');
  const invalid = evidence.begin('one', 'act2');
  evidence.discard(invalid);
  evidence.discard(null);
  assert.ok(await evidence.finish(protocol, [step('act1-piflow-start')]), 'a parked protocol run remains usable');
  assert.equal(await evidence.finish(invalid, [step()]), null, 'a discarded local error cannot publish later');
  for (let index = 0; index < 24; index += 1) {
    const handle = evidence.begin('one', 'invalid');
    assert.ok(handle, 'discarded handles leave capacity');
    evidence.discard(handle);
  }
});

test('a real response carries response rows and not-logged layers, never product logs', async () => {
  const evidence = createRunEvidence({ now: Date.now });
  const first = evidence.begin('one', 'act2');
  const concurrent = evidence.begin('two', 'redeem');
  const a = await evidence.finish(first, [step()]);
  assert.equal(a.record.runId, '<id>');
  assert.equal(a.record.source, 'real');
  assert.equal(a.record.rows.find((r) => r.layer === 'agent').origin, 'response');
  assert.equal(a.record.rows.find((r) => r.layer === 'resource').origin, 'not-logged');
  assert.equal(a.record.reasons.resource, 'This lab did not ask for this layer.');
  assert.equal(NO_PRODUCT_LOG.includes('does not read'), true);
  assert.equal(a.record.rows.some((r) => r.origin === 'logged' || r.origin === 'simulated'), false);
  assert.equal(await evidence.finish(first, [step()]), null);
  assert.equal((await evidence.finish(concurrent, [step('act3-redeem')])).runId, concurrent.runId);
});

test('a handle retains its admitted source and Reset invalidates it', async () => {
  const evidence = createRunEvidence({ now: Date.now });
  const mock = evidence.begin('one', 'act1', 'mock');
  const real = evidence.begin('one', 'act1', 'real');
  const mockResult = await evidence.finish(mock, [step('act1-piflow-credentials')]);
  assert.equal(mockResult.record.source, 'mock');
  assert.equal(mockResult.hops[0].source, 'mock');
  assert.equal(mockResult.record.rows.find((row) => row.layer === 'person').origin, 'simulated');
  const realResult = await evidence.finish(real, [step('act1-piflow-credentials')]);
  assert.equal(realResult.record.source, 'real');
  assert.equal(realResult.hops[0].source, 'real');
  assert.equal(realResult.record.rows.find((row) => row.layer === 'person').origin, 'response');
  const cleared = evidence.begin('one', 'act1', 'real');
  evidence.clear();
  assert.equal(await evidence.finish(cleared, [step('act1-piflow-credentials')]), null);
});

test('a stale expired unfinished handle is inert and creates no evidence', async () => {
  let at = Date.now();
  const evidence = createRunEvidence({ now: () => at });
  const abandoned = evidence.begin('one', 'act1');
  at += 15 * 60 * 1000;
  assert.equal(await evidence.finish(abandoned, [step('act1-piflow-start')]), null);
  const latest = evidence.begin('one', 'latest');
  assert.ok(await evidence.finish(latest, [step()]));
});

test('one act1 run contains authorize, credentials and refresh from the same trace', async () => {
  const evidence = createRunEvidence({ now: Date.now });
  const handle = evidence.begin('one', 'act1');
  const trace = [step('act1-piflow-start'), step('act1-piflow-credentials'), step('act1-refresh')];
  const result = await evidence.finish(handle, trace);
  assert.deepEqual(result.hops.map((h) => h.detail?.request?.url || h.request.url), trace.map((s) => s.request.url));
  assert.equal(result.record.rows.filter((r) => r.layer === 'person' && r.origin === 'response').length, 3);
});
