import fs from 'node:fs';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, fireEvent, within } from '@testing-library/react';
import React from 'react';
import App from './App.jsx';
import FlowTab from './FlowTab.jsx';
import InspectorTab from './InspectorTab.jsx';
import { TokenView } from './components.jsx';
import { setJsonView } from './components/JsonPane.jsx';
import { isExpectedRefusal, relativeExpiry, WORKSPACE } from './api.js';

const FIXTURE_HEADER = btoa(JSON.stringify({ alg: 'RS512', typ: 'oauth-id-jag+jwt', kid: 'test-key' }))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const FIXTURE_CLAIMS = btoa(JSON.stringify({ iss: 'https://pf.example', aud: 'test-resource-client', sub: 'test-user', exp: Math.floor(Date.now() / 1000) + 600 }))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const FIXTURE_ID_JAG = `${FIXTURE_HEADER}.${FIXTURE_CLAIMS}.c2ln`;
const realInfo = () => vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ source: 'real', realAvailable: true, runtimeUrl: 'https://pf-runtime.example' }) }));
const shellViews = (name) => {
  const button = [...document.querySelectorAll('button, a')].find((el) => el.textContent.trim() === name || el.getAttribute('aria-label') === name);
  if (!button) throw new Error(`Missing shared view control: ${name}`);
  fireEvent.click(button);
};

beforeEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  // Ordinary protocol tests exercise the immediate reduced-motion preset path;
  // console-flow.test.jsx separately pins the animated path and its timers.
  vi.stubGlobal('matchMedia', (query) => ({
    matches: query.includes('prefers-reduced-motion'), media: query,
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }));
  setJsonView('form'); // the Form | JSON choice is shared module state: tests that read pane text say which view they mean
  // A picked prompt types itself unless reduced motion is asked for; these tests read an instant fill (the kit tests the typing).
  vi.stubGlobal('matchMedia', (query) => ({ matches: /reduced-motion/.test(query), media: query, addEventListener() {}, removeEventListener() {} }));
});

describe('App shell', () => {
  it('switches through the shared header exactly once, remounts protocol state, reopens the MOCK modal, then returns to REAL', async () => {
    let source = 'real';
    const fetchMock = vi.fn().mockImplementation(async (path, init) => {
      if (path === '/api/mode') { source = JSON.parse(init.body).source; return { ok: true, json: () => Promise.resolve({ source }) }; }
      return { ok: true, json: () => Promise.resolve({ demo: { version: '0.1.0' }, source, realAvailable: true, runtimeUrl: 'https://pf-runtime.example' }) };
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    fireEvent.click(await screen.findByTestId('mode-modal-ok'));
    fireEvent.click(screen.getByTestId('mode-mock'));
    expect(JSON.parse(fetchMock.mock.calls.find(([path]) => path === '/api/mode')[1].body)).toEqual({ source: 'mock' });
    expect(await screen.findByTestId('mode-modal')).toHaveAttribute('data-mode', 'mock');
    expect(screen.getByTestId('mode-modal').textContent).toMatch(/simulated/i);
    fireEvent.click(await screen.findByTestId('mode-modal-ok'));
    expect(screen.getByTestId('mode-mock')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Start pi.flow sign-in' }));
    expect(screen.getByLabelText('Client ID')).toHaveValue('mock-auth-client');
    expect(screen.getByTestId('f-csec')).toBeDisabled();
    expect(screen.getByTestId('f-csec')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByTestId('mode-real'));
    expect(await screen.findByTestId('mode-modal')).toHaveAttribute('data-mode', 'real');
    // Wait for the authoritative removeItem, not merely the first modal paint.
    // The pre-fix code leaves the previously dismissed REAL flag set here.
    await vi.waitFor(() => expect(sessionStorage.getItem('ilr-mode-seen-real')).toBeNull('the selected mode is cleared before dismissal'));
    fireEvent.click(screen.getByTestId('mode-modal-ok'));
    expect(screen.queryByTestId('mode-modal')).toBeNull('the selected REAL explanation stays dismissed until REAL is selected again');
    expect(sessionStorage.getItem('ilr-mode-seen-real')).toBe('1');
    expect(screen.getByTestId('mode-real')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('mode-mock'));
    expect(await screen.findByTestId('mode-modal')).toHaveAttribute('data-mode', 'mock');
    await vi.waitFor(() => expect(sessionStorage.getItem('ilr-mode-seen-mock')).toBeNull('the next selected MOCK explanation is cleared too'));
    fireEvent.click(screen.getByTestId('mode-modal-ok'));
    expect(sessionStorage.getItem('ilr-mode-seen-mock')).toBe('1');
    fireEvent.click(screen.getByTestId('mode-real'));
    // The visible modal now describes REAL. Closing it must not dismiss MOCK under a reused dialog instance.
    await vi.waitFor(() => expect(screen.getByTestId('mode-modal')).toHaveAttribute('data-mode', 'real'));
    await vi.waitFor(() => expect(sessionStorage.getItem('ilr-mode-seen-real')).toBeNull());
    fireEvent.click(screen.getByTestId('mode-modal-ok'));
    expect(sessionStorage.getItem('ilr-mode-seen-real')).toBe('1', 'the visible selected REAL explanation was dismissed');
    // Retaining the already-dismissed MOCK flag does not affect the selected REAL modal.
    expect(screen.queryByTestId('mode-modal')).toBeNull();
    fireEvent.click(screen.getByTestId('mode-mock'));
    expect(await screen.findByTestId('mode-modal')).toHaveAttribute('data-mode', 'mock');
    fireEvent.click(screen.getByTestId('mode-modal-ok'));
    fireEvent.click(screen.getByTestId('mode-real'));
    expect(await screen.findByTestId('mode-modal')).toHaveAttribute('data-mode', 'real');
    fireEvent.click(screen.getByTestId('mode-modal-ok'));
    expect(fetchMock.mock.calls.filter(([path]) => path === '/api/mode').map(([, init]) => JSON.parse(init.body))).toEqual([{ source: 'mock' }, { source: 'real' }, { source: 'mock' }, { source: 'real' }, { source: 'mock' }, { source: 'real' }]);
  });

  it('admits only one same-tick mode switch and disables desktop and phone controls until it settles', async () => {
    let release;
    const switching = new Promise((resolve) => { release = resolve; });
    const fetchMock = vi.fn().mockImplementation((path, init) => {
      if (path === '/api/mode') return switching.then(() => ({ ok: true, json: () => Promise.resolve({ source: 'mock' }) }));
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ source: 'real', realAvailable: true, runtimeUrl: 'https://pf-runtime.example' }) });
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    fireEvent.click(await screen.findByTestId('mode-modal-ok'));
    fireEvent.click(screen.getByTestId('menu-button'));
    act(() => { screen.getByTestId('mode-mock').click(); });
    act(() => { screen.getByTestId('mode-real').click(); });
    expect(fetchMock.mock.calls.filter(([path]) => path === '/api/mode')).toHaveLength(1);
    expect(screen.getByTestId('mode-mock')).toBeDisabled();
    expect(screen.getByTestId('mode-real')).toBeDisabled();
    expect(screen.getByTestId('sheet-mode-mock')).toBeDisabled();
    expect(screen.getByTestId('sheet-mode-real')).toBeDisabled();
    expect(fetchMock.mock.calls.filter(([path]) => path === '/api/mode')).toHaveLength(1);
    release();
    expect(await screen.findByTestId('mode-modal')).toHaveAttribute('data-mode', 'mock');
    expect(screen.getByTestId('mode-mock')).toBeEnabled();
  });

  it('keeps Flow and Inspector protocol controls unmounted while the initial mode metadata is pending', async () => {
    let release;
    const pending = new Promise((resolve) => { release = resolve; });
    const fetchMock = vi.fn().mockImplementation(async (path) => {
      if (path === '/api/info') return pending;
      return { ok: true, json: () => Promise.resolve({ source: 'mock', realAvailable: true }) };
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    expect(screen.getByText('Checking whether this workspace is Mock or Real. Protocol actions stay unavailable until metadata responds.')).toBeVisible();
    expect(screen.queryByTestId('console-view')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start pi.flow sign-in' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry mode metadata' })).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'JWKS / Inspector' }));
    expect(screen.queryByRole('heading', { name: 'JWKS / Inspector', level: 1 })).toBeNull();
    expect(screen.queryByText(/^MOCK:/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Fetch JWKS' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Decode & check' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save runtime URL' })).toBeNull();
    expect(screen.queryByLabelText('Token')).toBeNull();
    release({ ok: true, json: () => Promise.resolve({ source: 'mock', realAvailable: true, runtimeUrl: 'https://mock.pingfederate.example' }) });
    expect(await screen.findByRole('heading', { name: 'JWKS / Inspector', level: 1 })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Fetch JWKS' })).toBeEnabled();
    fireEvent.click(screen.getByTestId('mode-modal-ok'));
    fireEvent.click(screen.getByRole('link', { name: 'Flow' }));
    expect(screen.getByRole('button', { name: 'Start pi.flow sign-in' })).toBeEnabled();
  });

  it('keeps the initial metadata read recoverable when an early mode switch is rejected', async () => {
    let release;
    const firstInfo = new Promise((resolve) => { release = resolve; });
    const fetchMock = vi.fn().mockImplementation(async (path) => {
      if (path === '/api/info') return firstInfo;
      if (path === '/api/mode') return { ok: false, status: 409, json: () => Promise.resolve({ message: 'Switch refused' }) };
      return { ok: true, json: () => Promise.resolve({}) };
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    fireEvent.click(screen.getByTestId('mode-mock'));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/mode', expect.anything()));
    release({ ok: true, json: () => Promise.resolve({ source: 'real', realAvailable: true, runtimeUrl: 'https://pf-runtime.example' }) });
    expect(await screen.findByRole('alert')).toHaveTextContent('Switch refused');
    expect(screen.getByTestId('mode-real')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: 'Retry mode metadata' })).toBeNull();
    fireEvent.click(await screen.findByTestId('mode-modal-ok'));
    await vi.waitFor(() => expect(screen.queryByTestId('mode-modal')).toBeNull());
    expect(screen.getByRole('button', { name: 'Start pi.flow sign-in' })).toBeEnabled();
  });

  it('keeps the verification badge while scoping Flow view controls to the Flow tab', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path) => ({
      ok: true,
      json: () => Promise.resolve(path === '/api/shelf'
        ? { shelfUrl: 'http://shelf.example', demos: [{ id: 'idjag-runner', verification: { status: 'verified', label: 'Verified', note: '', updatedAt: '2026-11-15', source: 'shipped' } }] }
        : { source: 'real', realAvailable: true, runtimeUrl: 'https://pf-runtime.example' }),
    })));
    render(<App />);
    fireEvent.click(await screen.findByTestId('mode-modal-ok'));
    shellViews('Show details');
    expect(screen.queryByRole('button', { name: 'Console view' })).toBeVisible();
    fireEvent.click(screen.getByRole('link', { name: 'JWKS / Inspector' }));
    expect(screen.queryByRole('button', { name: 'Console view' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show details' })).toBeNull();
    expect(await screen.findByText('Verified')).toBeVisible();
    fireEvent.click(screen.getByRole('link', { name: 'Flow' }));
    expect(screen.getByRole('button', { name: 'Console view' })).toBeVisible();
  });

  it('does not let a delayed pre-switch info read restore the old mode', async () => {
    let release;
    const first = new Promise((resolve) => { release = resolve; });
    const fetchMock = vi.fn().mockImplementation(async (path) => {
      if (path === '/api/info' && fetchMock.mock.calls.filter(([name]) => name === '/api/info').length === 1) return release;
      if (path === '/api/mode') return { ok: true, json: () => Promise.resolve({ source: 'mock', realAvailable: true }) };
      return { ok: true, json: () => Promise.resolve({ source: 'mock', realAvailable: true, runtimeUrl: 'https://pf-runtime.example' }) };
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    // Unknown metadata is not Real: an explicit user choice supplies the authoritative mode.
    expect(screen.getByTestId('mode-real')).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByTestId('mode-mock'));
    await vi.waitFor(() => expect(screen.getByTestId('mode-mock')).toHaveAttribute('aria-pressed', 'true'));
    await vi.waitFor(() => expect(screen.getByTestId('mode-modal')).toHaveAttribute('data-mode', 'mock'));
    fireEvent.click(screen.getByTestId('mode-modal-ok'));
    release({ ok: true, json: () => Promise.resolve({ source: 'real', realAvailable: true, runtimeUrl: 'https://pf-runtime.example' }) });
    await vi.waitFor(() => expect(fetchMock.mock.calls.filter(([path]) => path === '/api/info')).toHaveLength(2));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByTestId('mode-mock')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('mode-real')).toHaveAttribute('aria-pressed', 'false');
  });

  it('does not label an unknown initial mode as Real or expose protocol actions; Retry loads Mock', async () => {
    let fail = true;
    const fetchMock = vi.fn().mockImplementation(async (path) => {
      if (path === '/api/info' && fail) throw new Error('metadata unavailable');
      return { ok: true, json: () => Promise.resolve({ source: 'mock', realAvailable: true, runtimeUrl: 'https://mock.pingfederate.example' }) };
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot determine whether this workspace is Mock or Real');
    expect(screen.getByTestId('mode-real')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('mode-mock')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('mode-real')).toBeDisabled();
    expect(screen.getByTestId('mode-mock')).toBeDisabled();
    fireEvent.click(screen.getByTestId('mode-mock'));
    expect(fetchMock).not.toHaveBeenCalledWith('/api/mode', expect.anything());
    expect(screen.getByRole('heading', { name: 'Mode metadata is unavailable' })).toBeVisible();
    expect(screen.queryByTestId('console-view')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start pi.flow sign-in' })).toBeNull();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry mode metadata' }));
    fireEvent.click(await screen.findByTestId('mode-modal-ok'));
    expect(screen.getByTestId('mode-mock')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('console-view')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start pi.flow sign-in' })).toBeEnabled();
  });

  it('gates the Inspector behind the same unknown-mode error and Retry', async () => {
    let fail = true;
    const fetchMock = vi.fn().mockImplementation(async (path) => {
      if (path === '/api/info' && fail) throw new Error('metadata unavailable');
      return { ok: true, json: () => Promise.resolve({ source: 'mock', realAvailable: true, runtimeUrl: 'https://mock.pingfederate.example' }) };
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot determine whether this workspace is Mock or Real');
    fireEvent.click(screen.getByRole('link', { name: 'JWKS / Inspector' }));
    expect(screen.getByRole('heading', { name: 'Mode metadata is unavailable' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'JWKS / Inspector', level: 1 })).toBeNull();
    expect(screen.queryByText(/^MOCK:/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Fetch JWKS' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Decode & check' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save runtime URL' })).toBeNull();
    expect(screen.queryByLabelText('Token')).toBeNull();
    expect(fetchMock.mock.calls.filter(([path]) => path === '/api/jwks' || path === '/api/decode')).toEqual([]);
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry mode metadata' }));
    fireEvent.click(await screen.findByTestId('mode-modal-ok'));
    expect(screen.getByRole('heading', { name: 'JWKS / Inspector', level: 1 })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Fetch JWKS' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Decode & check' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Token'), { target: { value: FIXTURE_ID_JAG } });
    expect(screen.getByRole('button', { name: 'Decode & check' })).toBeEnabled();
  });

  it('uses the authoritative switch response to remount when the follow-up info read fails', async () => {
    let infoReads = 0;
    const fetchMock = vi.fn().mockImplementation(async (path, init) => {
      if (path === '/api/mode') return { ok: true, json: () => Promise.resolve({ source: 'mock' }) };
      if (path === '/api/info' && ++infoReads > 1) throw new Error('metadata unavailable');
      return { ok: true, json: () => Promise.resolve({ source: 'real', realAvailable: true, runtimeUrl: 'https://pf-runtime.example' }) };
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    fireEvent.click(await screen.findByTestId('mode-modal-ok'));
    fireEvent.click(screen.getByTestId('mode-mock'));
    expect(await screen.findByTestId('mode-modal')).toHaveAttribute('data-mode', 'mock');
    fireEvent.click(await screen.findByTestId('mode-modal-ok'));
    expect(screen.getByTestId('mode-mock')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Start pi.flow sign-in' }));
    expect(screen.getByLabelText('Client ID')).toHaveValue('mock-auth-client');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fetchMock.mock.calls.filter(([path]) => path === '/api/info')).toHaveLength(2);
  });

  it('decodes an offline Mock token against its synthetic JWKS', async () => {
    const payload = Buffer.from(JSON.stringify({ sub: 'mock-user', mock: true })).toString('base64url');
    const token = `${FIXTURE_HEADER}.${payload}.mock-not-a-signature`;
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ header: { kid: 'mock-synthetic-key' }, claims: { sub: 'mock-user', mock: true }, kidMatch: true, jwksKeys: [], trace: [] }) });
    vi.stubGlobal('fetch', fetchMock);
    render(<InspectorTab mode="mock" runtimeUrl="https://mock.pingfederate.example" />);
    fireEvent.change(screen.getByLabelText('Token'), { target: { value: token } });
    const decode = screen.getByRole('button', { name: 'Decode & check' });
    expect(decode).toBeEnabled();
    fireEvent.click(decode);
    expect(await screen.findByTestId('decode-result')).toHaveTextContent('mock-user');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ token });
  });

  it('does not change the visible mode or call a protocol action if the server refuses a switch', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (path) => path === '/api/info'
      ? { ok: true, json: () => Promise.resolve({ source: 'real', realAvailable: true, runtimeUrl: 'https://pf.example' }) }
      : { ok: false, status: 400, json: () => Promise.resolve({ message: 'Invalid mode' }) }));
    render(<App />);
    fireEvent.click(await screen.findByTestId('mode-modal-ok'));
    fireEvent.click(screen.getByTestId('mode-mock'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid mode');
    expect(screen.getByTestId('mode-real')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: 'Fetch JWKS' })).toBeNull();
  });

  it('renders the existing destinations and opens on a REAL modal that says it drives a real PingFederate, with no banner on any tab', async () => {
    realInfo();
    render(<App />);
    for (const label of ['Flow', 'Trace', 'JWKS / Inspector', 'Setup guide', 'About']) {
      expect(screen.getByRole('link', { name: label })).toBeTruthy();
    }
    const modal = await screen.findByTestId('mode-modal');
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
    realInfo();
    render(<App />);
    fireEvent.click(await screen.findByTestId('mode-modal-ok'));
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

  it('Got it closes the modal for the session; a remount in the same session does not bring it back', async () => {
    realInfo();
    const { unmount } = render(<App />);
    fireEvent.click(await screen.findByTestId('mode-modal-ok'));
    expect(screen.queryByTestId('mode-modal')).toBeNull();
    unmount();
    render(<App />);
    expect(screen.queryByTestId('mode-modal')).toBeNull();
  });

  it('keeps the setup guide and its Postman downloads reachable', () => {
    realInfo();
    render(<App />);
    fireEvent.click(screen.getByRole('link', { name: 'Setup guide' }));
    expect(screen.getByRole('heading', { name: 'Set up PingFederate + Postman' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'PingFederate-IDJAG-Setup.postman_collection.json' })).toHaveAttribute('href', '/PingFederate-IDJAG-Setup.postman_collection.json');
    expect(screen.getByTitle('ID-JAG on PingFederate: SE guide')).toHaveAttribute('src', '/idjag-se-guide.html');
  });

  it('shows the current version in the shared Help menu from /api/info', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ demo: { version: '0.1.0' }, source: 'real', realAvailable: true, runtimeUrl: 'https://pf-runtime.example', workspace: 'w1', mode: 'live' }),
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
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ source: 'real', realAvailable: true, runtimeUrl: 'https://x.example', trace: [], keys: [] }) });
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

describe('offline Mock protocol UI', () => {
  it('drives Acts 1–3 and an expected refusal without sending client ids or secrets to later Mock routes', async () => {
    const fetchMock = vi.fn().mockImplementation(async (path) => ({ ok: true, json: () => Promise.resolve(
      path === '/api/flow/act1' ? (fetchMock.mock.calls.filter(([p]) => p === path).length === 1
        ? { flowStarted: true, flowId: 'mock-flow-1', status: 'USERNAME_PASSWORD_REQUIRED', trace: [] }
        : { tokens: { idToken: {}, accessToken: {}, refreshToken: {} }, trace: [] })
        : path === '/api/flow/act2' ? { idJag: {}, idJagHeader: { typ: 'oauth-id-jag+jwt' }, trace: [] }
          : path === '/api/flow/act3/redeem' ? { tokens: { accessToken: {} }, trace: [] }
            : path === '/api/flow/act3/introspect' ? { introspection: { active: true, mock: true }, trace: [] }
              : { expected: true, refused: true, pfStatus: 400, pfError: 'invalid_grant', trace: [] }) }));
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab mode="mock" />);
    fireEvent.click(screen.getByRole('button', { name: 'Start pi.flow sign-in' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to credentials' }));
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'mock-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit credentials' }));
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Run Act 2' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Run Act 2' }));
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Redeem ID-JAG' })).toBeEnabled());
    for (const name of ['Redeem ID-JAG', 'Introspect access token']) {
      fireEvent.click(screen.getByRole('button', { name }));
      await vi.waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled());
    }
    fireEvent.click(screen.getByRole('button', { name: /forged assertion/i }));
    await screen.findByTestId('act4-result');
    const bodies = fetchMock.mock.calls.filter(([path]) => path.startsWith('/api/flow/act'))
      .map(([, init]) => [init.headers['Content-Type'], JSON.parse(init.body)]);
    expect(bodies.slice(0, 2)[0][1]).toEqual({ clientId: 'mock-auth-client', clientSecret: '', scope: 'openid chat.read chat.history' });
    for (const [contentType, body] of bodies.slice(2)) {
      expect(contentType).toBe('application/json');
      expect(body).not.toHaveProperty('clientId');
      expect(body).not.toHaveProperty('clientSecret');
    }
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      '/api/flow/act1', '/api/flow/act1', '/api/flow/act2', '/api/flow/act3/redeem', '/api/flow/act3/introspect', '/api/flow/act4/invalid_grant',
    ]);
  });
});

describe('Run file', () => {
  it('keeps the Agent mounted and the unchanged observability panel in its own tab, with five Evidence views in Details', async () => {
    localStorage.setItem('cal.ev.record:idjag-runner', 'on');
    vi.spyOn(Storage.prototype, 'setItem');
    realInfo();
    const { container } = render(<FlowTab />);
    await vi.waitFor(() => expect(container.querySelector('.agentcol')).not.toBeNull());
    expect(screen.queryByTestId('run-observability')).toBeNull();
    shellViews('Show details');
    expect(screen.getByTestId('evidence-tabs').querySelectorAll('button')).toHaveLength(5);
    shellViews('Run file');
    expect(container.querySelector('.agentcol')).not.toBeNull();
    expect(screen.getByTestId('composer-input')).toBeVisible();
    expect(screen.getByTestId('run-observability')).toBeVisible();
    expect(screen.getByText("What each layer logged for this run")).toBeVisible();
    expect(container.querySelector('.console-agent--standard [data-testid="run-observability"]')).toBeNull();
    expect(screen.queryByTestId('evidence-tabs')).toBeNull();
    shellViews('Console view');
    expect(container.querySelector('.agentcol')).not.toBeNull();
    expect(screen.queryByTestId('run-observability')).toBeNull();
    shellViews('Show details');
    expect(screen.getByTestId('evidence-tabs').querySelectorAll('button')).toHaveLength(5);
    shellViews('Run file');
    localStorage.setItem('cal.ev.record:idjag-runner', 'off');
    fireEvent(window, new StorageEvent('storage', { key: 'cal.ev.record:idjag-runner', newValue: 'off' }));
    expect(await screen.findByTestId('evidence-tabs')).toBeVisible();
    expect(screen.queryByTestId('run-observability')).toBeNull();
    expect(screen.getByTestId('composer-input')).toBeVisible();
    // There is no Run record toggle without evidence. The disabled destination falls
    // back cleanly, and the mounted Agent remains available; a completed run's toggle
    // and single-write lifecycle are covered in console-flow.test.jsx.
    expect(screen.queryByTestId('toggle-run-record')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Run file' })).toBeNull();
    expect(localStorage.getItem('cal.ev.record:idjag-runner')).toBe('off');
    vi.restoreAllMocks();
  });

  it('uses only the standard TopMenu header styling', () => {
    const css = fs.readFileSync('src/app.css', 'utf8');
    expect(css).not.toMatch(/^\.shell-(?:bar|brand|nav|right)/m);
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

  it('retains the resource client secret for the forged-assertion probe when the credentials leave the page', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ expected: true, refused: true, pfStatus: 400, pfError: 'invalid_grant', trace: [] }) });
    vi.stubGlobal('fetch', fetchMock);
    render(<FlowTab />);
    fireEvent.click(screen.getByRole('button', { name: /forged assertion/i }));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).clientSecret).toBe('rasSecret1234');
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
    realInfo();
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
