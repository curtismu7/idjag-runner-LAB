import React, { useState } from 'react';
import { api } from './api.js';
import { TraceSteps, ErrorBox } from './components.jsx';

export default function TraceTab() {
  const [steps, setSteps] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [empty, setEmpty] = useState('');

  const load = async (step, instruction) => {
    setBusy(true);
    setError(null);
    setSteps([]);
    try {
      const r = await api('/api/trace/last', { method: 'POST', body: { step } });
      setSteps(r.trace || []);
      setEmpty(r.trace?.length ? '' : `No trace available. ${instruction}`);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <h1>Trace</h1>
      <p>Every request/response pair of the most recently completed act, in timing order, with its W3C traceparent. A refused hop is labelled.</p>
      <div className="actions">
        <button disabled={busy} onClick={() => load('redeem', 'Redeem the ID-JAG in Act 3 first.')}>Last redeem</button>
        <button disabled={busy} onClick={() => load('introspect', 'Introspect the access token in Act 3 first.')}>Last introspect</button>
      </div>
      <ErrorBox error={error} />
      {empty ? <p className="secret-note">{empty}</p> : null}
      <TraceSteps steps={steps} />
      {steps.length > 0 ? (
        <p className="card-sub">{steps.length} hop{steps.length === 1 ? '' : 's'} recorded.</p>
      ) : null}
    </div>
  );
}
