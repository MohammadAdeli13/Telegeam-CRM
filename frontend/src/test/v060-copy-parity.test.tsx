import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '@/locales/en.json';
import fa from '@/locales/fa.json';
import v030cEn from '@/locales/v030c.en.json';
import v030cFa from '@/locales/v030c.fa.json';
import v035aEn from '@/locales/v035a.en.json';
import v035aFa from '@/locales/v035a.fa.json';
import v040En from '@/locales/v040.en.json';
import v040Fa from '@/locales/v040.fa.json';
import v060En from '@/locales/v060.en.json';
import v060Fa from '@/locales/v060.fa.json';
import i18n from '@/shared/lib/i18n';
// Side effect under test: the bundle merges into the running instance.
import '@/shared/lib/i18n-v060';

/**
 * v0.6.0 §2/§3 — the copy contract for the colorblind switch.
 *
 * `locales/v060.{fa,en}.json` are lazy (merged by `shared/lib/i18n-v060` when the
 * storefront menu or the merchant settings page loads), so they obey the same
 * rules as v0.3.0-c / v0.3.5-a / v0.4.0: identical key sets, identical
 * interpolation slots, no path that shadows an earlier bundle, and no eager
 * bundle growth.
 *
 * Key arithmetic: eager 957 (`en.json`) + v030c 81 + v035a 57 + v040 217 + v060 236
 * = 1,548 leaves once everything is merged; the copy-parity pins in
 * `b6-copy-parity.test.ts` (1,095 = 957 + 81 + 57) are untouched because they
 * only flatten the bundles that existed in that wave — which is also why F2b's
 * campaigns entry label lives in `merchant.campaigns.entryLink` (lazy) rather than
 * in the eager `merchant.customers.*` block: the eager count stays at 957 and the
 * entry chunk does not grow.
 *
 * v060 was 6 leaves after F1a (the switch). F1b added 37: `storefront.tabs` 4
 * (the four-tab bar), `storefront.wishlist` 8, `storefront.backInStock` 7,
 * `storefront.favorites` 12 and `storefront.shopSave` 6 ⇒ 6 + 37 = 43.
 * F2a added 95: `merchant.digital` 76 (delivery types and their hints, the code
 * pool draft/counter/result line, the file field, the sync switch, the save and
 * validation states, the product-card badges, the order card and the problem-code
 * leaves) plus `buyer.digital` 19 (the delivered-items card, copy/download/resend
 * and the buyer problem codes) ⇒ 43 + 95 = 138.
 * F2b added 98: `merchant.campaigns` 91 (the customers-page entry label, the
 * composer, the audience picker, the preview bubble, the product-picker labels,
 * the confirmation step, the history cards, the cancel prompt and the campaign
 * problem codes) plus `buyer.notifications` 7 (the storefront opt-out switch)
 * ⇒ 138 + 98 = 236.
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

function interpolationSlots(value: string): string[] {
  return [...value.matchAll(/{{\s*([^{}]+?)\s*}}/g)].map((match) => match[1] ?? '').sort();
}

function pathIndex(tree: Tree): { stringLeaves: Set<string>; objectPrefixes: Set<string> } {
  const stringLeaves = new Set<string>();
  const objectPrefixes = new Set<string>();
  const walk = (node: Tree, prefix: string): void => {
    for (const [key, child] of Object.entries(node)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (typeof child === 'string') {
        stringLeaves.add(path);
      } else if (child && typeof child === 'object' && !Array.isArray(child)) {
        objectPrefixes.add(path);
        walk(child as Tree, path);
      }
    }
  };
  walk(tree, '');
  return { stringLeaves, objectPrefixes };
}

const bundles = { en: v060En as Tree, fa: v060Fa as Tree };

describe('v0.6.0 lazy copy', () => {
  it('defines exactly the same keys in Persian and English', () => {
    const allPaths = (tree: Tree) => {
      const { stringLeaves, objectPrefixes } = pathIndex(tree);
      return [...stringLeaves, ...objectPrefixes].sort();
    };
    expect(allPaths(bundles.fa)).toEqual(allPaths(bundles.en));
  });

  it('carries the six switch strings and the F1b/F2a/F2b blocks', () => {
    const enLeaves = new Map(leaves(bundles.en));
    expect(enLeaves.size, 'v060.en leaf count').toBe(236);
    for (const key of [
      'a11y.palette.title',
      'a11y.palette.description',
      'a11y.palette.enabled',
      'a11y.palette.disabled',
      'merchant.settings.appearanceTitle',
      'merchant.settings.appearanceDesc',
    ]) {
      expect(enLeaves.get(key), `v060.en is missing ${key}`).toBeTruthy();
    }
  });

  it('never shadows a path from the eager or earlier lazy bundles', () => {
    const earlier = [en, fa, v030cEn, v030cFa, v035aEn, v035aFa, v040En, v040Fa].map((bundle) =>
      pathIndex(bundle as Tree),
    );
    const ours = [pathIndex(bundles.en), pathIndex(bundles.fa)];

    const shadows = ours.flatMap((mine) => [
      ...[...mine.stringLeaves].filter((path) => earlier.some((bundle) => bundle.objectPrefixes.has(path))),
      ...[...mine.objectPrefixes].filter((path) => earlier.some((bundle) => bundle.stringLeaves.has(path))),
    ]);
    expect(shadows).toEqual([]);
  });

  it('keeps the Persian copy free of Latin script and of the duplicated leaves', () => {
    for (const [key, value] of leaves(bundles.fa)) {
      // Persian must never show visible English; numbers and punctuation are fine.
      expect(/[A-Za-z]/.test(value), `v060.fa ${key} contains Latin script: ${value}`).toBe(false);
      expect(value.trim().length, `v060.fa ${key} is empty`).toBeGreaterThan(0);
    }
  });

  it('keeps interpolation slots identical per key', () => {
    const faLeaves = new Map(leaves(bundles.fa));
    for (const [key, value] of leaves(bundles.en)) {
      expect(interpolationSlots(faLeaves.get(key) ?? ''), `v060 slot mismatch at ${key}`).toEqual(
        interpolationSlots(value),
      );
    }
  });

  it('merges into the running instance without dropping a sibling leaf', () => {
    // The bundle sits under namespaces the eager file already owns — a shallow
    // merge would drop `merchant.settings.profileTitle` and blank the page heading.
    const merged = i18n.getResourceBundle('en', 'translation') as Tree;
    const flatMerged = new Set(leaves(merged).map(([key]) => key));
    expect(flatMerged.has('merchant.settings.appearanceTitle')).toBe(true);
    expect(flatMerged.has('merchant.settings.profileTitle')).toBe(true);
    expect(flatMerged.has('a11y.palette.title')).toBe(true);

    const faMerged = i18n.getResourceBundle('fa', 'translation') as Tree;
    expect(new Set(leaves(faMerged).map(([key]) => key)).has('merchant.settings.profileTitle')).toBe(true);
  });

  it('leaves the eager bundles untouched (no v0.6.0 key leaked into en.json/fa.json)', () => {
    // `addResourceBundle` deep-merges into i18next's store by reference, so the
    // imported JSON objects above are mutated in memory — the on-disk files are
    // the actual contract (the eager bundle must stay v0.5.0 sized).
    for (const file of ['en', 'fa']) {
      const raw = readFileSync(path.join(process.cwd(), 'src', 'locales', `${file}.json`), 'utf8');
      expect(raw.includes('a11y'), `${file}.json gained an a11y namespace`).toBe(false);
      expect(raw.includes('appearanceTitle'), `${file}.json gained a settings appearance key`).toBe(false);
    }
  });
});
