import { describe, it, expect, beforeEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, fireEvent, within } from '@testing-library/react';
import React from 'react';
import FlowTab, { commandFor, DEMO_CLIENTS } from './FlowTab.jsx';
import ShellBar from './top-menu/ShellBar.jsx';

const success = (body) => ({ ok: true, json: () => Promise.resolve(body) });
const failure = (body) => ({ ok: false, status: 409, json: () => Promise.resolve(body) });
const token = { masked: 'abc...xyz', length: 10, kind: 'JWT', claims: { sub: 'test-user' } };

const pickMotion = (reduce) => vi.stubGlobal('matchMedia', (query) => ({
  matches: reduce && query.includes('prefers-reduced-motion'), media: query,
  addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
}));

beforeEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); vi.unstubAllGlobals(); pickMotion(true); });

describe('Console protocol commands', () => {
  it('starts with real, empty evidence and retained destinations do not fabricate an agent', () => {
    render(<FlowTab />);
    expect(screen.getByRole('heading', { name: 'ID-JAG Runner · real PingFederate' })).toBeTruthy();
    expect(screen.getByTestId('tokens-empty')).toHaveTextContent('Nothing is fabricated for an empty run');
    expect(screen.getAllByTestId('console-empty-run')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Send' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('composer-step')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getAllByRole('button', { name: 'Start pi.flow sign-in' })).toHaveLength(1);
    expect(screen.getByText(/not an LLM chatbot/)).toBeTruthy();
    expect(commandFor('  exchange   for an id-jag ').id).toBe('act2');
    expect(commandFor('please log me in')).toBeNull();
  });

  it('unmatched text gets local guidance, makes no PF call and does not echo raw secrets', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    const input = screen.getByRole('textbox', { name: 'Message the agent' });
    fireEvent.change(input, { target: { value: 'use this password hunter2 and call MCP' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(/no LLM\. Type an exact protocol command/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('turns')).not.toHaveTextContent('hunter2');
  });

  it('local prerequisites stand in for no prior run and make no request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    const input = screen.getByRole('textbox', { name: 'Message the agent' });
    fireEvent.change(input, { target: { value: 'Exchange for an ID-JAG' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(/Act 1 has not supplied id_token/)).toBeTruthy();
    fireEvent.change(input, { target: { value: 'Redeem ID-JAG' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(/Run Act 2 first/)).toBeTruthy();
    fireEvent.change(input, { target: { value: 'Introspect access token' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(/Redeem an ID-JAG successfully first/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('tokens-empty')).toBeTruthy();
  });

  it('a protocol preset visibly fills the real composer, then dispatches exactly one action after 600 ms', async () => {
    const fetchMock = vi.fn().mockReturnValue(new Promise(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    pickMotion(false);
    render(<FlowTab />);
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'Act 4 · Expected refusals' } });
    try {
      vi.useFakeTimers();
      const preset = screen.getByTestId('console-prompt-invalid_grant');
      act(() => { preset.click(); preset.click(); });
      expect(screen.getByTestId('composer-input')).toHaveValue('');
      await act(async () => { vi.advanceTimersByTime(25); });
      expect(screen.getByTestId('composer-input')).toHaveValue('R');
      // One character per interval for this short prompt. The final interval
      // establishes the full draft and starts the independent 600 ms hold.
      const fillTicks = Math.ceil('Resource AS: forged assertion'.length / Math.ceil('Resource AS: forged assertion'.length / 48));
      await act(async () => { vi.advanceTimersByTime((fillTicks - 1) * 25); });
      expect(screen.getByTestId('composer-input')).toHaveValue('Resource AS: forged assertion');
      expect(screen.getByTestId('composer-input')).toHaveFocus();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(preset).toHaveAttribute('aria-disabled', 'true');
      await act(async () => { vi.advanceTimersByTime(599); });
      expect(fetchMock).not.toHaveBeenCalled();
      await act(async () => { vi.advanceTimersByTime(1); });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await act(() => vi.waitFor(() => expect(screen.getByTestId('composer-input')).toHaveValue('')));
      await act(() => { vi.advanceTimersByTime(700); });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it.each(['editing', 'Reset', 'Show details', 'unmount'])('%s cancels a preset before its automatic protocol submission', async (action) => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const page = render(<FlowTab />);
      fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'Act 2 · Exchange' } });
      fireEvent.click(screen.getByTestId('console-prompt-act2'));
      expect(screen.getByTestId('composer-input')).toHaveValue('Exchange for an ID-JAG');
      if (action === 'editing') fireEvent.change(screen.getByTestId('composer-input'), { target: { value: 'An edited protocol draft' } });
      else if (action === 'Reset') act(() => { window.dispatchEvent(new CustomEvent('lab:top-menu-reset')); });
      else if (action === 'Show details') fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
      else page.unmount();
      await act(() => { vi.advanceTimersByTime(900); });
      expect(screen.queryAllByTestId('turn')).toHaveLength(0);
      expect(fetchMock).not.toHaveBeenCalled();
      if (action === 'editing' || action === 'Show details') {
        if (action === 'Show details') {
          fireEvent.click(screen.getByRole('button', { name: 'Console view' }));
          await act(() => { vi.advanceTimersByTime(900); });
          expect(fetchMock).not.toHaveBeenCalled();
        }
        expect(screen.getByTestId('composer-input')).toHaveValue(action === 'editing' ? 'An edited protocol draft' : 'Exchange for an ID-JAG');
      }
      if (action === 'Reset') expect(screen.getByTestId('composer-input')).toHaveValue('');
    } finally { vi.useRealTimers(); }
  });

  it('a preset and repeated Send dispatch exactly one existing action', async () => {
    let resolve;
    const pending = new Promise((done) => { resolve = done; });
    const fetchMock = vi.fn().mockReturnValue(pending);
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'Act 4 · Expected refusals' } });
    fireEvent.click(screen.getByTestId('console-prompt-invalid_grant'));
    expect(screen.getByTestId('composer-input')).toHaveValue('Resource AS: forged assertion');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('composer-input')).toHaveValue('');
    expect(screen.getByTestId('composer-send')).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    expect(screen.getByTestId('agent-head')).toHaveTextContent('Running');
    expect(screen.getByTestId('agent-head')).not.toHaveTextContent('Ready');
    const input = screen.getByRole('textbox', { name: 'Message the agent' });
    fireEvent.change(input, { target: { value: 'Resource AS: forged assertion' } });
    fireEvent.submit(input.closest('form'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    resolve(success({ expected: true, refused: true, pfStatus: 400, pfError: 'invalid_grant', runId: 'run-refusal', hops: [{ n: 1, kind: 'verdict', from: 'bff', to: 'idp', verdict: 'deny', title: 'PF returned invalid_grant', response: { status: 400, body: { error: 'invalid_grant' } } }], record: { runId: 'run-refusal', rows: [] }, trace: [] }));
    expect(await screen.findByTestId('act4-result')).toBeTruthy();
    await vi.waitFor(() => expect(screen.getByTestId('turns')).toHaveTextContent('PingFederate returned the expected refusal: invalid_grant'));
    expect(screen.getByTestId('turns')).toHaveTextContent('REFUSED');
    expect(screen.getByTestId('verdict-banner')).toHaveTextContent('Expected OAuth refusal: invalid_grant');
    expect(screen.queryByRole('button', { name: 'Run file' })).toBeNull();
    fireEvent.click(screen.getByTestId('toggle-run-record'));
    await vi.waitFor(() => expect(localStorage.getItem('cal.ev.record:idjag-runner')).toBe('on'));
    expect(screen.getByTestId('toggle-run-record')).toHaveAttribute('aria-pressed', 'true');
    const runDestination = await screen.findByRole('button', { name: 'Run file' });
    expect(localStorage.getItem('cal.ev.record:idjag-runner')).toBe('on');
    fireEvent.click(runDestination);
    await vi.waitFor(() => expect(screen.getAllByTestId('run-observability')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    await vi.waitFor(() => expect(screen.getByTestId('toggle-run-record')).toHaveAttribute('aria-pressed', 'true'));
    fireEvent.click(screen.getByTestId('toggle-run-record'));
    expect(localStorage.getItem('cal.ev.record:idjag-runner')).toBe('off');
    await vi.waitFor(() => expect(screen.queryByTestId('run-observability')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Run file' })).toBeNull();
    expect(screen.getByTestId('verdict-banner')).toHaveTextContent('Expected OAuth refusal: invalid_grant');
  });

  it('Real sends the intended auth, resource and introspection clients through Acts 1–4', async () => {
    const responses = {
      '/api/flow/act2': { idJag: token, hops: [], trace: [] },
      '/api/flow/act3/redeem': { tokens: { accessToken: token }, hops: [], trace: [] },
      '/api/flow/act3/introspect': { introspection: { active: true }, hops: [], trace: [] },
      ...Object.fromEntries(['unauthorized_client', 'invalid_target', 'invalid_grant', 'access_denied'].map((id) => [`/api/flow/act4/${id}`, { expected: true, refused: true, pfStatus: id === 'unauthorized_client' ? 401 : 400, pfError: id === 'access_denied' ? 'invalid_scope' : id, hops: [{ n: 1, title: 'Recorded refusal', verdict: 'deny' }], trace: [] }])),
    };
    const fetchMock = vi.fn(async (path, options) => {
      if (path === '/api/flow/act1' && !JSON.parse(options.body).flowId) return success({ flowStarted: true, flowId: 'flow-one', status: 'USERNAME_PASSWORD_REQUIRED', trace: [] });
      if (path === '/api/flow/act1') return success({ tokens: { idToken: token, refreshToken: token }, hops: [], trace: [] });
      return success(responses[path]);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    fireEvent.click(screen.getByTestId('console-prompt-act1'));
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to credentials' }));
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'test-only-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit credentials' }));
    await screen.findByText(/Sign-in completed/);
    for (const id of ['act2', 'redeem', 'introspect', 'unauthorized_client', 'invalid_target', 'invalid_grant', 'access_denied']) {
      fireEvent.change(screen.getByLabelText('Category'), { target: { value: id === 'act2' ? 'Act 2 · Exchange' : ['redeem', 'introspect'].includes(id) ? 'Act 3 · Redeem and inspect' : 'Act 4 · Expected refusals' } });
      const preset = screen.getByTestId(`console-prompt-${id}`);
      await vi.waitFor(() => expect(preset.getAttribute('aria-disabled') !== 'true').toBe(true));
      fireEvent.click(preset);
      const path = ['redeem', 'introspect'].includes(id) ? `/api/flow/act3/${id}` : id.startsWith('act') ? `/api/flow/${id}` : `/api/flow/act4/${id}`;
      await vi.waitFor(() => expect(fetchMock.mock.calls.some(([called]) => called === path)).toBe(true));
      await vi.waitFor(() => expect(preset.getAttribute('aria-disabled') !== 'true').toBe(true));
    }
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(9));
    const requests = Object.fromEntries(fetchMock.mock.calls.filter(([path]) => path !== '/api/flow/act1').map(([path, options]) => [path, JSON.parse(options.body)]));
    expect(requests['/api/flow/act2']).toMatchObject({ clientId: 'idjag-ac-client', clientSecret: DEMO_CLIENTS['idjag-ac-client'] });
    expect(requests['/api/flow/act3/redeem']).toMatchObject({ clientId: 'idjag-ras-client', clientSecret: DEMO_CLIENTS['idjag-ras-client'] });
    expect(requests['/api/flow/act3/introspect']).toMatchObject({ clientId: 'idjag-introspect', clientSecret: DEMO_CLIENTS['idjag-introspect'] });
    expect(requests['/api/flow/act4/unauthorized_client']).toMatchObject({ clientId: 'idjag-introspect', clientSecret: DEMO_CLIENTS['idjag-introspect'] });
    expect(requests['/api/flow/act4/invalid_target']).toMatchObject({ clientId: 'idjag-ac-client', clientSecret: DEMO_CLIENTS['idjag-ac-client'] });
    expect(requests['/api/flow/act4/invalid_grant']).toMatchObject({ resourceClientId: 'idjag-ras-client', clientSecret: DEMO_CLIENTS['idjag-ras-client'] });
    expect(requests['/api/flow/act4/access_denied']).toMatchObject({ clientId: 'idjag-ac-client', clientSecret: DEMO_CLIENTS['idjag-ac-client'] });
  }, 20000);

  it('a late response cannot republish after reset or unmount', async () => {
    let resolveReset;
    const resetPending = new Promise((resolve) => { resolveReset = resolve; });
    const fetchMock = vi.fn().mockReturnValueOnce(resetPending);
    vi.stubGlobal('fetch', fetchMock);
    const { unmount } = render(<FlowTab />);
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'Act 4 · Expected refusals' } });
    fireEvent.click(screen.getByTestId('console-prompt-invalid_grant'));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    act(() => { window.dispatchEvent(new CustomEvent('lab:top-menu-reset')); });
    expect(screen.queryByTestId('turns')).toBeNull();
    expect(screen.getByTestId('tokens-empty')).toBeTruthy();
    await act(async () => { resolveReset(success({ runId: 'stale-after-reset', expected: true, refused: true, pfStatus: 400, pfError: 'invalid_grant', hops: [{ n: 1, title: 'stale', verdict: 'deny' }], record: { runId: 'stale-after-reset' } })); await resetPending; });
    expect(screen.queryByTestId('turns')).toBeNull();
    expect(screen.queryByText(/stale-after-reset|PF returned the expected refusal/i)).toBeNull();
    expect(screen.getByTestId('tokens-empty')).toBeTruthy();

    let resolveUnmount;
    const unmountPending = new Promise((resolve) => { resolveUnmount = resolve; });
    fetchMock.mockReturnValueOnce(unmountPending);
    fireEvent.click(screen.getByTestId('console-prompt-invalid_grant'));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    unmount();
    await act(async () => { resolveUnmount(success({ runId: 'stale-after-unmount', expected: true, refused: true, pfStatus: 400, pfError: 'invalid_grant', hops: [{ n: 1, title: 'stale', verdict: 'deny' }], record: { runId: 'stale-after-unmount' } })); await unmountPending; });
    expect(document.body).not.toHaveTextContent('stale-after-unmount');
  });

  it('a pending credentials request blocks duplicate and overlapping submissions until it settles', async () => {
    let finish;
    const pending = new Promise((resolve) => { finish = resolve; });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(success({ flowStarted: true, flowId: 'flow-one', status: 'USERNAME_PASSWORD_REQUIRED', trace: [] }))
      .mockReturnValueOnce(pending);
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    fireEvent.click(screen.getByTestId('console-prompt-act1'));
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to credentials' }));
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'test-only-password' } });
    const submit = screen.getByRole('button', { name: 'Submit credentials' });
    const form = submit.closest('form');
    fireEvent.click(submit);
    fireEvent.submit(form);
    fireEvent.submit(form);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('open-signin')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await act(async () => { finish(success({ runId: 'run-signin', tokens: { idToken: token }, hops: [{ n: 1, title: 'PF returned tokens', verdict: 'ok' }], record: { runId: 'run-signin', rows: [] } })); await pending; });
    expect(await screen.findByTestId('turns')).toHaveTextContent('Sign-in completed');
    expect(screen.getAllByTestId('turn')).toHaveLength(1);
    expect(screen.queryByRole('dialog', { name: 'Sign in to PingFederate' })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a stale sign-in response cannot publish after reset', async () => {
    let finish;
    const pending = new Promise((resolve) => { finish = resolve; });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(success({ flowStarted: true, flowId: 'flow-one', status: 'USERNAME_PASSWORD_REQUIRED', trace: [] }))
      .mockReturnValueOnce(pending);
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    fireEvent.click(screen.getByTestId('console-prompt-act1'));
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to credentials' }));
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'test-only-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit credentials' }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    act(() => { window.dispatchEvent(new CustomEvent('lab:top-menu-reset')); });
    await act(async () => { finish(success({ runId: 'stale-signin', tokens: { idToken: token }, hops: [{ n: 1, title: 'stale', verdict: 'ok' }], record: { runId: 'stale-signin', rows: [] } })); await pending; });
    expect(screen.queryByTestId('turns')).toBeNull();
    expect(screen.queryByTestId('run-observability')).toBeNull();
    expect(screen.getByTestId('tokens-empty')).toBeTruthy();
  });

  it('Show details keeps the same agent, controls, command and evidence state; Console view returns', async () => {
    render(<FlowTab />);
    fireEvent.change(screen.getByLabelText('Resource (audience URI)'), { target: { value: 'https://resource.example/a-very-long-resource-audience' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Message the agent' }), { target: { value: 'An unmatched but deliberately long command '.repeat(4) } });
    const agent = screen.getByTestId('agent-column');
    fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    expect(screen.queryByTestId('console-view')).toBeNull();
    expect(screen.getByTestId('evidence-column')).toBeTruthy();
    expect(screen.getByTestId('agent-column')).toBe(agent);
    expect(screen.getByRole('button', { name: 'Start pi.flow sign-in' })).toBeTruthy();
    expect(screen.getByLabelText('Resource (audience URI)')).toHaveValue('https://resource.example/a-very-long-resource-audience');
    expect(screen.getByRole('textbox', { name: 'Message the agent' })).toHaveValue('An unmatched but deliberately long command '.repeat(4));
    for (const view of ['sequence', 'reel', 'topology', 'tokens', 'flow']) {
      fireEvent.click(screen.getByTestId(`evtab-${view}`));
      expect(screen.getByTestId(`evtab-${view}`)).toHaveAttribute('aria-pressed', 'true');
    }
    fireEvent.click(screen.getByRole('button', { name: 'Console view' }));
    expect(screen.getByTestId('console-view')).toBeTruthy();
    expect(screen.getByTestId('agent-column')).toBe(agent);
    expect(screen.getByRole('textbox', { name: 'Message the agent' })).toHaveValue('An unmatched but deliberately long command '.repeat(4));
  });

  it('an external header receives the switch in both directions without remounting the agent', async () => {
    function HeaderFixture() {
      const [extra, setExtra] = React.useState(null);
      return <><ShellBar extra={extra} brand={{ name: 'Test' }} /><FlowTab externalHeader onViewChange={(_view, next) => setExtra(next)} /></>;
    }
    render(<HeaderFixture />);
    const agent = screen.getByTestId('agent-column');
    const details = await screen.findByRole('button', { name: 'Show details' });
    expect(details.closest('[data-testid="top-menu"]')).toBeTruthy();
    fireEvent.click(details);
    expect(await screen.findByRole('button', { name: 'Console view' })).toBeTruthy();
    expect(screen.getByTestId('agent-column')).toBe(agent);
    fireEvent.click(screen.getByRole('button', { name: 'Console view' }));
    expect(await screen.findByRole('button', { name: 'Show details' })).toBeTruthy();
    expect(screen.getByTestId('agent-column')).toBe(agent);
    expect(screen.getByRole('textbox', { name: 'Message the agent' })).toBeTruthy();
  });
});

describe('action lifecycle and truthful outcomes', () => {
  it('direct sign-in owns one turn and publishes its recorded response', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(success({ flowStarted: true, flowId: 'flow-direct', status: 'USERNAME_PASSWORD_REQUIRED', trace: [] }))
      .mockResolvedValueOnce(success({ runId: 'run-direct', tokens: { idToken: token }, hops: [{ n: 1, title: 'PF returned tokens', verdict: 'ok' }], record: { runId: 'run-direct', rows: [] } }));
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    fireEvent.click(screen.getByTestId('open-signin'));
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to credentials' }));
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'test-only-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit credentials' }));
    expect(await screen.findByTestId('turns')).toHaveTextContent('Sign-in completed');
    expect(screen.getAllByTestId('turn')).toHaveLength(1);
    expect(screen.getByTestId('composer-step')).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('cancelling sign-in settles its turn and lets another command run without stale sign-in evidence', async () => {
    let finishSignIn;
    const pending = new Promise((resolve) => { finishSignIn = resolve; });
    const fetchMock = vi.fn().mockReturnValue(pending);
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    fireEvent.click(screen.getByTestId('console-prompt-act1'));
    expect(await screen.findByRole('button', { name: 'Cancel' })).toBeTruthy();
    expect(screen.getByTestId('composer-send')).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await vi.waitFor(() => expect(screen.getByTestId('console-prompt-act1')).not.toHaveAttribute('aria-disabled', 'true'));
    expect(screen.getByTestId('turns')).toHaveTextContent('dialog closed before completion');
    expect(screen.getAllByTestId('turn')).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'Act 2 · Exchange' } });
    fireEvent.click(screen.getByTestId('console-prompt-act2'));
    expect(await screen.findByText(/Act 1 has not supplied id_token/)).toBeTruthy();
    await act(async () => { finishSignIn(success({ flowStarted: true, flowId: 'abandoned', trace: [] })); await pending; });
    expect(screen.queryByText(/abandoned/)).toBeNull();
    expect(screen.getAllByTestId('turn')).toHaveLength(2);
  });

  it('a successful Act 4 HTTP reply is not presented as an OAuth refusal', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(success({ runId: 'unexpected-success', expected: true, refused: false, pfStatus: 200, pfError: null, hops: [{ n: 1, title: 'PF accepted probe', verdict: 'ok', response: { status: 200, body: { issued_token: 'masked' } } }], record: { runId: 'unexpected-success', rows: [] }, trace: [] })));
    render(<FlowTab />);
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'Act 4 · Expected refusals' } });
    fireEvent.click(screen.getByTestId('console-prompt-invalid_grant'));
    expect(await screen.findByText(/Resource AS: forged assertion completed/)).toBeTruthy();
    expect(screen.getByTestId('turns')).not.toHaveTextContent('returned the expected refusal');
    expect(screen.queryByTestId('act4-result')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    expect(screen.queryByTestId('verdict-banner')).toBeNull();
    expect(screen.getByTestId('agent-column')).not.toHaveTextContent('REFUSED');
  });
});

describe('Console sign-in evidence', () => {
  it('a Console command drives both existing dialog phases and one recorded response run', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(success({ flowStarted: true, flowId: 'flow-one', status: 'USERNAME_PASSWORD_REQUIRED', trace: [] }))
      .mockResolvedValueOnce(success({ runId: 'run-signin', tokens: { idToken: token, accessToken: token, refreshToken: token }, hops: [{ n: 1, kind: 'sign-in', from: 'bff', to: 'idp', verdict: 'ok', title: 'PF returned tokens', response: { status: 200, body: { ok: true } } }], record: { runId: 'run-signin', rows: [] }, trace: [] }));
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    fireEvent.click(screen.getByTestId('console-prompt-act1'));
    const dialog = await screen.findByRole('dialog', { name: 'Sign in to PingFederate' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue to credentials' }));
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'test-only-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit credentials' }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('signin-error')).toBeNull();
    await vi.waitFor(() => expect(screen.getByTestId('turns')).toHaveTextContent('Sign-in completed'));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).not.toHaveProperty('password');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ flowId: 'flow-one', password: 'test-only-password' });
    expect(document.body).not.toHaveTextContent('test-only-password');
    expect(screen.getAllByTestId('turn')).toHaveLength(1);
    await vi.waitFor(() => expect(screen.queryByRole('dialog', { name: 'Sign in to PingFederate' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    fireEvent.click(await screen.findByTestId('toggle-run-record'));
    await vi.waitFor(() => expect(localStorage.getItem('cal.ev.record:idjag-runner')).toBe('on'));
    fireEvent.click(await screen.findByRole('button', { name: 'Run file' }));
    await vi.waitFor(() => expect(screen.getAllByTestId('run-observability')).toHaveLength(1));
    expect(screen.getByTestId('agent-column')).toBeTruthy();
    expect(screen.getAllByTestId('turn')).toHaveLength(1);
  });

  it('a terminal sign-in error releases the command and closing its dialog preserves the failed run', async () => {
    const failed = { error: 'act1_refresh_failed', message: 'The refresh grant did not return an ID token; start a new Act 1 sign-in', failed: true, runId: 'run-refresh-failed', hops: [{ n: 1, kind: 'sign-in', from: 'bff', to: 'idp', verdict: 'error', title: 'Refresh refused', response: { status: 400, body: { error: 'invalid_grant' } } }], record: { runId: 'run-refresh-failed', rows: [{ id: 'refresh-row', step: 'act1', layer: 'person', product: 'pingfederate', outcome: 'refused', origin: 'response', message: 'PingFederate replied HTTP 400 invalid_grant' }] } };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(success({ flowStarted: true, flowId: 'flow-refresh-failed', status: 'USERNAME_PASSWORD_REQUIRED' }))
      .mockResolvedValueOnce(failure(failed));
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    fireEvent.click(screen.getByTestId('console-prompt-act1'));
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to credentials' }));
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'test-only-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit credentials' }));
    expect(await screen.findByTestId('signin-error')).toHaveTextContent('start a new Act 1 sign-in');
    // Publish the error before finishing the pending state update. The retry
    // must wait for that terminal state, not click during the pending response.
    expect(await screen.findByRole('button', { name: 'Continue to credentials' })).toBeTruthy();
    expect(screen.getByTestId('turns')).toHaveTextContent('FAILED');
    expect(screen.getByTestId('turns')).toHaveTextContent('did not complete');
    expect(screen.getByTestId('turns')).not.toHaveTextContent('Sign in with pi.flow completed.');
    expect(screen.getByRole('textbox', { name: 'Message the agent' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Expand step 1' }));
    expect(screen.getByTestId('console-trace-1')).toHaveTextContent('Refresh refused');
    // The settled failed attempt may be restarted without cancelling first: a new
    // settings submission must start Act 1, never reuse its failed flowId.
    await vi.waitFor(() => expect(screen.getByTestId('piflow-open')).toHaveTextContent('Start the flow, then enter'));
    fetchMock
      .mockResolvedValueOnce(success({ flowStarted: true, flowId: 'flow-retry', status: 'USERNAME_PASSWORD_REQUIRED' }))
      .mockResolvedValueOnce(success({ runId: 'run-retry', tokens: { idToken: token, accessToken: token, refreshToken: token }, hops: [], record: { runId: 'run-retry', rows: [] }, trace: [] }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue to credentials' }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).not.toHaveProperty('flowId');
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).not.toHaveProperty('password');
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'test-retry-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit credentials' }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('turns')).toHaveTextContent('Sign-in completed');
    expect(screen.getAllByTestId('turn')).toHaveLength(2);
    expect(screen.getAllByTestId('turn')[0]).toHaveTextContent('1 step hidden');
    expect(screen.getAllByTestId('turn')[1]).toHaveTextContent('Sign-in completed');
    expect(document.body).not.toHaveTextContent('test-retry-password');
    // The independent cancellation case above verifies that closing a pending
    // action does not publish stale sign-in evidence.
  });

  it('a cancelled fresh sign-in retains the earlier terminal failure and its Run file', async () => {
    const failed = { error: 'act1_refresh_failed', message: 'The refresh grant did not return an ID token; start a new Act 1 sign-in', failed: true, runId: 'run-refresh-failed', hops: [{ n: 1, kind: 'sign-in', from: 'bff', to: 'idp', verdict: 'error', title: 'Refresh refused', response: { status: 400, body: { error: 'invalid_grant' } } }], record: { runId: 'run-refresh-failed', rows: [{ id: 'refresh-row', step: 'act1', layer: 'person', product: 'pingfederate', outcome: 'refused', origin: 'response', message: 'PingFederate replied HTTP 400 invalid_grant' }] } };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(success({ flowStarted: true, flowId: 'flow-refresh-failed', status: 'USERNAME_PASSWORD_REQUIRED' }))
      .mockResolvedValueOnce(failure(failed))
      .mockResolvedValueOnce(success({ flowStarted: true, flowId: 'flow-retry', status: 'USERNAME_PASSWORD_REQUIRED' }));
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    fireEvent.click(screen.getByTestId('console-prompt-act1'));
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to credentials' }));
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'test-only-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit credentials' }));
    expect(await screen.findByTestId('signin-error')).toHaveTextContent('start a new Act 1 sign-in');
    expect(await screen.findByRole('button', { name: 'Continue to credentials' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Continue to credentials' }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).not.toHaveProperty('flowId');
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).not.toHaveProperty('password');
    expect(await screen.findByLabelText('Password')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await vi.waitFor(() => expect(screen.getByTestId('console-prompt-act1')).not.toHaveAttribute('aria-disabled', 'true'));
    fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    expect(screen.getAllByTestId('turn')).toHaveLength(2);
    expect(screen.getAllByTestId('turn')[0]).toHaveTextContent('did not complete');
    expect(screen.getAllByTestId('turn')[1]).toHaveTextContent('dialog closed before completion');
    expect(await screen.findByRole('button', { name: /Step 1 · Refresh refused/ })).toBeTruthy();
    const toggle = await screen.findByTestId('toggle-run-record');
    if (toggle.getAttribute('aria-pressed') === 'false') fireEvent.click(toggle);
    fireEvent.click(await screen.findByRole('button', { name: 'Run file' }));
    expect(await screen.findByTestId('run-observability')).toHaveTextContent('PingFederate replied HTTP 400 invalid_grant');
    expect(screen.getByTestId('run-observability')).toHaveTextContent('1 refused');
  });

  it('an HTTP failure without a failed flag never becomes a successful summary on its second publication', async () => {
    const fetchMock = vi.fn().mockResolvedValue(failure({ message: 'PF refused the exchange', runId: 'run-unflagged-refusal', hops: [{ n: 1, kind: 'id-jag-issued', from: 'bff', to: 'idp', verdict: 'deny', title: 'PF refused', response: { status: 400, body: { error: 'invalid_grant' } } }], record: { runId: 'run-unflagged-refusal', rows: [] } }));
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'Act 4 · Expected refusals' } });
    fireEvent.click(screen.getByTestId('console-prompt-invalid_grant'));
    await screen.findByRole('alert');
    expect(screen.getByTestId('turn')).toHaveTextContent('PF refused the exchange');
    expect(screen.getByTestId('turn')).toHaveTextContent('FAILED');
    expect(screen.getByTestId('turn')).not.toHaveTextContent('completed. Only the recorded PF replies');
    fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    expect(screen.getByTestId('verdict-banner')).toHaveTextContent('FAILED');
  });

  it('a failed request retains redacted response evidence and does not convert it to success', async () => {
    const fetchMock = vi.fn().mockResolvedValue(failure({ message: 'PF refused the exchange', failed: true, runId: 'run-refused', hops: [{ n: 1, kind: 'id-jag-issued', from: 'bff', to: 'idp', verdict: 'deny', title: 'PF refused', response: { status: 400, body: { error: 'invalid_grant' } } }], record: { runId: 'run-refused', rows: [] } }));
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'Act 4 · Expected refusals' } });
    fireEvent.click(screen.getByTestId('console-prompt-invalid_grant'));
    await screen.findByRole('alert');
    expect(screen.getByTestId('composer-input')).toHaveValue('Resource AS: forged assertion');
    expect(await screen.findByTestId('console-refusal')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show details' }));
    expect(screen.getByTestId('verdict-banner')).toHaveTextContent('FAILED');
  });
});
