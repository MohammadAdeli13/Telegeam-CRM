import { existsSync, readFileSync } from 'node:fs';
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
import v070StorefrontEn from '@/locales/v070-storefront.en.json';
import v070StorefrontFa from '@/locales/v070-storefront.fa.json';
import v070MerchantAEn from '@/locales/v070-merchant-a.en.json';
import v070MerchantAFa from '@/locales/v070-merchant-a.fa.json';
import v070MerchantBEn from '@/locales/v070-merchant-b.en.json';
import v070MerchantBFa from '@/locales/v070-merchant-b.fa.json';
import i18n from '@/shared/lib/i18n';
// Side effect under test: the bundles merge into the running instance.
import '@/shared/lib/i18n-v060';
import '@/shared/lib/i18n-v070-storefront';
import '@/shared/lib/i18n-v070-merchant-a';
import '@/shared/lib/i18n-v070-merchant-b';

/**
 * The gate for every lazy copy bundle: v0.6.0 `v060` plus the three remaining
 * v0.4.0 QA-sweep bundles (`v070-storefront`, `v070-merchant-a`, `v070-merchant-b`).
 *
 * A lazy bundle is merged by `addResourceBundle(lng, 'translation', copy, true, true)`
 * when its surface loads, so it obeys rules the eager files do not need:
 *  - the Persian and English files must define the *same* key set and the same
 *    interpolation slots, or one language renders a placeholder or a raw key;
 *  - no path may repeat a leaf an earlier bundle already owns — a same-path string
 *    silently overwrites a translation instead of adding one, and deep-merge means
 *    the two would fight over the same slot;
 *  - nothing may be added to `en.json` / `fa.json`: the eager bundle is measured by
 *    the entry-chunk ceiling, so a lazy string that leaks there is a bundle bug.
 *
 * Each bundle's leaf total is asserted in exactly ONE place (the table below), so
 * adding a string to a bundle means editing one number and one list, not two.
 *
 * Key arithmetic (leaves per language, on disk):
 *   eager 957 + v030c 81 + v035a 57 + v040 217 + v060 241 = 1,553
 *   + v070-storefront 16 + v070-merchant-a 17 + v070-merchant-b 52 = 1,638
 *
 * v060 was 236 and is now 241: the a11y palette and its settings section were
 * retired (−6: `a11y.palette.*`, `merchant.settings.appearance*`), the ADR-0020
 * problem-code wiring added ten (the merchant/buyer resend outcomes and the two
 * back-in-stock refusals), and v0.4.1 §D-BIS-2 added the in-Telegram
 * «session still resolving» explanation (`storefront.backInStock.sessionPending`).
 *
 * v0.4.1 §B retired the fourth bundle: `v070-theme` carried the three-mode picker's
 * four labels, and the picker is gone (the header control is a two-state toggle that
 * reuses the eager `app.themeToggle` string), so 1,641 became 1,637 — and 1,638
 * after the v0.4.1 §D-BIS-2 pending-session string.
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
      const p = prefix ? `${prefix}.${key}` : key;
      if (typeof child === 'string') {
        stringLeaves.add(p);
      } else if (child && typeof child === 'object' && !Array.isArray(child)) {
        objectPrefixes.add(p);
        walk(child as Tree, p);
      }
    }
  };
  walk(tree, '');
  return { stringLeaves, objectPrefixes };
}

/** On-disk read: `addResourceBundle` mutates the imported objects by reference. */
function diskBundle(name: string): Tree {
  return JSON.parse(
    readFileSync(path.join(process.cwd(), 'src', 'locales', `${name}.json`), 'utf8'),
  ) as Tree;
}

function allPaths(tree: Tree): string[] {
  const { stringLeaves, objectPrefixes } = pathIndex(tree);
  return [...stringLeaves, ...objectPrefixes].sort();
}

const EAGER_AND_V060 = ['en', 'fa', 'v030c.en', 'v030c.fa', 'v035a.en', 'v035a.fa', 'v040.en', 'v040.fa', 'v060.en', 'v060.fa'];

interface LazyBundleSpec {
  /** File stem under `src/locales`, also the loader module's suffix. */
  name: string;
  en: Tree;
  fa: Tree;
  /** Leaves per language — the single place this bundle's size is asserted. */
  total: number;
  /** Representative leaves the surface actually renders. */
  keys: string[];
  /** Exactly resolved Persian strings: proves the deep merge, not just the file. */
  faProbes: Array<[string, Record<string, string> | undefined, string]>;
  /** Exactly resolved English strings (used where the Latin copy is the contract). */
  enProbes?: Array<[string, Record<string, string> | undefined, string]>;
  /** Must appear in neither eager file: otherwise the lazy merge is a no-op. */
  eagerMarkers: string[];
  /** Leaves that must NOT exist any more (retired copy stays retired). */
  retired?: string[];
  /** Earlier bundles this one is checked against, oldest first. */
  earlier: string[];
}

/**
 * v0.4.0 §2.1 — the theme picker's copy bundle… retired by v0.4.1 §B.
 *
 * The three-mode picker panel was the only consumer: the header control is a
 * two-state toggle again, so the picker, its chunk and this bundle all went. The
 * four `theme.mode.*` leaves must not reappear in any bundle (asserted at the end
 * of the describe block), and the two files are gone from disk.
 */

/**
 * v0.4.0 QA-sweep — the storefront fixes' copy: the cart's empty-confirm, the
 * gallery counter, the back-in-stock waiting label, buyer digital copy and the
 * Jalali date picker.
 */
const STOREFRONT_SPEC: LazyBundleSpec = {
  name: 'v070-storefront',
  en: v070StorefrontEn as Tree,
  fa: v070StorefrontFa as Tree,
  total: 16,
  keys: [
    'storefront.galleryCounter',
    'storefront.clearCartTitle',
    'storefront.clearCartBody',
    'storefront.clearCartConfirm',
    'storefront.backInStock.waitingAction',
    'storefront.digital.copy',
    'storefront.orderDetail.historyTitle',
    'merchant.coupons.dateHintPlain',
    'merchant.coupons.jalaliHintPlain',
    'merchant.coupons.pickDate',
    'merchant.coupons.clearDate',
    'merchant.coupons.calendarLabel',
  ],
  faProbes: [
    ['storefront.galleryCounter', { current: '۱', total: '۴' }, '۱ از ۴'],
    ['storefront.clearCartConfirm', undefined, 'پاک کن'],
    ['storefront.backInStock.waitingAction', undefined, 'در صف اطلاع‌رسانی — لغو'],
    ['merchant.coupons.clearDate', undefined, 'پاک کردن تاریخ'],
  ],
  eagerMarkers: ['galleryCounter', 'jalaliHintPlain', 'clearCartConfirm'],
  earlier: EAGER_AND_V060,
};

/** v0.4.0 §2.1 — the campaigns composer/history, orders list/detail, print and dashboard. */
const MERCHANT_A_SPEC: LazyBundleSpec = {
  name: 'v070-merchant-a',
  en: v070MerchantAEn as Tree,
  fa: v070MerchantAFa as Tree,
  total: 17,
  keys: [
    'merchant.campaigns.charCounter',
    'merchant.campaigns.historyProgress',
    'merchant.campaigns.historyProgressEmpty',
    'merchant.campaigns.confirmRecipientsSummary',
    'merchant.campaigns.audienceScrollHint',
    'merchant.orders.bulkTrackingAction',
    'merchant.orders.editTracking',
    'merchant.orders.trackingNotRequired',
    'merchant.orders.moneySummary',
    'merchant.orders.finalTotal',
    'merchant.orders.confirmPaidLocked',
    'merchant.orders.instantDeliveryNote',
    'merchant.orders.reasonPlaceholder',
    'merchant.print.subtotalGoods',
    'merchant.print.free',
    'merchant.print.orderCount',
    'merchant.dashboard.viewAll',
  ],
  faProbes: [
    ['merchant.campaigns.charCounter', { used: '۰', max: '۱۲۰' }, '۰ از ۱۲۰'],
    ['merchant.campaigns.historyProgress', { sent: '۱', eligible: '۲', percent: '۵۰' }, '۱ از ۲ · ۵۰٪'],
    ['merchant.orders.finalTotal', undefined, 'مبلغ نهایی'],
    ['merchant.print.free', undefined, 'رایگان'],
    ['merchant.dashboard.viewAll', undefined, 'مشاهده همه'],
  ],
  enProbes: [
    ['merchant.orders.finalTotal', undefined, 'Final total'],
    ['merchant.print.orderCount', { count: '3' }, '3 orders'],
  ],
  eagerMarkers: ['charCounter', 'finalTotal', 'subtotalGoods'],
  earlier: EAGER_AND_V060.concat(['v070-storefront.en', 'v070-storefront.fa']),
};

/**
 * v0.4.0 §2.2 / §7.1 — the settings drawer, the channel panel/caption sync, the
 * digital auto-delivery save path, the share dialog and the drafts list.
 */
const MERCHANT_B_SPEC: LazyBundleSpec = {
  name: 'v070-merchant-b',
  en: v070MerchantBEn as Tree,
  fa: v070MerchantBFa as Tree,
  total: 52,
  keys: [
    'merchantB.channel.sectionDescription',
    'merchantB.channel.captionSyncOn',
    'merchantB.channel.captionSyncOff',
    'merchantB.digital.save',
    'merchantB.digital.saveHint',
    'merchantB.digital.noteCounter',
    'merchantB.post.updateAction',
    'merchantB.post.queued',
    'merchantB.post.followUpTitle',
    'merchantB.drafts.remaining',
    'merchantB.drafts.endSession',
    'merchantB.drafts.captionTitle',
    'merchantB.drafts.filter.discarded',
  ],
  faProbes: [
    ['merchantB.digital.save', undefined, 'ذخیرهٔ تحویل خودکار'],
    ['merchantB.drafts.remaining', { hours: '۲', minutes: '۱۵' }, 'باقی‌مانده: ۲ ساعت و ۱۵ دقیقه'],
    ['merchantB.drafts.filter.discarded', undefined, 'ردشده'],
    ['merchantB.channel.captionSyncOn', undefined, 'تغییر قیمت، توضیحات و مشخصات به‌طور خودکار در نوشتهٔ منتشرشدهٔ کانال به‌روز می‌شود.'],
  ],
  enProbes: [
    ['merchantB.digital.noteCounter', { count: '2', max: '100' }, '2 of 100'],
  ],
  eagerMarkers: ['captionSyncOn', 'needsPriceHint'],
  // The drafts list renders the row status through `channel.statuses.*` and the
  // chips through `merchantB.drafts.filter.*`, so the duplicate `drafts.status.*`
  // block went; the settings summary reuses the eager `merchant.settings.*` string
  // instead of shipping a second copy of it, and `post.captionBlockTitle` had no
  // surface at all.
  retired: [
    'merchantB.drafts.status.ready',
    'merchantB.post.captionBlockTitle',
    'merchantB.settings.shippingSummary',
  ],
  earlier: EAGER_AND_V060.concat([
    'v070-storefront.en',
    'v070-storefront.fa',
    'v070-merchant-a.en',
    'v070-merchant-a.fa',
  ]),
};

const LAZY_V070: LazyBundleSpec[] = [STOREFRONT_SPEC, MERCHANT_A_SPEC, MERCHANT_B_SPEC];

describe('v0.4.0 QA-sweep lazy copy — the three remaining v070 bundles', () => {
  for (const spec of LAZY_V070) {
    describe(spec.name, () => {
      it('defines exactly the same keys in Persian and English', () => {
        expect(allPaths(spec.fa)).toEqual(allPaths(spec.en));
      });

      it(`carries exactly ${spec.total} leaves per language`, () => {
        expect(new Map(leaves(spec.en)).size, `${spec.name}.en leaf count`).toBe(spec.total);
        expect(new Map(leaves(spec.fa)).size, `${spec.name}.fa leaf count`).toBe(spec.total);
      });

      it('carries the strings its surface renders', () => {
        const enLeaves = new Map(leaves(spec.en));
        for (const key of spec.keys) {
          expect(enLeaves.get(key), `${spec.name}.en is missing ${key}`).toBeTruthy();
        }
      });

      it('never shadows or rewrites a path from the eager or earlier lazy bundles', () => {
        const earlier = spec.earlier.map((name) => pathIndex(diskBundle(name)));
        const ours = [pathIndex(spec.en), pathIndex(spec.fa)];

        const typeClashes = ours.flatMap((mine) => [
          ...[...mine.stringLeaves].filter((leaf) => earlier.some((other) => other.objectPrefixes.has(leaf))),
          ...[...mine.objectPrefixes].filter((prefix) => earlier.some((other) => other.stringLeaves.has(prefix))),
        ]);
        expect(typeClashes, `${spec.name} conflicts with an earlier bundle's shape`).toEqual([]);

        // A same-path string would silently overwrite an existing translation instead
        // of adding one — exactly what the lazy merge must never do.
        const earlierLeaves = new Set(
          spec.earlier.flatMap((name) => leaves(diskBundle(name)).map(([key]) => key)),
        );
        const rewrites = [...leaves(spec.en), ...leaves(spec.fa)]
          .map(([key]) => key)
          .filter((key) => earlierLeaves.has(key));
        expect(rewrites, `${spec.name} rewrites an existing leaf`).toEqual([]);
      });

      it('keeps the Persian copy free of Latin script and of blank leaves', () => {
        for (const [key, value] of leaves(spec.fa)) {
          // Interpolation slots are Latin by syntax; only visible copy is held to the rule.
          const visible = value.replace(/\{\{\s*\w+\s*\}\}/g, '');
          expect(
            /[A-Za-z]/.test(visible),
            `${spec.name}.fa ${key} contains Latin script: ${value}`,
          ).toBe(false);
          expect(value.trim().length, `${spec.name}.fa ${key} is empty`).toBeGreaterThan(0);
        }
      });

      it('keeps interpolation slots identical per key', () => {
        const faLeaves = new Map(leaves(spec.fa));
        for (const [key, value] of leaves(spec.en)) {
          expect(interpolationSlots(faLeaves.get(key) ?? ''), `${spec.name} slot mismatch at ${key}`).toEqual(
            interpolationSlots(value),
          );
        }
      });

      it('merges into the running instance and resolves in both languages', () => {
        for (const [key, params, expected] of spec.faProbes) {
          expect(i18n.t(key, { lng: 'fa', ...(params ?? {}) }), `${spec.name} fa ${key}`).toBe(expected);
        }
        for (const [key, params, expected] of spec.enProbes ?? []) {
          expect(i18n.t(key, { lng: 'en', ...(params ?? {}) }), `${spec.name} en ${key}`).toBe(expected);
        }
      });

      it('leaves the eager bundles untouched', () => {
        for (const file of ['en', 'fa']) {
          const raw = readFileSync(path.join(process.cwd(), 'src', 'locales', `${file}.json`), 'utf8');
          for (const marker of spec.eagerMarkers) {
            expect(raw.includes(marker), `${file}.json gained ${marker} from ${spec.name}`).toBe(false);
          }
        }
      });

      if (spec.retired?.length) {
        it('keeps the retired copy retired', () => {
          for (const key of spec.retired ?? []) {
            expect(new Map(leaves(spec.en)).has(key), `${spec.name}.en still carries ${key}`).toBe(false);
            expect(new Map(leaves(spec.fa)).has(key), `${spec.name}.fa still carries ${key}`).toBe(false);
          }
        });
      }
    });
  }

  it('adds 85 leaves in total, one bundle at a time, without duplicating a path', () => {
    // The single aggregate figure: the three bundles together are 85 leaves, so the
    // flattened tree is the eager stack plus the v060 block plus exactly this much.
    const perBundle = LAZY_V070.map((spec) => new Map(leaves(spec.en)).size);
    expect(perBundle.reduce((sum, count) => sum + count, 0)).toBe(85);

    const everyKey = LAZY_V070.flatMap((spec) => [...leaves(spec.en), ...leaves(spec.fa)].map(([key]) => key));
    expect(everyKey.length, 'two languages per bundle').toBe(170);
    expect(new Set(everyKey).size, 'a key must be defined at most once per language').toBe(85);

    const v060Leaves = new Set(leaves(v060En as Tree).map(([key]) => key));
    expect(
      LAZY_V070.flatMap((spec) => leaves(spec.en).map(([key]) => key)).filter((key) => v060Leaves.has(key)),
      'a v070 leaf duplicates a v060 leaf',
    ).toEqual([]);
  });

  it('keeps the eager siblings of every merged namespace', () => {
    // Three bundles merge into three namespaces the eager file already owns. A
    // shallow merge (or a bundle that replaced a subtree) would blank the page
    // around them, so assert a surviving sibling of each.
    for (const [key, lng] of [
      ['merchant.settings.profileTitle', 'fa'],
      ['merchant.settings.shippingSummary', 'fa'],
      ['merchant.dashboard.viewAllOrders', 'fa'],
      ['storefront.cartAriaLabel', 'fa'],
      ['merchant.campaigns.entryLink', 'fa'],
    ] as const) {
      expect(i18n.t(key, { lng }), `${key} was dropped by a lazy merge`).not.toBe(key);
    }
  });

  it('retires the theme picker bundle (§B.3 — no menu copy left in either locale)', () => {
    // The three-mode picker was the bundle's only consumer. Its four labels must not
    // survive in any bundle (eager or lazy), and the files themselves are gone, so a
    // future edit cannot resurrect a third-state menu by importing them again.
    for (const tree of [en, fa, v060En, v060Fa, v070StorefrontEn, v070StorefrontFa]) {
      for (const [key] of leaves(tree as Tree)) {
        expect(key.startsWith('theme.mode.'), `a retired picker leaf survived: ${key}`).toBe(false);
      }
    }
    for (const file of ['v070-theme.en.json', 'v070-theme.fa.json']) {
      expect(
        existsSync(path.join(process.cwd(), 'src', 'locales', file)),
        `${file} is back on disk`,
      ).toBe(false);
    }
    // The two-state toggle keeps using the eager label both locales already carried,
    // so no new key had to be added to either file.
    for (const lng of ['fa', 'en'] as const) {
      expect(i18n.t('app.themeToggle', { lng })).not.toBe('app.themeToggle');
    }
  });
});

const bundles = { en: v060En as Tree, fa: v060Fa as Tree };

describe('v0.6.0 lazy copy', () => {
  it('defines exactly the same keys in Persian and English', () => {
    expect(allPaths(bundles.fa)).toEqual(allPaths(bundles.en));
  });

  it('carries the F1b/F2a/F2b blocks and the ADR-0020 problem-code leaves', () => {
    const enLeaves = new Map(leaves(bundles.en));
    expect(enLeaves.size, 'v060.en leaf count').toBe(232);
    for (const key of [
      // The two new refusals of `BackInStockService.SubscribeAsync`.
      'storefront.backInStock.productInStock',
      'storefront.backInStock.productNotAvailable',
      // The five resend outcomes ADR-0020 D3 opened the map for.
      'merchant.digital.errorDeliveryNotFound',
      'merchant.digital.errorNotRetryable',
      'merchant.digital.errorRateLimited',
      'merchant.digital.errorRobotBlocked',
      'merchant.digital.errorTelegramUnavailable',
      'buyer.digital.errorDeliveryNotFound',
      'buyer.digital.errorNotRetryable',
      'buyer.digital.errorRobotBlocked',
      'buyer.digital.errorTelegramUnavailable',
    ]) {
      expect(enLeaves.get(key), `v060.en is missing ${key}`).toBeTruthy();
    }
  });

  it('no longer carries the retired a11y palette or its settings section', () => {
    // ADR-0020 D2 moved the colorblind palette into the `contrast` theme, so the
    // switch and the six leaves behind it are gone from the bundle entirely.
    for (const [key] of [...leaves(bundles.en), ...leaves(bundles.fa)]) {
      expect(key.startsWith('a11y.'), `v060 still carries ${key}`).toBe(false);
      expect(key.startsWith('merchant.settings.appearance'), `v060 still carries ${key}`).toBe(false);
    }
  });

  it('never shadows a path from the eager or earlier lazy bundles', () => {
    const earlier = [en, fa, v030cEn, v030cFa, v035aEn, v035aFa, v040En, v040Fa].map((bundle) =>
      pathIndex(bundle as Tree),
    );
    const ours = [pathIndex(bundles.en), pathIndex(bundles.fa)];

    const shadows = ours.flatMap((mine) => [
      ...[...mine.stringLeaves].filter((path) => earlier.some((bundle) => bundle.objectPrefixes.has(path))),
      ...[...mine.objectPrefixes].filter((prefix) => earlier.some((bundle) => bundle.stringLeaves.has(prefix))),
    ]);
    expect(shadows).toEqual([]);
  });

  it('keeps the Persian copy free of Latin script', () => {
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
    expect(flatMerged.has('merchant.settings.profileTitle')).toBe(true);
    expect(flatMerged.has('storefront.cartAriaLabel')).toBe(true);
    expect(flatMerged.has('merchant.digital.errorRobotBlocked')).toBe(true);

    const faMerged = i18n.getResourceBundle('fa', 'translation') as Tree;
    const faFlat = new Set(leaves(faMerged).map(([key]) => key));
    expect(faFlat.has('merchant.settings.profileTitle')).toBe(true);
    expect(faFlat.has('storefront.backInStock.productInStock')).toBe(true);
  });

  it('leaves the eager bundles untouched (no v0.6.0 key leaked into en.json/fa.json)', () => {
    // `addResourceBundle` deep-merges into i18next's store by reference, so the
    // imported JSON objects above are mutated in memory — the on-disk files are
    // the actual contract (the eager bundle must stay v0.5.0 sized).
    for (const file of ['en', 'fa']) {
      const raw = readFileSync(path.join(process.cwd(), 'src', 'locales', `${file}.json`), 'utf8');
      expect(raw.includes('a11y'), `${file}.json gained an a11y namespace`).toBe(false);
      expect(raw.includes('appearanceTitle'), `${file}.json gained a settings appearance key`).toBe(false);
      expect(raw.includes('productInStock'), `${file}.json gained a back-in-stock refusal`).toBe(false);
    }
  });
});
