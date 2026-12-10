import '@testing-library/jest-dom/vitest';
import { afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import { flushSync } from 'react-dom';

// Rendering libraries pile up between tests otherwise; the floating-dialog tests need a clean body.
afterEach(cleanup);
// The Real-or-mock modal remembers its dismissal in sessionStorage for the browser session; every test starts a fresh one.
afterEach(() => { try { sessionStorage.clear(); } catch { /* storage blocked */ } });
afterEach(() => { vi.unstubAllGlobals(); });

// A preset uses the browser's native requestSubmit(), so its React update must be
// flushed just as the previous onAsk-driven implementation's testing act flushed it.
// Production retains the native form dispatch and ordinary Send path.
HTMLFormElement.prototype.requestSubmit = function requestSubmit() {
  flushSync(() => { this.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
};

// jsdom lacks ResizeObserver, which ReactFlow requires.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
window.ResizeObserver = window.ResizeObserver || ResizeObserverStub;
globalThis.DOMMatrixReadOnly = globalThis.DOMMatrixReadOnly || class { constructor() { this.m22 = 1; } };
Object.defineProperties(HTMLElement.prototype, {
  offsetWidth: { configurable: true, get() { return 200; } },
  offsetHeight: { configurable: true, get() { return 80; } },
});
// jsdom has no native scrolling geometry; kit tests independently spy on these methods.
if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = function scrollIntoView() {};
if (typeof Element !== 'undefined' && !Element.prototype.scrollTo) Element.prototype.scrollTo = function scrollTo() {};
window.scrollTo = () => {};
window.matchMedia = window.matchMedia || ((query) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));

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
