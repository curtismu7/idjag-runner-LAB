import React, { useState } from 'react';
import { api } from './api.js';
import { Chip, ClaimsTable, TokenView, TraceSteps, ErrorBox } from './components.jsx';
import DiagramView from './DiagramView.jsx';
import SignInDialog from './SignInDialog.jsx';
import { subjectTokenAvailable, traceErrorDetail } from './flow-helpers.js';

const ACT1_DEFAULTS = { username: 'demouser', password: '', clientId: 'idjag-ac-client', scope: 'openid chat.read chat.history' };
const ACT2_DEFAULTS = { resource: 'https://api.resource.example.com/', scope: 'chat.read chat.history' };
// Demo credentials from the SE guide (idjag-* objects created by the setup collection). Shown
// as first-3-chars + mask in the form; the full value is sent to your PingFederate only.
const DEMO_CLIENTS = {
  'idjag-ac-client': 'idjagAcSecret1234',
  'idjag-ras-client': 'rasSecret1234',
  'idjag-introspect': 'introSecret1234',
};
const maskSecret = (s) => (s ? `${s.slice(0, 3)}${'•'.repeat(Math.max(s.length - 3, 3))}` : '');

function SecretInput({ id, label, value, onChange, required = false }) {
  return (
    <label htmlFor={id}>
      {label}
      <input id={id} type="text" autoComplete="off" value={value} required={required} onChange={(e) => onChange(e.target.value)} data-testid={id} />
    </label>
  );
}

function Field({ id, label, ...props }) {
  return (
    <label htmlFor={id}>
      {label}
      <input id={id} {...props} />
    </label>
  );
}

// The diagram is mounted only while its section is open. ReactFlow runs fitView once, when it first measures
// its container; mounted inside a closed <details> the container is 0x0, so the view fitted to nothing and the
// boxes showed tiny in the corner once opened. Mounting on open means it fits the real, visible size.
function FlowDiagramDetails() {
  const [open, setOpen] = useState(false);
  return (
    <details className="card card--neutral flow-diagram-details" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>The flow on one diagram — PingFederate as IdP + enterprise issuer, PingFederate as resource AS, MCP server</summary>
      {open && <DiagramView id="idjagrunner-flow" />}
    </details>
  );
}

export default function FlowTab() {
  const [username, setUsername] = useState(ACT1_DEFAULTS.username);
  const [password, setPassword] = useState('');
  const [clientId, setClientId] = useState(ACT1_DEFAULTS.clientId);
  const [clientSecret, setClientSecret] = useState(DEMO_CLIENTS[ACT1_DEFAULTS.clientId] || '');
  const [scope, setScope] = useState(ACT1_DEFAULTS.scope);
  const [subjectKind, setSubjectKind] = useState('id_token');
  const [resource, setResource] = useState(ACT2_DEFAULTS.resource);
  const [exchangeScope, setExchangeScope] = useState(ACT2_DEFAULTS.scope);

  const [act1Result, setAct1Result] = useState(null);
  const [piFlow, setPiFlow] = useState(null); // { flowId, status } once the authorize flow is open
  const [act2Result, setAct2Result] = useState(null);
  const [redeemResult, setRedeemResult] = useState(null);
  const [introResult, setIntroResult] = useState(null);
  const [refusal, setRefusal] = useState(null);
  const [busy, setBusy] = useState(false);
  const [signinOpen, setSigninOpen] = useState(false);
  const [signinError, setSigninError] = useState(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  const [error, setError] = useState(null);

  const run = async (path, body, apply) => {
    setBusy(true);
    setError(null);
    try {
      apply(await api(path, { method: 'POST', body }));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const openSignIn = () => {
    setSigninError(null);
    setPiFlow(null);
    setSigninOpen(true);
  };
  const closeSignIn = () => {
    setSigninOpen(false);
    setSigninError(null);
    setPiFlow(null);
    setPassword('');
  };
  const submitSignIn = async (event) => {
    event.preventDefault();
    if (dialogBusy || !event.currentTarget.checkValidity()) {
      event.currentTarget.reportValidity();
      return;
    }
    setDialogBusy(true);
    setSigninError(null);
    try {
      const response = await api('/api/flow/act1', {
        method: 'POST',
        body: { ...(piFlow ? { flowId: piFlow.flowId, username, password } : {}), clientId, clientSecret, scope },
      });
      if (response.flowStarted) {
        setPiFlow({ flowId: response.flowId, status: response.status });
      } else if (response.tokens) {
        setAct1Result(response);
        setPassword('');
        setSigninError(null);
        setPiFlow(null);
        setSigninOpen(false);
      }
    } catch (e) {
      e.detail = traceErrorDetail(e.body);
      setSigninError(e);
    } finally {
      setDialogBusy(false);
    }
  };

  const ACT4_CASES = [
    { name: 'unauthorized_client', label: 'Resource AS: wrong client redeems', expect: 'unauthorized_client' },
    { name: 'invalid_target', label: 'Enterprise issuer: wrong resource', expect: 'invalid_target' },
    { name: 'invalid_grant', label: 'Resource AS: forged assertion', expect: 'invalid_grant' },
    { name: 'access_denied', label: 'IdP grant: scope outside client allowlist', expect: 'invalid_scope' },
  ];

  return (
    <div>

      <FlowDiagramDetails />

      <section className="card card--neutral" aria-labelledby="act1-h">
        <h3 id="act1-h"><span className="step-num" aria-hidden="true">1</span>PingFederate · IdP — sign in (pi.flow, then refresh grant)</h3>
        <p className="card-sub">Proves: a real PingFederate issues access + refresh tokens via a pi.flow sign-in (authorize + the flows API password step — no redirect, no password grant), and the refresh grant returns the ID token.</p>
        <p className="secret-note">Sign in in the modal. Your password is used once for the pi.flow credentials step; client settings stay in this tab's memory for the later acts.</p>
        <div className="actions">
          <button className="primary" disabled={busy || dialogBusy || !clientSecret} onClick={openSignIn} data-testid="open-signin">
            {act1Result ? 'Sign in again (pi.flow)' : 'Start pi.flow sign-in'}
          </button>
        </div>
        {act1Result ? (
          <div className="token-panel">
            <TokenView label="ID token" view={act1Result.tokens.idToken} />
            <TokenView label="Access token" view={act1Result.tokens.accessToken} />
            <TokenView label="Refresh token" view={act1Result.tokens.refreshToken} />
            <TraceSteps steps={act1Result.trace} />
          </div>
        ) : null}
      </section>

      <section className="card card--neutral" aria-labelledby="act2-h">
        <h3 id="act2-h"><span className="step-num" aria-hidden="true">2</span>PingFederate · Enterprise issuer — exchange the subject token for the ID-JAG</h3>
        <p className="card-sub">Proves: PF issues an ID-JAG whose header typ is oauth-id-jag+jwt — an authorization grant, not an access token.</p>
        <div className="form-grid">
          <label htmlFor="f-kind">
            Subject token kind
            <select id="f-kind" value={subjectKind} onChange={(e) => setSubjectKind(e.target.value)}>
              <option value="id_token">id_token</option>
              <option value="refresh_token">refresh_token</option>
              <option value="access_token">access_token</option>
            </select>
          </label>
          <Field id="f-res" label="Resource (audience URI)" value={resource} onChange={(e) => setResource(e.target.value)} placeholder="https://resource.example/api" />
          <Field id="f-escope" label="Grant scope" value={exchangeScope} onChange={(e) => setExchangeScope(e.target.value)} />
        </div>
        <div className="actions">
          <button className="primary" disabled={busy || !clientSecret || !subjectTokenAvailable(act1Result?.tokens, subjectKind)}
            onClick={() => run('/api/flow/act2', { subjectKind, resource, scope: exchangeScope, clientId, clientSecret }, setAct2Result)}>
            Run Act 2
          </button>
        </div>
        {!act1Result ?
          <p className="secret-note">Sign in with Act 1 first to provide the subject token for Act 2.</p>
          : !subjectTokenAvailable(act1Result.tokens, subjectKind) ?
            <p className="secret-note">Act 1 did not return {subjectKind}. Choose another subject token kind, or sign in with the required scope.</p>
            : null}
        <p className="secret-note">Secrets stay in this tab's memory only.</p>
        {act2Result ? (
          <div className="token-panel" data-testid="act2-result">
            <TokenView label="ID-JAG" view={act2Result.idJag} />
            <TraceSteps steps={act2Result.trace} />
          </div>
        ) : null}
      </section>

      <section className="card card--neutral" aria-labelledby="act3-h">
        <h3 id="act3-h"><span className="step-num" aria-hidden="true">3</span>PingFederate · Resource AS — redeem the ID-JAG (jwt-bearer), then introspect</h3>
        <p className="card-sub">Proves: only the resource client can redeem the grant (jwt-bearer), and the result is an ordinary access token.</p>
        <div className="actions">
          <button className="primary" disabled={busy || !clientSecret || !act2Result}
            onClick={() => run('/api/flow/act3/redeem', { clientId, clientSecret, scope: exchangeScope }, setRedeemResult)}>
            Redeem ID-JAG
          </button>
          <button disabled={busy || !clientSecret || !redeemResult}
            onClick={() => run('/api/flow/act3/introspect', { clientId, clientSecret }, setIntroResult)}>
            Introspect access token
          </button>
        </div>
        {!act2Result ? <p className="secret-note">Run Act 2 first — Act 3 redeems the ID-JAG that Act 2 minted (it lives about 5 minutes).</p> : null}
        {redeemResult?.redeemRefusal ? (
          <div className="result-ok" data-testid="redeem-refusal">
            PF refused the redeem as designed: <span className="mono">{redeemResult.pfError}</span>
            {redeemResult.pfErrorDescription ? <span> — {redeemResult.pfErrorDescription}</span> : null}
            <p className="card-sub">The ID-JAG is single-purpose and short-lived (~5 minutes): run Act 2 again for a fresh one.</p>
            <TraceSteps steps={redeemResult.trace} />
          </div>
        ) : redeemResult ? (
          <div className="token-panel">
            <TokenView label="Redeemed access token" view={redeemResult.tokens.accessToken} />
            <TraceSteps steps={redeemResult.trace} />
          </div>
        ) : null}
        {introResult ? (
          <div className="token-panel" data-testid="introspection">
            <h4>Introspection result</h4>
            <ClaimsTable claims={introResult.introspection} />
            <TraceSteps steps={introResult.trace} />
          </div>
        ) : null}
      </section>

      <section className="card card--neutral" aria-labelledby="act4-h">
        <h3 id="act4-h"><span className="step-num" aria-hidden="true">4</span>Policy checks — what each server refuses</h3>
        <p className="card-sub">Proves: policy still holds when a caller does the wrong thing. A refusal here is the expected result.</p>
        <div className="actions">
          {ACT4_CASES.map((c) => (
            <button key={c.name} disabled={busy}
              onClick={() => run(`/api/flow/act4/${c.name}`, { clientId, clientSecret }, setRefusal)}>
              {c.label} (expect {c.expect})
            </button>
          ))}
        </div>
        {refusal ? (
          <div className="result-ok" data-testid="act4-result">
            PF refused as designed: <span className="mono">{refusal.pfError}</span>
            {refusal.pfErrorDescription ? <span> — {refusal.pfErrorDescription}</span> : null}
            <TraceSteps steps={refusal.trace} />
          </div>
        ) : null}
      </section>

      <SignInDialog open={signinOpen} step={piFlow ? 'credentials' : 'settings'} busy={dialogBusy} error={signinError} onSubmit={submitSignIn} onCancel={closeSignIn}>
        <div className="form-grid">
          {piFlow ? (
            <>
              <Field id="f-user" label="Username" value={username} autoComplete="username" required onChange={(e) => setUsername(e.target.value)} />
              <Field id="f-pass" label="Password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} data-testid="f-pass" />
            </>
          ) : (
            <>
              <Field id="f-cid" label="Client ID" value={clientId} required onChange={(e) => {
                setClientId(e.target.value);
                if (DEMO_CLIENTS[e.target.value]) setClientSecret(DEMO_CLIENTS[e.target.value]);
              }} />
              <SecretInput id="f-csec" label={`Client secret (demo: ${maskSecret(DEMO_CLIENTS[clientId] || '')})`} value={clientSecret} required onChange={setClientSecret} />
              <Field id="f-scope" label="Scope" value={scope} required onChange={(e) => setScope(e.target.value)} />
            </>
          )}
        </div>
      </SignInDialog>
      <ErrorBox error={error} />
    </div>
  );
}
