/**
 * The keys a `Storage` actually holds.
 *
 * `Object.keys(window.localStorage)` is not that list: jsdom exposes the
 * `Storage` methods as own enumerable properties, so it yields
 * `['length', 'clear', 'getItem', …]` and never the persisted keys. Enumerating
 * by index is the only correct read, and several guards need it to prove what the
 * app did (and did not) persist.
 */
export function storageKeys(storage: Storage): string[] {
  return Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? '');
}
