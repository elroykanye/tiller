import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

// jsdom lacks what Mantine reads for the colour scheme and for sizing (matchMedia, ResizeObserver, scrollIntoView).
if (!window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }),
  });
}
if (!('ResizeObserver' in window)) {
  (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
// jsdom lays every element out at 0,0, so a pane divider's hit area would cover the whole page and take every press
// (react-resizable-panels hit-tests the pointer against divider rectangles). Give dividers a rectangle off the page.
const rect = Element.prototype.getBoundingClientRect;
Element.prototype.getBoundingClientRect = function (this: Element) {
  if (this.hasAttribute('data-separator')) return { x: -1000, y: -1000, left: -1000, top: -1000, right: -999, bottom: -999, width: 1, height: 1, toJSON() { return this; } } as DOMRect;
  return rect.call(this);
};

afterEach(() => {
  cleanup();
  try { localStorage.clear(); } catch { /* storage may be unavailable */ }
});

// jsdom has no FontFaceSet; WebKit does. Mantine's autosizing Textarea listens on document.fonts for loaded fonts.
if (typeof document !== 'undefined' && !('fonts' in document)) {
  Object.defineProperty(document, 'fonts', { configurable: true, value: { addEventListener() {}, removeEventListener() {}, ready: Promise.resolve() } });
}
