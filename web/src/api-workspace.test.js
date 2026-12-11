import { beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  sessionStorage.clear();
  window.name = '';
});

const load = async () => {
  vi.resetModules();
  const { WORKSPACE } = await import('./api.js');
  return WORKSPACE;
};
const snapshot = () => ({ name: window.name, storage: Object.fromEntries(Object.entries(sessionStorage)) });
const restore = ({ name, storage }) => {
  window.name = name;
  sessionStorage.clear();
  for (const [key, value] of Object.entries(storage)) sessionStorage.setItem(key, value);
};
const duplicate = (tab) => {
  // Chromium gives window.open/Duplicate an empty name and a copy of storage.
  restore({ name: '', storage: tab.storage });
};
const loadChain = async () => {
  const context = await load();
  return { context, tab: snapshot() };
};

it('keeps legacy and established workspaces across same-tab reload/navigation', async () => {
  sessionStorage.setItem('idjag_workspace', 'tab-original'); // legacy tab before window.name existed
  const first = await loadChain();
  expect(first.context).toBe('tab-original');
  restore(first.tab);
  expect((await loadChain()).context).toBe('tab-original');
  restore({ name: 'idjag-workspace:tab-original', storage: {
    idjag_workspace: 'tab-original', idjag_workspace_active: '1'
  } }); // an established legacy tab returning from a document lifecycle transition
  expect((await loadChain()).context).toBe('tab-original');
});

it('gives a fresh tab, duplicate, and duplicate-of-duplicate independent workspaces', async () => {
  const first = await loadChain();
  restore({ name: '', storage: {} }); // newly created top-level tab
  const second = await loadChain();
  expect(second.context).not.toBe(first.context);
  duplicate(first.tab);
  expect((await loadChain()).context).not.toBe(first.context);
  duplicate(second.tab);
  expect((await loadChain()).context).not.toBe(second.context);
});

it('preserves each duplicate across reload/navigation, even with an opener', async () => {
  const first = await loadChain();
  duplicate(first.tab);
  const second = await loadChain();
  restore(second.tab);
  expect((await loadChain()).context).toBe(second.context);
  restore(second.tab); // a reload restores this context's name and its storage
  duplicate(second.tab);
  const third = await loadChain();
  expect(third.context).not.toBe(second.context);
  expect(third.context).not.toBe(first.context);
  restore(third.tab);
  expect((await loadChain()).context).toBe(third.context);
});

it('honours both name and storage when restored with mismatched hostile input', async () => {
  restore({ name: 'idjag-workspace:tab-original', storage: { idjag_workspace: 'tab-original' } });
  expect((await loadChain()).context).toBe('tab-original');
  restore({ name: 'idjag-workspace:tab-original', storage: { idjag_workspace: 'tab-different' } });
  expect((await loadChain()).context).toBe('tab-original');
  expect(sessionStorage.getItem('idjag_workspace')).toBe('tab-original');
  restore({ name: 'idjag-workspace:INVALID', storage: { idjag_workspace: 'tab-original' } });
  expect((await loadChain()).context).toBe('tab-original');
  expect(window.name).toBe('idjag-workspace:tab-original');
});

it('does not throw or retain stale ids when browser storage is blocked', async () => {
  const original = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
  Object.defineProperty(window, 'sessionStorage', { get() { throw new Error('blocked'); }, configurable: true });
  try {
    window.name = 'idjag-workspace:tab-kept';
    expect(await load()).toBe('tab-kept');
    window.name = '';
    expect(await load()).toMatch(/^tab-[a-z0-9]{8}$/);
  } finally {
    Object.defineProperty(window, 'sessionStorage', original);
  }
});
