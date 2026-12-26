import { describe, expect, it } from 'vitest';
import en from '@/locales/en.json';
import fa from '@/locales/fa.json';
import v030cEn from '@/locales/v030c.en.json';
import v030cFa from '@/locales/v030c.fa.json';
import v035aEn from '@/locales/v035a.en.json';
import v035aFa from '@/locales/v035a.fa.json';

/**
 * v0.3.0-c and v0.3.5-a split their copy out of the entry chunk
 * (`locales/v030c.*.json` merged by `shared/lib/i18n-v030c`, `locales/v035a.*.json` by
 * `shared/lib/i18n-v035a`), so the copy contract is checked over the merged tree —
 * exactly what i18next serves once the surface loads.
 */
function deepMerge(base: Record<string, unknown>, extra: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    const current = out[key];
    out[key] =
      value && typeof value === 'object' && !Array.isArray(value) && current && typeof current === 'object' && !Array.isArray(current)
        ? deepMerge(current as Record<string, unknown>, value as Record<string, unknown>)
        : value;
  }
  return out;
}

function leaves(value: unknown, prefix = ''): Array<[string, string]> {
  if (typeof value === 'string') return [[prefix, value]];
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`Expected a translation string or object at ${prefix}`);
  }
  return Object.entries(value).flatMap(([key, child]) =>
    leaves(child, prefix ? `${prefix}.${key}` : key),
  );
}

function interpolationSlots(value: string): string[] {
  return [...value.matchAll(/{{\s*([^{}]+?)\s*}}/g)].map((match) => match[1] ?? '').sort();
}

interface LocaleBundle {
  readonly file: string;
  readonly tree: Record<string, unknown>;
}

/**
 * Flattens one bundle into two disjoint path sets: the paths i18next returns a *string*
 * for, and the paths it returns an *object* for. A path in both sets — across two
 * bundles — is a shadowing bug: the merged resource makes `t('that.path')` hand an
 * object to React instead of copy, and every leaf underneath the loser silently
 * disappears from the merged tree.
 */
function pathIndex(tree: Record<string, unknown>): { stringLeaves: Set<string>; objectPrefixes: Set<string> } {
  const stringLeaves = new Set<string>();
  const objectPrefixes = new Set<string>();
  const walk = (value: Record<string, unknown>, prefix: string): void => {
    for (const [key, child] of Object.entries(value)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (typeof child === 'string') {
        stringLeaves.add(path);
        continue;
      }
      if (!child || typeof child !== 'object' || Array.isArray(child)) {
        throw new TypeError(`Expected a translation string or object at ${path}`);
      }
      objectPrefixes.add(path);
      walk(child as Record<string, unknown>, path);
    }
  };
  walk(tree, '');
  return { stringLeaves, objectPrefixes };
}

function shadowingCollisions(bundles: readonly LocaleBundle[]): string[] {
  const indexed = bundles.map((bundle) => ({ file: bundle.file, ...pathIndex(bundle.tree) }));
  const collisions: string[] = [];
  for (const leafOwner of indexed) {
    for (const prefixOwner of indexed) {
      if (leafOwner.file === prefixOwner.file) continue;
      for (const path of leafOwner.stringLeaves) {
        if (prefixOwner.objectPrefixes.has(path)) {
          collisions.push(`${path} — string leaf in ${leafOwner.file}, object prefix in ${prefixOwner.file}`);
        }
      }
    }
  }
  return collisions.sort();
}

const BASE_TREE_EN = en as Record<string, unknown>;
const BASE_TREE_FA = fa as Record<string, unknown>;
const V030C_TREE_EN = v030cEn as Record<string, unknown>;
const V030C_TREE_FA = v030cFa as Record<string, unknown>;
const V035A_TREE_EN = v035aEn as Record<string, unknown>;
const V035A_TREE_FA = v035aFa as Record<string, unknown>;

describe('v0.3.0-b7 locale copy contract', () => {
  const english = new Map(leaves(deepMerge(deepMerge(BASE_TREE_EN, V030C_TREE_EN), V035A_TREE_EN)));
  const persian = new Map(leaves(deepMerge(deepMerge(BASE_TREE_FA, V030C_TREE_FA), V035A_TREE_FA)));

  it('keeps every recursive leaf key in both locales', () => {
    expect([...persian.keys()].sort()).toEqual([...english.keys()].sort());
    // The merged tree is base + v0.3.0-c + v0.3.5-a and no bundle repeats a path, so the
    // arithmetic is plain addition: 922 (base, incl. the two sign-aware stock-history
    // labels) + 78 (v0.3.0-c: order filters/bulk/print,
    // coupon tag/discounted copy, five error codes, plus the v0.5.0 Jalali date field's
    // placeholder + invalid-date message) + 54 (v0.3.5-a: filter pickers, the two
    // `?format=` download actions, public-web-catalog toggle, web-mode storefront, ten
    // print-document error leaves) = 1052.
    // v0.4.1 §3 deleted 37 base / 3 / 6 / 7 / 9 leaves per language that no source file
    // can reach (retired spec-editor rows, the pre-wave single download button, the
    // shortened web-mode banner) and added the two `?format=` actions plus their two 422
    // sentences to the lazy bundle (57 → 60 before the sweep, 54 after it).
    // The total is pinned so a one-sided edit in any of the three files still fails here.
    // +2 base leaves: sign-aware manual stock-history labels (increase/decrease).
    // +4 base leaves: v0.7.0 variant problem codes reachable outside the lazy panel
    // (`errors.variant_required`, `variant_stock_managed`, `variant_in_use`,
    // `last_active_variant`) — they must live here because `problemMessage` resolves
    // allow-listed codes on the entry chunk. 1054 → 1059 (+ `variant_limit_exceeded`).
    // +9 base leaves v0.8.0 RBAC: the four error codes the staff surfaces can render
    // (`errors.permission_denied`, `not_a_tenant_member`, `cannot_modify_owner`,
    // `invitation_limit_reached` — all allow-listed in `PROBLEM_CODE_KEYS`), the two
    // `merchant.noAccess.*` sentences of the in-shell no-permission panel, and the three
    // `merchant.settings.staff.*` labels of the tenth settings section. The invitation
    // tokens' own copy does NOT live here: it ships in the lazy overlay `v080-staff.*`.
    // The prior 1069 merged leaves include v0.8.1 D5 `merchant.dashboard.urgentReviewCount`;
    // +1 base leaf: `errors.staff_access_expired` stays eager because AuthPage and
    // RequirePermission render it before lazy staff copy is loaded. The v0.9.0
    // code-pool stock message is owned by lazy `variants.stockManagedByCodePool`.
    // +9 eager `errors.<code>` leaves shared by both base locales: 1070 → 1079.
    // +10 base leaves v0.11.0 PR-2 global-taxonomy cutover: the shared leaf picker
    // (`taxonomy.choose`, `change`, `search`, `noResults`, `loadingAttributes`,
    // `customValuePlaceholder`) and the seller's custom-specification editor
    // (`merchant.products.customSpecs.*`) render eagerly on the catalogue page and
    // must ship in both base locales: 1079 → 1089.
    // +17 v0.11.0 §6.3/§5.4: the 15 new `errors.<code>` entries (global-category,
    // custom-value, structured-value and custom-specification codes) plus the two
    // PDP keys (`storefront.pdp.variantAxisLabel`, `storefront.customSpecsTitle`):
    // 1089 → 1106.
    // +2 reorder labels for the custom-specification editor (`moveRowUp`/`moveRowDown`).
    // −58 §7.2 deprecated legacy category/spec keys (`merchant.catalog.*`, 0
    // references in `src`/`e2e`): 1106 → 1048.
    // +2 base leaves v0.11.0 PR-3: `errors.discount_category_empty` (A4) and
    // `errors.global_category_required` (A7) are allow-listed and must resolve
    // eagerly on the discounts/catalogue pages: 1050 → 1052.
    // +3 base leaves audit S5-01: the previously-missing `app.saving`,
    // `common.loading` and `common.retry` aliases that eager call sites already
    // referenced (raw keys rendered before): 1052 → 1055.
    expect(english.size).toBe(1055);
    expect(persian.size).toBe(1055);
  });

  it('pins each bundle size so a leaf can only move by editing both sides', () => {
    // v0.3.5-a's budget pass moved the eight `errors.print_document*` leaves out of the
    // base bundles (975 → 967, now 964 after the v0.5.0 item-2 removals) and into the lazy
    // bundle (49 → 57); the merged total did not move. Pinning the split as well as the
    // sum makes a future "just move it back" edit visible as a test diff instead of an
    // unexplained bundle number.
    // Base = 937 pinned leaves + eager `errors.staff_access_expired` + 9 shared
    // `errors.<code>` leaves + the 10 eager PR-2 taxonomy/custom-spec leaves
    // + 15 §6.3 error codes + 2 PDP keys + 2 custom-spec reorder labels − 58 §7.2
    // deprecated keys = 918.
    // Code-pool stock copy remains in the lazy variants bundle, not `errors.*`.
    // +3 base leaves audit S5-01 (`app.saving`, `common.loading`, `common.retry`).
    expect(leaves(BASE_TREE_EN)).toHaveLength(923);
    expect(leaves(BASE_TREE_FA)).toHaveLength(923);
    expect(leaves(V030C_TREE_EN)).toHaveLength(78);
    // `fa` is one higher on purpose: the Persian sheet's Jalali field needs its own
    // `dateHint` wording ("enter the Jalali date"), which overrides the base
    // "pick the date from the calendar" string that the English native picker keeps.
    expect(leaves(V030C_TREE_FA)).toHaveLength(78);
    expect(leaves(V035A_TREE_EN)).toHaveLength(54);
    expect(leaves(V035A_TREE_FA)).toHaveLength(54);
  });

  it('preserves interpolation names and occurrence counts for every key', () => {
    for (const [key, englishValue] of english) {
      expect(interpolationSlots(persian.get(key) ?? ''), key).toEqual(interpolationSlots(englishValue));
    }
  });

  it('retains the five frozen B6 translations in each locale', () => {
    expect(fa.orders.chatInTelegram).toBe('پیام در تلگرام');
    expect(fa.storefront.checkout.cardStepsTitle).toBe('سه مرحله پرداخت کارت‌به‌کارت');
    expect(fa.storefront.checkout.cardStep1).toBe('شماره کارت را کپی کنید و مبلغ دقیق را واریز کنید');
    expect(fa.storefront.checkout.cardStep2).toBe('تصویر فیش واریزی را پیوست کنید');
    expect(fa.storefront.checkout.cardStep3).toBe('سفارش را ثبت نهایی کنید');
    expect(en.orders.chatInTelegram).toBe('Message in Telegram');
    expect(en.storefront.checkout.cardStepsTitle).toBe('Three steps to pay card-to-card');
    expect(en.storefront.checkout.cardStep1).toBe('Copy the card number and transfer the exact amount');
    expect(en.storefront.checkout.cardStep2).toBe('Attach the transfer receipt image');
    expect(en.storefront.checkout.cardStep3).toBe('Submit the order');
  });

  it('uses concise discount and coupon copy without losing limits or slots', () => {
    expect(fa.merchant.discounts.subtitleProducts).toBe('تخفیف درصدی یا مبلغی برای یک دسته یا چند محصول انتخابی.');
    expect(fa.merchant.discounts.selectedCount).toBe('{{count}} محصول انتخاب شد');
    expect(fa.merchant.coupons.sheetHint).toBe('خریدار کد را در سبد خرید وارد می‌کند تا تخفیف خودکار از مبلغ سفارش کم شود.');
    expect(fa.merchant.coupons.minOrderHint).toBe('اگر جمع کالاهای سبد کمتر از این مبلغ باشد، کد قابل استفاده نیست.');
    expect(fa.merchant.coupons.maxDiscountLabel).toBe('بیشترین مبلغ تخفیف ({{currency}})');
  });

  it('uses consistent Persian half-spacing in order states and checkout', () => {
    expect(fa.orders.statuses).toEqual({
      Pending: 'در انتظار تأیید',
      Confirmed: 'تأییدشده',
      Preparing: 'در حال آماده‌سازی',
      Shipped: 'ارسال‌شده',
      Delivered: 'تحویل‌شده',
      Cancelled: 'لغوشده',
    });
    expect(fa.orders.stageCurrent).toBe('مرحله فعلی');
    expect(fa.storefront.notePlaceholder).toBe('نشانی، زمان تحویل یا توضیحات تکمیلی…');
    expect(fa.storefront.checkout.stepDone).toBe('تکمیل‌شده');
  });

  it('keeps channel labels and prepared-post feedback clear in both locales', () => {
    // v0.5.0 item 2 — `settingsChannelLabel` / `settingsChannelInvalid` are gone:
    // the profile section no longer carries a free-text channel field, and the
    // unified ChannelConnectionPanel owns the wording for connecting a channel.
    const refinements = fa.merchant.refinements as unknown as Record<string, string>;
    expect(refinements.settingsChannelLabel).toBeUndefined();
    expect(fa.merchant.share.channelPost).toBe('پست آماده محصول');
    expect(fa.merchant.share.copied).toBe('متن پست کپی شد');
    expect(en.merchant.share.copied).toBe('Post text copied');
  });
});

describe('v0.3.5-a print-document errors resolve from the lazy bundle', () => {
  // Moved out of the base bundles in the wave's budget pass (they were the entry-chunk
  // regression). The only surface that renders them is the lazy `OrderPrintDialog`,
  // which imports `@/shared/lib/i18n-v035a` for its side effect; if a future change moves
  // the copy back without also moving the import, `t()` hands React a raw key path.
  const LAZY_ONLY_PATHS = [
    'errors.print_document_orders_required',
    'errors.print_document_too_many_orders',
    'errors.print_document_doc_type_invalid',
    'errors.print_document_paper_size_invalid',
    'errors.print_document_lang_invalid',
    'errors.print_document_too_large',
    'errors.print_document_nothing_to_render',
    'errors.print_download_not_found',
  ] as const;

  const lookup = (tree: Record<string, unknown>, path: string): unknown =>
    path.split('.').reduce<unknown>((node, segment) => {
      if (!node || typeof node !== 'object') return undefined;
      return (node as Record<string, unknown>)[segment];
    }, tree);

  it('ships all eight paths in the v0.3.5-a bundle in both locales', () => {
    expect(LAZY_ONLY_PATHS).toHaveLength(8);
    for (const path of LAZY_ONLY_PATHS) {
      const enCopy = lookup(V035A_TREE_EN, path);
      const faCopy = lookup(V035A_TREE_FA, path);
      expect(typeof enCopy, path).toBe('string');
      expect(typeof faCopy, path).toBe('string');
      expect(enCopy as string, path).not.toBe('');
      expect(faCopy as string, path).not.toBe('');
    }
  });

  it('no longer ships them in either base bundle', () => {
    for (const path of LAZY_ONLY_PATHS) {
      expect(lookup(BASE_TREE_EN, path), `en.json still owns ${path}`).toBeUndefined();
      expect(lookup(BASE_TREE_FA, path), `fa.json still owns ${path}`).toBeUndefined();
      expect(lookup(V030C_TREE_EN, path), `v030c.en.json owns ${path}`).toBeUndefined();
      expect(lookup(V030C_TREE_FA, path), `v030c.fa.json owns ${path}`).toBeUndefined();
    }
  });

  it('keeps the merged path identical to the v0.3.5-a value (key paths did not move)', () => {
    const mergedEn = deepMerge(deepMerge(BASE_TREE_EN, V030C_TREE_EN), V035A_TREE_EN);
    const mergedFa = deepMerge(deepMerge(BASE_TREE_FA, V030C_TREE_FA), V035A_TREE_FA);
    for (const path of LAZY_ONLY_PATHS) {
      expect(lookup(mergedEn, path), path).toBe(lookup(V035A_TREE_EN, path));
      expect(lookup(mergedFa, path), path).toBe(lookup(V035A_TREE_FA, path));
    }
    // The sibling base-owned error leaves survived the move (nothing was overwritten).
    expect(lookup(mergedEn, 'errors.slug_taken')).toBe('That address is already in use.');
    expect(lookup(mergedFa, 'errors.slug_taken')).toBe('این نشانی قبلاً استفاده شده است.');
  });
});

describe('no split bundle shadows another bundle path', () => {
  const cases: ReadonlyArray<[string, LocaleBundle[]]> = [
    ['fa', [{ file: 'fa.json', tree: BASE_TREE_FA }, { file: 'v030c.fa.json', tree: V030C_TREE_FA }, { file: 'v035a.fa.json', tree: V035A_TREE_FA }]],
    ['en', [{ file: 'en.json', tree: BASE_TREE_EN }, { file: 'v030c.en.json', tree: V030C_TREE_EN }, { file: 'v035a.en.json', tree: V035A_TREE_EN }]],
  ];

  // Guard against a wave adding an object where an older bundle (or an earlier wave) already
  // ships a string: the merged tree would then make `t()` return an object, and the shadowed
  // leaf would vanish without any test noticing. Rename the new subtree instead
  // (v0.3.5-a uses `filters.*Picker.*` and `orders.print.downloadFile.*` for that reason).
  it.each(cases)('%s: no t() path is both a string leaf and an object prefix', (_lang, bundles) => {
    expect(shadowingCollisions(bundles)).toEqual([]);
  });
});
