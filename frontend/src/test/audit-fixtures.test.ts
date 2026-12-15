import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearSession, getSession } from '@/shared/api/session';

/**
 * Scenario fixtures for the audit harness v2 (EXECUTION_PLAN §4.2/§4.3).
 *
 * These files are the difference between "the geometry checks passed" and "the
 * geometry checks passed on the page a user actually sees": a fixture that
 * cannot authenticate makes /merchant photograph /auth, and a green report then
 * means nothing. So every fixture is validated here, in Node, before the harness
 * ever launches Chromium.
 */

const FIXTURES_DIR = path.resolve(__dirname, '..', '..', 'scripts', 'audit-fixtures');
const SESSION_KEY = 'telegram-crm:session';

/** §4.3 — the Chunk 1 inventory; deleting one of these must fail this test. */
const CHUNK_1_FIXTURES = [
  'shell-auth-anon.json',
  'shell-auth-select-shop.json',
  'shell-onboarding.json',
  'root-redirect.json',
];

const ALLOWED_KEYS = new Set(['name', 'session', 'storage', 'api', 'expect', 'interact', 'assets']);
const ALLOWED_EXPECT_KEYS = new Set(['selector', 'min', 'url', 'forbid']);

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface Fixture {
  name: string;
  session?: unknown;
  storage?: { sessionStorage?: Record<string, unknown>; localStorage?: Record<string, unknown> };
  api: Array<{ method?: string; path: string; status?: number; json?: unknown; query?: Record<string, unknown> }>;
  expect: { selector: string; min?: number; url?: string | null; forbid?: string[] };
  interact?: Array<{ role?: string; name: string | Record<string, string>; nth?: number; waitFor?: string }> | null;
  assets?: string[];
}

const files = fs
  .readdirSync(FIXTURES_DIR)
  .filter((entry) => entry.endsWith('.json'))
  .sort();

function loadFixture(file: string): Fixture {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, file), 'utf8')) as Fixture;
}

/** Every `id` field anywhere in a fixture must be a real UUID. */
function collectIds(value: unknown, found: Array<{ path: string; id: unknown }> = [], prefix = ''): Array<{ path: string; id: unknown }> {
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectIds(item, found, `${prefix}[${index}]`));
    return found;
  }
  if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'id') found.push({ path: `${prefix}.id`, id: nested });
      collectIds(nested, found, `${prefix}.${key}`);
    }
  }
  return found;
}

/** No plaintext password anywhere: neither as a key nor as a `password: …` string. */
function findPasswords(value: unknown, found: string[] = [], prefix = ''): string[] {
  if (typeof value === 'string') {
    if (/pass(word|wd)?\s*[:=]/i.test(value)) found.push(prefix);
    return found;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => findPasswords(item, found, `${prefix}[${index}]`));
    return found;
  }
  if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (/pass(word|wd)?/i.test(key)) found.push(`${prefix}.${key}`);
      findPasswords(nested, found, `${prefix}.${key}`);
    }
  }
  return found;
}

beforeEach(() => {
  clearSession();
  window.sessionStorage.clear();
});

describe('audit fixtures — inventory', () => {
  it('ships the four Chunk 1 scenarios', () => {
    expect(files).toEqual(expect.arrayContaining(CHUNK_1_FIXTURES));
  });

  it('has no fixture that is not valid JSON with a string name', () => {
    for (const file of files) {
      const fixture = loadFixture(file);
      expect(typeof fixture.name, `${file}: name must be a string`).toBe('string');
      expect(fixture.name.length, `${file}: name must not be empty`).toBeGreaterThan(0);
    }
  });
});

describe.each(files)('fixture %s', (file) => {
  const fixture = loadFixture(file);

  it('declares only §4.2 schema keys', () => {
    for (const key of Object.keys(fixture)) {
      expect(ALLOWED_KEYS.has(key), `${file}: unexpected top-level key \`${key}\``).toBe(true);
    }
    for (const required of ['name', 'session', 'api', 'expect']) {
      expect(Object.hasOwn(fixture, required), `${file}: missing \`${required}\``).toBe(true);
    }
    expect(Array.isArray(fixture.api), `${file}: api must be an array`).toBe(true);
    expect(typeof fixture.expect, `${file}: expect must be an object`).toBe('object');
    for (const key of Object.keys(fixture.expect ?? {})) {
      expect(ALLOWED_EXPECT_KEYS.has(key), `${file}: unexpected expect key \`${key}\``).toBe(true);
    }
  });

  it('has a non-empty readback selector', () => {
    expect(typeof fixture.expect.selector, `${file}: expect.selector must be a string`).toBe('string');
    expect(fixture.expect.selector.trim().length, `${file}: expect.selector must not be empty`).toBeGreaterThan(0);

    if (fixture.expect.min !== undefined) {
      expect(Number.isInteger(fixture.expect.min), `${file}: expect.min must be an integer`).toBe(true);
      expect(fixture.expect.min, `${file}: expect.min must be >= 1`).toBeGreaterThanOrEqual(1);
    }
    if (fixture.expect.url !== undefined && fixture.expect.url !== null) {
      expect(typeof fixture.expect.url, `${file}: expect.url must be a string or null`).toBe('string');
      expect(fixture.expect.url.startsWith('/'), `${file}: expect.url must be an app path`).toBe(true);
    }
    for (const selector of fixture.expect.forbid ?? []) {
      expect(typeof selector, `${file}: forbid entries must be strings`).toBe('string');
      expect(selector.length, `${file}: forbid entries must not be empty`).toBeGreaterThan(0);
    }
  });

  it('stubs only /api/v1/** paths', () => {
    for (const [index, stub] of fixture.api.entries()) {
      expect(typeof stub.path, `${file}: api[${index}].path must be a string`).toBe('string');
      expect(stub.path.startsWith('/api/v1/'), `${file}: api[${index}].path must start with /api/v1/`).toBe(true);
      if (stub.method !== undefined) {
        expect(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']).toContain(stub.method);
      }
      if (stub.status !== undefined) {
        expect(Number.isInteger(stub.status), `${file}: api[${index}].status must be an integer`).toBe(true);
      }
    }
  });

  it('uses UUIDs for every id', () => {
    const ids = collectIds(fixture);
    for (const entry of ids) {
      expect(typeof entry.id, `${file}: ${entry.path} must be a string`).toBe('string');
      expect(UUID_V4.test(String(entry.id)), `${file}: ${entry.path} is not a UUID`).toBe(true);
    }
  });

  it('contains no plaintext password', () => {
    expect(findPasswords(fixture), `${file}: contains a password field or value`).toEqual([]);
  });

  it('seeds a session that passes isValidSession() through the real session module', () => {
    if (fixture.session === null) {
      // The anonymous scenario must NOT authenticate: no seeded key at all.
      expect(window.sessionStorage.getItem(SESSION_KEY)).toBeNull();
      expect(getSession()).toBeNull();
      return;
    }

    // Bypass setSession() so the real isValidSession() parse path is what runs.
    clearSession();
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(fixture.session));

    const parsed = getSession();
    expect(parsed, `${file}: session is rejected by isValidSession()`).not.toBeNull();
    expect(parsed).toEqual(fixture.session);
    expect(String(parsed?.accessToken).length).toBeGreaterThan(0);
    expect(Array.isArray(parsed?.tenants)).toBe(true);
    expect(Object.hasOwn(parsed ?? {}, 'activeTenant'), `${file}: activeTenant must be explicit`).toBe(true);
  });

  it('never seeds the two mode keys through `storage`', () => {
    const seeded = Object.keys(fixture.storage?.sessionStorage ?? {});
    for (const reserved of ['telegram-crm:lang', 'telegram-crm:theme']) {
      expect(seeded, `${file}: storage must not seed ${reserved}`).not.toContain(reserved);
    }
    // The harness owns the session key; a second copy in `storage` would drift.
    expect(seeded, `${file}: seed the session through \`session\`, not \`storage\``).not.toContain(SESSION_KEY);
  });
});
