import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import i18n from '@/shared/lib/i18n';
// Side-effect import: registers the v0.7.0 variants leaf for both languages.
import '@/shared/lib/i18n-v070-variants';

type CopyTree = { [key: string]: string | CopyTree };

function readCopy(lang: 'fa' | 'en'): CopyTree {
  const path = resolve(process.cwd(), 'src/locales/v070-variants.' + lang + '.json');
  return JSON.parse(readFileSync(path, 'utf8')) as CopyTree;
}

/** `a.b.c` → value, for every string leaf. */
function flatten(tree: CopyTree, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? prefix + '.' + key : key;
    if (typeof value === 'string') {
      out.set(path, value);
    } else {
      for (const [nested, nestedValue] of flatten(value, path)) {
        out.set(nested, nestedValue);
      }
    }
  }
  return out;
}

const fa = flatten(readCopy('fa'));
const en = flatten(readCopy('en'));

/** Base bundles — the allow-listed `problemMessage` codes live here, not in the leaf. */
const faBase = flatten(
  JSON.parse(readFileSync(resolve(process.cwd(), 'src/locales/fa.json'), 'utf8')) as CopyTree,
);
const enBase = flatten(
  JSON.parse(readFileSync(resolve(process.cwd(), 'src/locales/en.json'), 'utf8')) as CopyTree,
);

function slots(text: string): string[] {
  return [...text.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1] ?? '').sort();
}

/** Interpolation placeholders are Latin by design; strip them before the script test. */
function withoutSlots(text: string): string {
  return text.replace(/\{\{\w+\}\}/g, '');
}

describe('v0.7.0 variants copy parity', () => {
  it('defines the same leaf set in both languages', () => {
    expect([...fa.keys()].sort()).toEqual([...en.keys()].sort());
    expect(fa.size).toBeGreaterThan(0);
  });

  it('keeps every Persian leaf free of Latin letters and non-empty', () => {
    for (const [key, value] of fa) {
      expect(value.trim(), key).not.toBe('');
      // `{{count}}` / `{{price}}` slots are Latin by design; the prose between them
      // must not be, so model/attribute codes can never leak into Persian copy.
      const prose = withoutSlots(value);
      expect(/[A-Za-z]/.test(prose), key + ' => ' + value).toBe(false);
    }
  });

  it('keeps the same interpolation slots per key', () => {
    for (const [key, value] of en) {
      expect(slots(fa.get(key) ?? ''), key).toEqual(slots(value));
    }
  });

  it('exposes the merchant section title the collapsed section is named after', () => {
    expect(fa.get('variants.sectionTitle')).toBe('گزینه‌ها و تنوع');
    expect(en.get('variants.sectionTitle')).toBe('Options & variants');
  });

  it('merges the leaf into the i18n resource bundle for both languages', () => {
    for (const lang of ['fa', 'en'] as const) {
      const bundle = i18n.getResourceBundle(lang, 'translation') as
        | { variants?: { sectionTitle?: string } }
        | undefined;
      expect(bundle?.variants?.sectionTitle, lang).toBe(
        lang === 'fa' ? 'گزینه‌ها و تنوع' : 'Options & variants',
      );
    }
  });

  it('carries the cart problem copy the variant cart surfaces', () => {
    for (const key of [
      'storefront.cartVariantRequired',
      'storefront.cartVariantUnavailable',
      'storefront.cartVariantMissing',
    ]) {
      expect(fa.has(key), 'fa ' + key).toBe(true);
      expect(en.has(key), 'en ' + key).toBe(true);
    }
  });

  it('keeps the allow-listed problem codes in the base bundles, not the leaf', () => {
    // `client.ts` PROBLEM_CODE_KEYS resolves these on the entry chunk, so they must
    // live in `fa.json`/`en.json` — a lazy-only key would print the raw key string.
    for (const key of [
      'errors.variant_required',
      'errors.variant_stock_managed',
      'errors.variant_in_use',
      'errors.last_active_variant',
      'errors.variant_limit_exceeded',
    ]) {
      expect(faBase.has(key), 'fa ' + key).toBe(true);
      expect(enBase.has(key), 'en ' + key).toBe(true);
      expect(fa.has(key), 'fa leaf must not shadow ' + key).toBe(false);
    }
  });
});
