import { describe, expect, it } from 'vitest';
import en from '@/locales/en.json';
import fa from '@/locales/fa.json';
import v030cEn from '@/locales/v030c.en.json';
import v030cFa from '@/locales/v030c.fa.json';
import v035aEn from '@/locales/v035a.en.json';
import v035aFa from '@/locales/v035a.fa.json';
import v040En from '@/locales/v040.en.json';
import v040Fa from '@/locales/v040.fa.json';

/**
 * v0.4.0 §2.8 — the copy contract for the order-operations bundles.
 *
 * `locales/v040.{fa,en}.json` are lazy (merged by `shared/lib/i18n-v040` when the
 * orders surface loads), so they must obey the same three rules as v0.3.0-c/v0.3.5-a:
 * identical key sets in both languages, identical interpolation slots, and no path
 * that shadows — or is shadowed by — a path in the eager or earlier lazy bundles.
 * The entry chunk has ~161 B of headroom, so a key that leaks into `fa.json` would
 * also be a budget regression.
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

/** Every path a bundle defines, split by what `t()` would return for it. */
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

const bundles = { en: v040En as Tree, fa: v040Fa as Tree };

describe('v0.4.0 lazy copy', () => {
  it('defines exactly the same keys in Persian and English', () => {
    const allPaths = (tree: Tree) => {
      const { stringLeaves, objectPrefixes } = pathIndex(tree);
      return [...stringLeaves, ...objectPrefixes].sort();
    };
    expect(allPaths(bundles.fa)).toEqual(allPaths(bundles.en));
  });

  it('uses the same interpolation slots in both languages', () => {
    const enLeaves = new Map(leaves(bundles.en));
    const faLeaves = new Map(leaves(bundles.fa));
    const mismatched = [...enLeaves.entries()]
      .filter(([key, value]) => {
        const other = faLeaves.get(key);
        return other !== undefined && interpolationSlots(value).join('|') !== interpolationSlots(other).join('|');
      })
      .map(([key]) => key);
    expect(mismatched).toEqual([]);
  });

  it('never shadows a path from the eager or earlier lazy bundles', () => {
    const earlier = [en, fa, v030cEn, v030cFa, v035aEn, v035aFa].map((bundle) => pathIndex(bundle as Tree));
    const ours = [pathIndex(bundles.en), pathIndex(bundles.fa)];

    // Sharing a *prefix* is normal (deep merge). A path that is a string in one bundle
    // and an object in the other is not: `t()` then returns the wrong type to React and
    // every leaf underneath the loser disappears from the merged tree.
    const shadows = ours.flatMap((mine) => [
      ...[...mine.stringLeaves].filter((path) => earlier.some((bundle) => bundle.objectPrefixes.has(path))),
      ...[...mine.objectPrefixes].filter((path) => earlier.some((bundle) => bundle.stringLeaves.has(path))),
    ]);
    expect(shadows).toEqual([]);
  });

  it('carries copy for every server error code the lane surfaces', () => {
    const codes = [
      'feature_disabled',
      'feature_dependency_unmet',
      'idempotency_key_required',
      'idempotency_key_reused',
      'idempotency_key_invalid',
      'bulk_atomic_rejected',
      'tracking_import_rejected',
      'import_too_large',
      'import_invalid_file',
      'tracking_invalid',
      'tracking_not_editable',
      'order_not_shipped',
      'duplicate_in_file',
      'ambiguous_order',
      'invalid_filter',
      'invalid_row',
    ];
    const enLeaves = new Map(leaves(bundles.en));
    const faLeaves = new Map(leaves(bundles.fa));

    for (const code of codes) {
      expect(enLeaves.get(`errors.${code}`), `v040.en is missing errors.${code}`).toBeTruthy();
      expect(faLeaves.get(`errors.${code}`), `v040.fa is missing errors.${code}`).toBeTruthy();
    }

    // `concurrency_conflict` predates v0.4.0 and stays in the eager bundle: the page
    // and the quick table reuse that string instead of duplicating it lazily.
    const eager = new Map(leaves(en as Tree));
    expect(eager.get('orders.concurrencyConflict')).toBeTruthy();
    expect(enLeaves.has('errors.concurrency_conflict')).toBe(false);
  });
});
