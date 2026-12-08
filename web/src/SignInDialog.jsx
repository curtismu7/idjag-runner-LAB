import React, { useEffect, useRef } from 'react';

export default function SignInDialog({ open, step, busy, error, children, onSubmit, onCancel }) {
  const dialogRef = useRef(null);
  const openerRef = useRef(null);
  const titleId = step === 'credentials' ? 'signin-credentials-title' : 'signin-settings-title';

  useEffect(() => {
    if (open) {
      openerRef.current = document.activeElement;
      dialogRef.current?.showModal();
    } else if (dialogRef.current?.open) {
      dialogRef.current.close();
    }
  }, [open]);

  useEffect(() => {
    if (open) dialogRef.current?.querySelector('input')?.focus();
  }, [open, step]);

  return (
    <dialog
      ref={dialogRef}
      className="signin-dialog"
      aria-labelledby={titleId}
      data-testid="signin-dialog"
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        const controls = [...dialogRef.current.querySelectorAll('input:not([disabled]), button:not([disabled])')];
        const first = controls[0];
        const last = controls.at(-1);
        if (event.shiftKey && event.target === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && event.target === last) {
          event.preventDefault();
          first?.focus();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
      onClose={() => { openerRef.current?.focus(); }}
    >
      <form onSubmit={onSubmit}>
        <h2 id={titleId}>Sign in to PingFederate</h2>
        <p className="card-sub">Native <code>pi.flow</code> sign-in with authorization code and PKCE. No redirect or embedded login page.</p>
        <p className="secret-note" data-testid="piflow-open">
          {step === 'credentials'
            ? 'Your pi.flow is open. Submit your credentials once to PingFederate; the password is never stored or shown.'
            : 'Start the flow, then enter your credentials here. Secrets go only to your configured PingFederate.'}
        </p>
        <fieldset disabled={busy}>
          {children}
        </fieldset>
        {error ? <div className="error-box" role="alert" data-testid="signin-error">{error.message || 'Sign-in failed.'}{error.detail ? <p>{error.detail}</p> : null}</div> : null}
        <div className="actions">
          <button type="submit" className="primary" disabled={busy} data-testid="signin-submit">
            {busy ? 'Signing in…' : step === 'credentials' ? 'Submit credentials' : 'Continue to credentials'}
          </button>
          <button type="button" onClick={onCancel} disabled={busy}>Cancel</button>
        </div>
      </form>
    </dialog>
  );
}
