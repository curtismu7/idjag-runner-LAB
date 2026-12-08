import '@testing-library/jest-dom/vitest';
import { afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

// Rendering libraries pile up between tests otherwise; the floating-dialog tests need a clean body.
afterEach(cleanup);
// The Real-or-mock modal remembers its dismissal in sessionStorage for the browser session; every test starts a fresh one.
afterEach(() => { try { sessionStorage.clear(); } catch { /* storage blocked */ } });
afterEach(() => { vi.unstubAllGlobals(); });

// jsdom lacks ResizeObserver, which ReactFlow requires.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
window.ResizeObserver = window.ResizeObserver || ResizeObserverStub;

// jsdom does not implement the native dialog show/close methods.
if (typeof HTMLDialogElement !== 'undefined') {
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '');
    this.querySelector('input')?.focus();
  };
  HTMLDialogElement.prototype.close = function close() {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
}

// Some Node versions expose a half-working global localStorage that shadows jsdom's.
if (typeof globalThis.localStorage?.clear !== 'function') {
  const store = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), clear: () => store.clear() },
  });
}
