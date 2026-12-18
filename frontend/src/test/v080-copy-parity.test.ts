import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PERMISSION_CODES } from '@/features/auth/permissions';
import i18n from '@/shared/lib/i18n';
// Side effect under test: the overlay merges into the running i18next instance.
import '@/shared/lib/i18n-v080-staff';

/**
 * v0.8.0 §2.1 / §5.2 / §7.5 — the staff overlay's copy gate.
 *
 * The overlay (`src/locales/v080-staff.{fa,en}.json`, merged by
 * `src/shared/lib/i18n-v080-staff.ts`) is loaded lazily by two surfaces: the staff
 * screen and `/invite/:token`. A missing leaf there is not a cosmetic bug: §5.2
 * step 5 requires the invitee to read a human label for every granted code, and
 * §5.4 requires one sentence per failure branch. So this file asserts, for the
 * block it owns, that both languages resolve — and that they resolve the *same*
 * keys, because a one-sided leaf renders a raw key path to a Persian seller.
 *
 * Scope discipline: the two JSON files are appended to by the staff-management
 * section (its own `staff.sheet.*` / `staff.label.*` / `staff.linkReady.*` keys,
 * landing in parallel). Therefore the fa/en comparison is purely dynamic — the
 * two flattened key sets are compared to each other, never to a hardcoded list —
 * and the fixed expectations below cover only the catalogue this wave owns: the
 * eleven permission codes, the three presets and the invitation page's states and
 * actions.
 */

type Tree = Record<string, unknown>;

function leaves(value: unknown, prefix = ''): Array<[string, string]> {
  if (typeof value === 'string') return [[prefix, value]];
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`Expected a translation string or object at ${prefix}`);
  }
  return Object.entries(value as Tree).flatMap(([key, child]) =>
    leaves(child, prefix ? `${prefix}.${key}` : key),
  );
}

/**
 * On-disk read: `addResourceBundle(lng, 'translation', copy, true, true)` deep-merges
 * into the store by reference, so the imported JSON objects are mutated in memory
 * after the first merge. The files are the contract, not the module state.
 */
function diskLeaves(name: string): Map<string, string> {
  const raw = readFileSync(path.join(process.cwd(), 'src', 'locales', `${name}.json`), 'utf8');
  return new Map(leaves(JSON.parse(raw) as Tree));
}

const FA = diskLeaves('v080-staff.fa');
const EN = diskLeaves('v080-staff.en');
const LANGUAGES = ['fa', 'en'] as const;

/** The three seeds of §7.3 — a shop-wide starting point for the grant sheet. */
const PRESETS = ['sales_admin', 'stock_keeper', 'shop_manager'] as const;

/**
 * The seven failure branches of `InviteFailureKind` (`InviteAcceptPage.tsx`): the
 * union has one member per §5.4 row, and `t('staff.invite.states.' + kind)` is the
 * only copy that screen renders for it.
 */
const INVITE_STATES = [
  'invalidOrExpired',
  'alreadyMember',
  'ownInvitation',
  'staffLimit',
  'rateLimited',
  'authFailed',
  'network',
] as const;

/** The four CTA labels `FailureCard` can render. */
const INVITE_ACTIONS = ['back', 'retry', 'signInAgain', 'goToShop'] as const;

/** Every other leaf the invitee screen reads (`PreviewCard`, `FailureCard`). */
const INVITE_LEAVES = [
  'staff.invite.title',
  'staff.invite.facts.shopName',
  'staff.invite.facts.label',
  'staff.invite.facts.permissions',
  'staff.invite.facts.expiryLabel',
  'staff.invite.facts.expiry',
  'staff.invite.labelFallback',
  'staff.invite.accept',
  'staff.invite.accepting',
  'staff.invite.cancel',
] as const;

function translated(key: string, lng: (typeof LANGUAGES)[number], options?: Record<string, string>) {
  return i18n.t(key, { lng, ...(options ?? {}) });
}

describe('v0.8.0 staff overlay copy', () => {
  it('defines the same flattened key set in Persian and English', () => {
    // Dynamic on purpose: a parallel lane appends `staff.sheet.*` to both files,
    // so the assertion is that the two languages agree, not that a fixed list fits.
    expect([...FA.keys()].sort()).toEqual([...EN.keys()].sort());
  });

  for (const code of PERMISSION_CODES) {
    it(`labels and describes the permission code ${code} in both languages`, () => {
      // §7.5 — the code→label mapping lives in the overlay, keyed by the code's own
      // dots: `staff.permissions.codes.<group>.<action>.label`.
      for (const lng of LANGUAGES) {
        for (const leaf of ['label', 'description'] as const) {
          const key = `staff.permissions.codes.${code}.${leaf}`;
          const value = translated(key, lng);

          expect(value, `${key} resolved to its own path in ${lng}`).not.toBe(key);
          expect(value.trim().length, `${key} is empty in ${lng}`).toBeGreaterThan(0);
          // §5.2 step 5: the invitee must never read the raw code.
          expect(value, `${key} echoes the raw code in ${lng}`).not.toBe(code);
          expect(value, `${key} carries the raw code in ${lng}`).not.toContain(code);
        }

        // The label is real copy, not the code with the dots swapped out.
        expect(translated(`staff.permissions.codes.${code}.label`, lng)).not.toMatch(
          /^[\w.]+$/,
        );
      }
    });
  }

  for (const preset of PRESETS) {
    it(`labels and describes the ${preset} preset in both languages`, () => {
      for (const lng of LANGUAGES) {
        for (const leaf of ['label', 'description'] as const) {
          const key = `staff.presets.${preset}.${leaf}`;
          const value = translated(key, lng);

          expect(value, `${key} resolved to its own path in ${lng}`).not.toBe(key);
          expect(value.trim().length, `${key} is empty in ${lng}`).toBeGreaterThan(0);
        }
      }
    });
  }

  it('carries one sentence per invite failure branch and no orphan state key', () => {
    for (const kind of INVITE_STATES) {
      for (const lng of LANGUAGES) {
        const key = `staff.invite.states.${kind}`;
        const value = translated(key, lng);

        expect(value, `${key} resolved to its own path in ${lng}`).not.toBe(key);
        expect(value.trim().length, `${key} is empty in ${lng}`).toBeGreaterThan(0);
      }
    }

    // The other direction: a state key with no branch behind it is dead copy (the
    // screen can only render a member of `InviteFailureKind`).
    const declared = new Set<string>(INVITE_STATES);
    for (const [key] of [...FA, ...EN]) {
      const match = /^staff\.invite\.states\.(.+)$/.exec(key);
      if (match) {
        expect(declared.has(match[1] ?? ''), `${key} has no InviteFailureKind branch`).toBe(true);
      }
    }
  });

  it('resolves every invitation action label the screen can render', () => {
    for (const action of INVITE_ACTIONS) {
      for (const lng of LANGUAGES) {
        const key = `staff.invite.actions.${action}`;
        const value = translated(key, lng);

        expect(value, `${key} resolved to its own path in ${lng}`).not.toBe(key);
        expect(value.trim().length, `${key} is empty in ${lng}`).toBeGreaterThan(0);
      }
    }

    const declared = new Set<string>(INVITE_ACTIONS);
    for (const [key] of [...FA, ...EN]) {
      const match = /^staff\.invite\.actions\.(.+)$/.exec(key);
      if (match) {
        expect(declared.has(match[1] ?? ''), `${key} is rendered by no button`).toBe(true);
      }
    }
  });

  it('resolves the rest of the invitation page’s copy in both languages', () => {
    for (const key of INVITE_LEAVES) {
      for (const lng of LANGUAGES) {
        const value = translated(key, lng);

        expect(value, `${key} resolved to its own path in ${lng}`).not.toBe(key);
        expect(value.trim().length, `${key} is empty in ${lng}`).toBeGreaterThan(0);
      }
    }
  });

  it('interpolates the expiry line in both languages without leaving a slot behind', () => {
    // §5.2 step 6 — the one interpolated leaf of the screen: `{{days}}`.
    for (const lng of LANGUAGES) {
      const value = translated('staff.invite.facts.expiry', lng, { days: '4' });
      expect(value, `the expiry line did not interpolate in ${lng}`).toContain('4');
      expect(value, `an unsubstituted slot survived in ${lng}`).not.toContain('{{');
      expect(value, `an unsubstituted slot survived in ${lng}`).not.toContain('}}');
    }

    // Same slot name in both files, or one language blanks it.
    expect(FA.get('staff.invite.facts.expiry')).toMatch(/\{\{\s*days\s*\}\}/);
    expect(EN.get('staff.invite.facts.expiry')).toMatch(/\{\{\s*days\s*\}\}/);
  });

  it('merges the overlay into the running i18next instance', () => {
    // The module's side effect, not the file: if the merge were shallow or skipped,
    // `t()` would answer with the key and the invitee would see a path.
    const faBundle = i18n.getResourceBundle('fa', 'translation') as Tree;
    const enBundle = i18n.getResourceBundle('en', 'translation') as Tree;
    const faKeys = new Set(leaves(faBundle).map(([key]) => key));
    const enKeys = new Set(leaves(enBundle).map(([key]) => key));

    for (const key of FA.keys()) {
      expect(faKeys.has(key), `the fa merge dropped ${key}`).toBe(true);
      expect(enKeys.has(key), `the en merge dropped ${key}`).toBe(true);
    }
  });
});
