import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';

// findBy/waitFor default to 1000 ms; under CI load the coupon preview can take longer
// to settle, which made cart-coupon.test.tsx flaky (~1 in 8 runs). A 5 s budget keeps
// the assertions honest while removing the timing race. (v0.4.1 follow-up)
configure({ asyncUtilTimeout: 5000 });

/**
 * Node 26 exposes a global `localStorage` getter that resolves to `undefined`
 * unless the process was started with `--localstorage-file`. That global shadows
 * jsdom's Storage instance, so tests asserting "we never write to localStorage"
 * crash on `undefined.clear()`. Provide a real in-memory Storage when missing.
 */
function ensureLocalStorage(): void {
  const localStorageDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
  if (Number.parseInt(process.versions.node, 10) >= 26 && localStorageDescriptor?.get) {
    Object.defineProperty(window, 'localStorage', {
      value: undefined,
      configurable: true,
    });
  }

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
