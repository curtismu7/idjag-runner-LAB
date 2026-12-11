// Fully offline pedagogical protocol peer. It deliberately implements only synthetic mock-* clients;
// no fetch, settings, disk, clock or PingFederate endpoint is consulted. The ordinary PF client still
// creates/redacts the trace, so this module returns the same response shapes as createOutbound.
import crypto from 'node:crypto';

export const MOCK_USER = { username: 'mock-user', password: 'mock-password' };
export const MOCK_CLIENTS = {
  'mock-auth-client': 'mock-secret',
  'mock-resource-client': 'mock-secret',
  'mock-introspection-client': 'mock-secret',
};
const ORIGIN = 'https://mock.pingfederate.example';
const RESOURCE = 'https://api.resource.example.com/';
const TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange';
const ID_JAG = 'urn:ietf:params:oauth:token-type:id-jag';
const JWT_BEARER = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
const AT = 1_893_456_000; // fixed synthetic timestamps: two runs can be compared byte-for-byte
const jwt = (claims, typ = 'JWT') => `${Buffer.from(JSON.stringify({ alg: 'none', typ, kid: 'mock-synthetic-key' })).toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.mock-not-a-signature`;
const stableId = (value) => crypto.createHash('sha256').update(`idjag-runner/mock/${value}`).digest('hex').slice(0, 16);

export function createMockPf() {
  let flow = null, code = null, refresh = null, idJag = null, access = null, subject = MOCK_USER.username, idJagUsed = false;
  const ok = (body, status = 200, headers = {}) => ({ status, ok: status >= 200 && status < 300, json: body, text: JSON.stringify(body), truncated: false, headers: new Headers(headers), setCookie: headers['Set-Cookie'] ? [headers['Set-Cookie']] : [], location: null });
  const fail = (status, error, description) => ok({ error, error_description: description }, status);
  const auth = (headers) => {
    const raw = String(headers.Authorization || headers.authorization || '');
    if (!raw.startsWith('Basic ')) return null;
    try {
      const [id, secret] = Buffer.from(raw.slice(6), 'base64').toString().split(':').map(decodeURIComponent);
      return { id, secret };
    } catch { return null; }
  };
  const requireClient = (headers, expected, mismatch = 'invalid_client') => {
    const client = auth(headers);
    if (!client || !Object.hasOwn(MOCK_CLIENTS, client.id) || MOCK_CLIENTS[client.id] !== client.secret) throw fail(401, 'invalid_client', 'Mock accepts only displayed mock-* clients and mock-secret.');
    if (client.id !== expected) throw fail(401, mismatch, mismatch === 'unauthorized_client' ? 'Only the mock resource client may redeem the ID-JAG.' : 'This mock client is not authorized for this grant.');
    return client;
  };
  const token = (headers, body) => {
    const params = new URLSearchParams(body);
    const grant = params.get('grant_type');
    const expected = grant === JWT_BEARER ? 'mock-resource-client' : 'mock-auth-client';
    let client;
    try { client = requireClient(headers, expected, grant === JWT_BEARER ? 'unauthorized_client' : 'invalid_client'); } catch (result) { return result; }
    if (grant === 'authorization_code') {
      if (!code || params.get('code') !== code.value || crypto.createHash('sha256').update(String(params.get('code_verifier') || '')).digest('base64url') !== code.challenge || params.get('redirect_uri') !== code.redirect) { code = null; return fail(400, 'invalid_grant', 'Mock authorization code is unknown, used or does not match its PKCE verifier.'); }
      code = null;
      refresh = { id: `mock-refresh-${stableId(flow.scope)}`, subject, scope: flow.scope, accessToken: null, idToken: null };
      flow = null;
      refresh.accessToken = jwt({ iss: ORIGIN, sub: subject, aud: client.id, scope: refresh.scope, exp: AT + 300, mock: true });
      return ok({ access_token: refresh.accessToken, refresh_token: refresh.id, token_type: 'Bearer', expires_in: 300, scope: refresh.scope });
    }
    if (grant === 'refresh_token') {
      if (!refresh || params.get('refresh_token') !== refresh.id) return fail(400, 'invalid_grant', 'Mock refresh token is unknown or already replaced.');
      refresh.idToken = jwt({ iss: ORIGIN, sub: refresh.subject, aud: client.id, scope: refresh.scope, exp: AT + 300, mock: true });
      return ok({ id_token: refresh.idToken, token_type: 'Bearer', expires_in: 300 });
    }
    if (grant === TOKEN_EXCHANGE) {
      // Match the real refusal probe's precedence: an unknown target is refused independently
      // of whether the caller reached Act 1 or supplied a stale subject token.
      if (params.get('resource') !== RESOURCE) return fail(400, 'invalid_target', 'Mock resource is not registered; use the displayed resource URI.');
      const supplied = params.get('subject_token') || '';
      const type = params.get('subject_token_type');
      const validSubject = (type === 'urn:ietf:params:oauth:token-type:id_token' && supplied === refresh?.idToken)
        || (type === 'urn:ietf:params:oauth:token-type:refresh_token' && supplied === refresh?.id)
        || (type === 'urn:ietf:params:oauth:token-type:access_token' && supplied === refresh?.accessToken);
      if (!validSubject) return fail(400, 'invalid_grant', 'Mock subject token was not issued by this mock sign-in.');
      if (params.get('requested_token_type') !== ID_JAG) return fail(400, 'invalid_request', 'Mock exchanges only for an ID-JAG.');
      const scope = params.get('scope') || '';
      const allowed = new Set(['openid', 'profile', 'chat.read', 'chat.history', 'offline_access']);
      if (scope.split(' ').some((item) => !allowed.has(item))) return fail(403, 'access_denied', 'Mock scope is outside the client allowlist.');
      idJag = jwt({ iss: ORIGIN, aud: 'mock-resource-client', sub: subject, scope, resource: RESOURCE, exp: AT + 120, mock: true }, 'oauth-id-jag+jwt');
      idJagUsed = false;
      access = null;
      return ok({ issued_token: idJag, issued_token_type: ID_JAG, token_type: 'N/A' });
    }
    if (grant === JWT_BEARER) {
      const assertion = params.get('assertion') || '';
      if (assertion === idJag && idJag && client.id !== 'mock-resource-client') return fail(401, 'unauthorized_client', 'Only the mock resource client may redeem the ID-JAG.');
      if (assertion !== idJag) return fail(400, 'invalid_grant', 'Mock assertion is forged, unknown or from a previous exchange.');
      if (idJagUsed) { idJag = null; idJagUsed = false; access = null; return fail(400, 'invalid_grant', 'Mock ID-JAG is single-use.'); }
      const claims = JSON.parse(Buffer.from(assertion.split('.')[1], 'base64url').toString('utf8'));
      const granted = new Set((claims.scope || '').split(' ').filter(Boolean));
      const requested = (params.get('scope') || claims.scope || '').split(' ').filter(Boolean);
      if (requested.some((scope) => !granted.has(scope))) return fail(403, 'access_denied', 'Mock redemption cannot widen the scope granted to its ID-JAG.');
      idJagUsed = true;
      const scope = requested.join(' ');
      access = { value: `mock-access-${stableId(assertion.slice(-80))}`, scope };
      return ok({ access_token: access.value, token_type: 'Bearer', expires_in: 300, scope });
    }
    return fail(400, 'unsupported_grant_type', 'Mock does not implement this grant.');
  };

  async function call(target, { method = 'GET', headers = {}, body = '', traceId } = {}) {
    const url = new URL(target);
    if (url.origin !== ORIGIN) throw new Error('Mock protocol attempted an unexpected synthetic origin');
    if (url.pathname === '/.well-known/openid-configuration') return ok({ issuer: ORIGIN, authorization_endpoint: `${ORIGIN}/as/authorization.oauth2`, token_endpoint: `${ORIGIN}/as/token.oauth2`, introspection_endpoint: `${ORIGIN}/as/introspect.oauth2`, jwks_uri: `${ORIGIN}/pf/JWKS` });
    if (url.pathname === '/pf/JWKS') return ok({ keys: [{ kty: 'RSA', kid: 'mock-synthetic-key', alg: 'RS256', use: 'sig', n: 'bW9jay1zeW50aGV0aWMtbW9kdWx1cw', e: 'AQAB', 'x5t': 'mock-synthetic-thumbprint' }] });
    if (url.pathname === '/as/token.oauth2' && method === 'POST') return { ...token(headers, body), traceparent: headers.traceparent || traceId };
    if (url.pathname === '/as/introspect.oauth2' && method === 'POST') {
      try { requireClient(headers, 'mock-introspection-client'); } catch (result) { return { ...result, traceparent: headers.traceparent || traceId }; }
      const supplied = new URLSearchParams(body).get('token');
      return { ...ok(supplied === access?.value && access ? { active: true, scope: access.scope, client_id: 'mock-resource-client', sub: subject, token_type: 'Bearer', exp: AT + 300, mock: true } : { active: false, mock: true }), traceparent: headers.traceparent || traceId };
    }
    if (url.pathname === '/as/authorization.oauth2') {
      if (url.searchParams.get('client_id') !== 'mock-auth-client') return { ...fail(401, 'invalid_client', 'Mock accepts only the displayed mock-auth-client.'), traceparent: headers.traceparent || traceId };
      if (url.searchParams.get('response_mode') !== 'pi.flow' || url.searchParams.get('response_type') !== 'code' || url.searchParams.get('code_challenge_method') !== 'S256') return { ...fail(400, 'invalid_request', 'Mock pi.flow needs authorization code and PKCE S256.'), traceparent: headers.traceparent || traceId };
      const asked = (url.searchParams.get('scope') || '').split(' ').filter(Boolean);
      if (asked.some((scope) => !['openid', 'profile', 'chat.read', 'chat.history', 'offline_access'].includes(scope))) return { ...fail(400, 'invalid_scope', 'Mock scope is outside the client allowlist.'), traceparent: headers.traceparent || traceId };
      const state = url.searchParams.get('state');
      flow = { id: 'mock-flow-1', state, nonce: url.searchParams.get('nonce'), verifier: null, redirect: url.searchParams.get('redirect_uri'), scope: asked.join(' '), challenge: url.searchParams.get('code_challenge') };
      return { ...ok({ id: flow.id, status: 'USERNAME_PASSWORD_REQUIRED' }, 200, { 'Set-Cookie': 'PF=ST=mock-flow-cookie; Path=/; HttpOnly' }), traceparent: headers.traceparent || traceId };
    }
    if (url.pathname === '/pf-ws/authn/flows/mock-flow-1' && method === 'POST') {
      if (!flow || headers.Cookie !== 'PF=ST=mock-flow-cookie' || headers['X-XSRF-Header'] !== 'PingFederate') return { ...fail(401, 'invalid_request', 'Mock flow is unknown, used or lacks its synthetic session.'), traceparent: headers.traceparent || traceId };
      let credentials = {}; try { credentials = JSON.parse(body); } catch { /* rejected below */ }
      if (credentials.username !== MOCK_USER.username || credentials.password !== MOCK_USER.password) return { ...ok({ code: 'CREDENTIAL_VALIDATION_FAILED', details: [{ code: 'INVALID_VALUE', message: 'Mock accepts only mock-user / mock-password.' }] }, 400), traceparent: headers.traceparent || traceId };
      // Validate the actual PKCE relation at the token endpoint; no private verifier is exposed here.
      code = { value: 'mock-code-1', challenge: flow.challenge, redirect: flow.redirect };
      return { ...ok({ id: flow.id, status: 'COMPLETED', authorizeResponse: { code: code.value, state: flow.state } }), traceparent: headers.traceparent || traceId };
    }
    return { ...fail(404, 'not_found', 'Mock has no such synthetic protocol endpoint.'), traceparent: headers.traceparent || traceId };
  }
  return { outbound: { call }, settings: { runtimeUrl: () => ORIGIN } };
}
