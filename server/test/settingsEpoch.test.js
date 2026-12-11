import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

async function request(app, capture, runtimeUrl) {
  const layer = app.router.stack.find((entry) => entry.route?.path === '/api/settings' && entry.route.methods.post);
  assert.ok(layer, 'the settings route exists');
  const handler = layer.route.stack[0].handle;
  const res = { locals: {}, set() { return this; }, json(body) { this.body = body; return this; } };
  const req = {
    body: { runtimeUrl },
    session: { workspace: 'test-workspace', mode: 'real', secrets: {}, evidence: {} },
    sessionCapture: capture,
    res,
    app,
  };
  let failure;
  await handler(req, res, (err) => { failure = err; });
  if (failure) throw failure;
  return res.body;
}

test('settings reject a request admitted against a stale workspace epoch', async () => {
  const app = createApp({ port: 4780 });
  const current = app.locals.currentSession;
  assert.equal((await request(app, null, 'https://pf.example.com')).runtimeUrl, 'https://pf.example.com');
  app.locals.currentSession = () => false;
  await assert.rejects(request(app, { workspace: 'test-workspace', epoch: 1 }, 'https://stale-admission.example.com'), (err) => err.code === 'session_reset' && err.status === 409);
  app.locals.currentSession = (capture) => current(capture);
});
