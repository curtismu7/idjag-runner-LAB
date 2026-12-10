import { describe, it, expect, beforeEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, fireEvent, within } from '@testing-library/react';
import React from 'react';
import App from './App.jsx';
import FlowTab from './FlowTab.jsx';
import { TokenView } from './components.jsx';
import { setJsonView } from './components/JsonPane.jsx';
import { isExpectedRefusal, relativeExpiry, WORKSPACE } from './api.js';

const FIXTURE_HEADER = btoa(JSON.stringify({ alg: 'RS512', typ: 'oauth-id-jag+jwt', kid: 'test-key' }))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const FIXTURE_CLAIMS = btoa(JSON.stringify({ iss: 'https://pf.example', aud: 'test-resource-client', sub: 'test-user', exp: Math.floor(Date.now() / 1000) + 600 }))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const FIXTURE_ID_JAG = `${FIXTURE_HEADER}.${FIXTURE_CLAIMS}.c2ln`;

beforeEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  setJsonView('form'); // the Form | JSON choice is shared module state: tests that read pane text say which view they mean
  // A picked prompt types itself unless reduced motion is asked for; these tests read an instant fill (the kit tests the typing).
  vi.stubGlobal('matchMedia', (query) => ({ matches: /reduced-motion/.test(query), media: query, addEventListener() {}, removeEventListener() {} }));
});

describe('App shell', () => {
  it('renders the existing destinations and opens on a REAL modal that says it drives a real PingFederate, with no banner on any tab', () => {
    render(<App />);
    for (const label of ['Flow', 'Trace', 'JWKS / Inspector', 'Setup guide', 'About']) {
      expect(screen.getByRole('link', { name: label })).toBeTruthy();
    }
    const modal = screen.getByTestId('mode-modal');
    expect(modal.dataset.mode).toBe('real');
    expect(modal.textContent).toMatch(/REAL/);
    expect(modal.textContent).toMatch(/real PingFederate/);
    expect(modal.textContent).toMatch(/Every call and token is real/);
    expect(modal.textContent).toMatch(/preset demo PingFederate/);
    expect(modal.textContent).toMatch(/diagrams \(Diagram and Flow tabs\) are illustrations only/);
    for (const label of ['Flow', 'Trace', 'JWKS / Inspector', 'Setup guide', 'Diagram', 'About']) {
      fireEvent.click(screen.getByRole('link', { name: label }));
      expect(document.querySelector('.banner')).toBeNull();
      expect(screen.getByTestId('mode-modal')).toBeTruthy();
    }
  });

  it('keeps the protocol agent and its sign-in dialog mounted across every destination', async () => {
    render(<App />);
    fireEvent.click(screen.getByTestId('mode-modal-ok'));
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'Act 1 · Sign in' } });
    fireEvent.click(screen.getByTestId('console-prompt-act1'));
    await vi.waitFor(() => expect(screen.getByTestId('signin-dialog')).toHaveAttribute('open'));
    const opener = screen.getByTestId('open-signin');
    for (const label of ['Trace', 'JWKS / Inspector', 'Diagram', 'Setup guide', 'About', 'Talk track', 'Flow']) {
      fireEvent.click(screen.getByRole('link', { name: label }));
      expect(screen.getByTestId('console-view')).toBeInTheDocument();
      expect(screen.getByTestId('signin-dialog')).toHaveProperty('open', true);
      expect(screen.getByTestId('open-signin')).toBe(opener);
    }
  });

  it('Got it closes the modal for the session; a remount in the same session does not bring it back', () => {
    const { unmount } = render(<App />);
    fireEvent.click(screen.getByTestId('mode-modal-ok'));
    expect(screen.queryByTestId('mode-modal')).toBeNull();
    unmount();
    render(<App />);
    expect(screen.queryByTestId('mode-modal')).toBeNull();
  });

  it('keeps the setup guide and its Postman downloads reachable', () => {
    render(<App />);
    fireEvent.click(screen.getByRole('link', { name: 'Setup guide' }));
    expect(screen.getByRole('heading', { name: 'Set up PingFederate + Postman' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'PingFederate-IDJAG-Setup.postman_collection.json' })).toHaveAttribute('href', '/PingFederate-IDJAG-Setup.postman_collection.json');
    expect(screen.getByTitle('ID-JAG on PingFederate: SE guide')).toHaveAttribute('src', '/idjag-se-guide.html');
  });

  it('shows the current version in the shared Help menu from /api/info', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ demo: { version: '0.1.0' }, runtimeUrl: 'https://pf-runtime.example', workspace: 'w1', mode: 'live' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/info', expect.anything()));
    await vi.waitFor(() => expect(screen.getByTestId('help-menu')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('help-menu'));
    expect(await screen.findByRole('menuitem', { name: "What's new in v0.1.0" })).toBeTruthy();
    expect(fetchMock.mock.calls.every(([, init]) => init.headers['X-Lab-Workspace'] === WORKSPACE)).toBe(true);
    vi.unstubAllGlobals();
  });

  it('sends the workspace header on every api call, in all tabs', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ runtimeUrl: 'https://x.example', trace: [], keys: [] }) });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/info', expect.anything()));
    fireEvent.click(screen.getByRole('link', { name: 'JWKS / Inspector' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Fetch JWKS' }));
    await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    for (const [path, init] of fetchMock.mock.calls) {
      expect(path.startsWith('/api/')).toBe(true);
      expect(init.headers['X-Lab-Workspace']).toBe(WORKSPACE);
    }
    vi.unstubAllGlobals();
  });
});

describe('modal pi.flow login', () => {
  it('keeps credentials off the page and uses the same flow id for the two requests', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ flowStarted: true, flowId: 'test-flow-1', status: 'USERNAME_PASSWORD_REQUIRED', trace: [] }) })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ tokens: { idToken: null, accessToken: null, refreshToken: null }, trace: [] }) });
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    expect(screen.queryByLabelText('Username')).toBeNull();
    expect(screen.queryByLabelText('Password')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Start pi.flow sign-in' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sign in to PingFederate' });
    expect(dialog.parentElement).toBe(document.body);
    fireEvent.submit(dialog.querySelector('form'));
    await screen.findByLabelText('Username');
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'test-user' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test-password' } });
    fireEvent.submit(dialog.querySelector('form'));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));
    expect(bodies[0]).toMatchObject({ clientId: 'idjag-ac-client', scope: 'openid chat.read chat.history' });
    expect(bodies[0]).not.toHaveProperty('password');
    expect(bodies[1]).toMatchObject({ flowId: 'test-flow-1', username: 'test-user', password: 'test-password' });
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('shows the recorded PF authorization refusal detail in the modal', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 502,
      json: () => Promise.resolve({
        message: 'PingFederate did not open a pi.flow (HTTP 400)',
        trace: [{ response: { status: 400, body: { details: [{ code: 'unauthorized_client', message: 'Authentication API must be enabled for this client' }] } } }],
      }),
    }));
    render(<FlowTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Start pi.flow sign-in' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to credentials' }));
    expect(await screen.findByTestId('signin-error')).toHaveTextContent('PingFederate did not open a pi.flow (HTTP 400)');
    expect(screen.getByText('Authentication API must be enabled for this client')).toBeTruthy();
  });

  it('keeps Tab and Shift+Tab in the dialog and focuses the username after starting', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ flowStarted: true, flowId: 'test-flow-focus', status: 'USERNAME_PASSWORD_REQUIRED', trace: [] }) }));
    render(<FlowTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Start pi.flow sign-in' }));
    const dialog = await screen.findByRole('dialog', { name: 'Sign in to PingFederate' });
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    cancel.focus();
    fireEvent.keyDown(cancel, { key: 'Tab' });
    await vi.waitFor(() => expect(screen.getByLabelText('Client ID')).toHaveFocus());
    fireEvent.keyDown(screen.getByLabelText('Client ID'), { key: 'Tab', shiftKey: true });
    await vi.waitFor(() => expect(cancel).toHaveFocus());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue to credentials' }));
    await vi.waitFor(() => expect(screen.getByLabelText('Username')).toHaveFocus());
    fireEvent.keyDown(screen.getByLabelText('Username'), { key: 'Tab', shiftKey: true });
    await vi.waitFor(() => expect(cancel).toHaveFocus());
  });

  it('cancels after a credential refusal, clears the password, and restores focus for a fresh start', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ flowStarted: true, flowId: 'test-flow-cancel', status: 'USERNAME_PASSWORD_REQUIRED', trace: [] }) })
      .mockResolvedValueOnce({ ok: false, status: 401, json: () => Promise.resolve({ message: 'Invalid username or password' }) })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ flowStarted: true, flowId: 'test-flow-fresh', status: 'USERNAME_PASSWORD_REQUIRED', trace: [] }) });
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    const opener = screen.getByRole('button', { name: 'Start pi.flow sign-in' });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to credentials' }));
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'wrong-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit credentials' }));
    expect(await screen.findByTestId('signin-error')).toHaveTextContent('Invalid username or password');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await vi.waitFor(() => expect(opener).toHaveFocus());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fireEvent.click(opener);
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to credentials' }));
    expect(await screen.findByLabelText('Password')).toHaveValue('');
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).not.toHaveProperty('flowId');
  });
});

describe('decoded token panel', () => {
  it('highlights typ oauth-id-jag+jwt on a fixture ID-JAG', () => {
    render(<TokenView label="ID-JAG" view={{ masked: 'eyJhbXc...c2ln', length: 100, kind: 'JWT', header: { alg: 'RS512', typ: 'oauth-id-jag+jwt' }, claims: { iss: 'https://pf.example', exp: Math.floor(Date.now() / 1000) + 600 } }} />);
    const typ = screen.getByText('typ: oauth-id-jag+jwt');
    expect(typ.className).toMatch(/typ-jag/);
    expect(screen.getByText('https://pf.example')).toBeTruthy();
  });

  it('shows the claims through the shared JsonPane: Form | JSON toggle, JSON view colored, lab keys marked', () => {
    const { container } = render(<TokenView label="ID-JAG" view={{ masked: 'eyJhbXc...c2ln', length: 100, kind: 'JWT', header: { typ: 'oauth-id-jag+jwt' }, claims: { iss: 'https://pf.example', resource: 'https://api.example.example/bank' } }} />);
    expect(screen.getByRole('button', { name: 'Form' })).toHaveAttribute('aria-pressed', 'true');
    // iss is a shared default; resource is this lab's own hot key
    expect([...container.querySelectorAll('.jform__row[data-hot="true"] > .jform__k')].map((k) => k.textContent)).toEqual(['iss', 'resource']);
    fireEvent.click(screen.getByRole('button', { name: 'JSON' }));
    const raw = container.querySelector('pre.json--raw');
    expect(raw.getAttribute('aria-label')).toBe('ID-JAG claims');
    expect(raw.textContent).toMatch(/"resource": "https:\/\/api\.example\.example\/bank"/);
    expect(raw.querySelector('.jtok--hot')).not.toBeNull();
  });

  it('shows an access token typ without the ID-JAG highlight', () => {
    render(<TokenView label="Access token" view={{ masked: 'xyz...abc', length: 40, kind: 'JWT', header: { alg: 'RS512', typ: 'JWT' }, claims: { sub: 'test-user' } }} />);
    expect(screen.getByText('typ: JWT').className).not.toMatch(/typ-jag/);
  });

  it('shows expiry as relative time', () => {
    expect(relativeExpiry({ exp: Math.floor(Date.now() / 1000) + 300 })).toMatch(/expires in \d+ minutes?/);
    expect(relativeExpiry({ exp: Math.floor(Date.now() / 1000) - 300 })).toMatch(/expired \d+ minutes? ago/);
    expect(relativeExpiry({})).toBeNull();
  });
});

describe('Act 4 expected-refusal styling', () => {
  const cases = [
    ['wrong-client-redeem', 'unauthorized_client'],
    ['bad-resource', 'invalid_target'],
    ['forged-assertion', 'invalid_grant'],
    ['access_denied', 'invalid_scope'],
  ];

  it('isExpectedRefusal accepts the server shape and rejects failures', () => {
    expect(isExpectedRefusal({ expected: true, pfError: 'invalid_grant' })).toBe(true);
    expect(isExpectedRefusal({ expected: true, pfError: null })).toBe(false);
    expect(isExpectedRefusal({ expected: false, pfError: 'invalid_grant' })).toBe(false);
    expect(isExpectedRefusal(null)).toBe(false);
  });

  it('an Act 4 run renders the green refusal line with the PF error', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ case: 'forged-assertion', expected: true, refused: true, pfStatus: 400, pfError: 'invalid_grant', pfErrorDescription: 'Assertion is not valid', trace: [{ id: 's1', title: 'call', request: { method: 'POST', url: 'https://x.example', headers: {} }, response: { status: 400, body: { error: 'invalid_grant' } } }] }),
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    fireEvent.click(screen.getByRole('button', { name: /forged assertion/i }));
    const result = await screen.findByTestId('act4-result');
    expect(result.className).toBe('result-ok');
    expect(result.textContent).toMatch(/PF refused as designed: invalid_grant/);
    expect(screen.queryByRole('alert')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('a refused redeem renders the green refusal line', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ flowStarted: true, flowId: 'test-flow-refusal', status: 'USERNAME_PASSWORD_REQUIRED', trace: [] }) })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ tokens: { idToken: { raw: 'test-id' }, accessToken: null, refreshToken: null }, trace: [] }) })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ idJag: null, trace: [] }) })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ redeemRefusal: true, pfStatus: 400, pfError: 'invalid_grant', pfErrorDescription: 'The ID-JAG expired', trace: [] }) });
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    const redeem = screen.getByRole('button', { name: 'Redeem ID-JAG' });
    expect(redeem).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Start pi.flow sign-in' }));
    fireEvent.submit(screen.getByRole('dialog').querySelector('form'));
    fireEvent.change(await screen.findByLabelText('Username'), { target: { value: 'test-user' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test-password' } });
    fireEvent.submit(screen.getByRole('dialog').querySelector('form'));
    const act2Button = screen.getByRole('button', { name: 'Run Act 2' });
    await vi.waitFor(() => expect(act2Button).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Run Act 2' }));
    await vi.waitFor(() => expect(redeem).toBeEnabled());
    fireEvent.click(redeem);
    const result = await screen.findByTestId('redeem-refusal');
    expect(result).toHaveClass('result-ok');
    expect(result).toHaveTextContent('The ID-JAG expired');
    expect(fetchMock.mock.calls[3][0]).toBe('/api/flow/act3/redeem');
  });

  it('retains the client secret for the later acts when the credentials leave the page', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ expected: true, refused: true, pfStatus: 400, pfError: 'invalid_grant', trace: [] }) });
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    fireEvent.click(screen.getByRole('button', { name: /forged assertion/i }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).clientSecret).toBe('idjagAcSecret1234');
    expect(await screen.findByTestId('act4-result')).toBeTruthy();
  });

  it('a genuine failure stays in the login dialog for correction', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 502,
      json: () => Promise.resolve({ error: 'act1_failed', message: 'The pi.flow sign-in was refused (HTTP 400)' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Start pi.flow sign-in' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to credentials' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/pi.flow sign-in was refused/);
    expect(alert).toHaveAttribute('data-testid', 'signin-error');
    expect(screen.getByRole('dialog')).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it('a credential refusal stays in the dialog and allows retry', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ flowStarted: true, flowId: 'test-flow-2', status: 'USERNAME_PASSWORD_REQUIRED', trace: [] }) })
      .mockResolvedValue({ ok: false, status: 401, json: () => Promise.resolve({ message: 'The username or password was refused.' }) });
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Start pi.flow sign-in' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to credentials' }));
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'wrong-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit credentials' }));
    expect(await screen.findByTestId('signin-error')).toHaveTextContent('The username or password was refused.');
    expect(screen.getByLabelText('Password')).toHaveValue('wrong-password');
    expect(screen.getByRole('button', { name: 'Submit credentials' })).toBeEnabled();
    vi.unstubAllGlobals();
  });
});

describe('secret hygiene', () => {
  it('the demo secret renders masked in the label and nothing persists to localStorage', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ flowStarted: true, flowId: 'test-flow-3', status: 'USERNAME_PASSWORD_REQUIRED' }) })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ tokens: {}, trace: [] }) })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ flowStarted: true, flowId: 'test-flow-4', status: 'USERNAME_PASSWORD_REQUIRED' }) });
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    fireEvent.click(screen.getByRole('button', { name: 'Start pi.flow sign-in' }));
    const secret = await screen.findByTestId('f-csec');
    fireEvent.click(screen.getByRole('button', { name: 'Continue to credentials' }));
    const pass = await screen.findByTestId('f-pass');
    expect(pass.type).toBe('password');
    expect(pass.value).toBe('');
    expect(secret.value).toBe('idjagAcSecret1234');
    fireEvent.change(pass, { target: { value: 'hunter2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit credentials' }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Sign in again (pi.flow)' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again (pi.flow)' }));
    expect(await screen.findByLabelText('Client ID')).toBeTruthy();
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(document.getElementById('f-pass')).toBeNull();
    expect(document.querySelector('dialog').textContent).not.toContain('hunter2');
    fireEvent.click(screen.getByRole('button', { name: 'Continue to credentials' }));
    expect(await screen.findByLabelText('Password')).toHaveValue('');
    vi.unstubAllGlobals();
    expect(JSON.stringify(localStorage)).not.toMatch(/hunter2|idjagAcSecret/);
    expect(JSON.stringify(sessionStorage)).not.toMatch(/hunter2|idjagAcSecret/);
  });

  it('the persisted theme preference never holds secrets', () => {
    render(<App />);
    fireEvent.click(screen.getByTestId('view-menu'));
    fireEvent.click(screen.getByTestId('view-theme-dark'));
    expect(localStorage.getItem('idjag_theme')).toBe('dark');
    fireEvent.click(screen.getByTestId('view-theme-auto'));
    expect(localStorage.getItem('idjag_theme')).toBeNull();
  });
});

describe('inline Flow diagram', () => {
  // ReactFlow fits the view once, when it first measures its container. Inside a closed <details> that
  // container is 0x0, so the diagram must not be mounted until the section is opened.
  it('mounts the diagram only after the collapsed section is opened, and unmounts it on close', () => {
    const { container } = render(<FlowTab />);
    const details = container.querySelector('details.flow-diagram-details');
    expect(details.open).toBe(false);
    expect(screen.queryByTestId('diagram-canvas')).toBeNull();
    details.open = true;
    fireEvent(details, new Event('toggle'));
    expect(screen.getByTestId('diagram-canvas')).toBeTruthy();
    expect(container.querySelector('.react-flow')).toBeTruthy();
    details.open = false;
    fireEvent(details, new Event('toggle'));
    expect(screen.queryByTestId('diagram-canvas')).toBeNull();
  });
});
