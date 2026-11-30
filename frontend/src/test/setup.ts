import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

/**
 * Node 26 exposes a global `localStorage` getter that resolves to `undefined`
 * unless the process was started with `--localstorage-file`. That global shadows
 * jsdom's Storage instance, so tests asserting "we never write to localStorage"
 * crash on `undefined.clear()`. Provide a real in-memory Storage when missing.
 */
function ensureLocalStorage(): void {
  try {
    if (window.localStorage && typeof window.localStorage.clear === 'function') {
      return;
    }
  } catch {
    // Getter threw because the backing file is missing.
  }

  const store = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
  };

  Object.defineProperty(window, 'localStorage', {
    value: storage,
    configurable: true,
  });
}

ensureLocalStorage();

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.localStorage.clear();
});
