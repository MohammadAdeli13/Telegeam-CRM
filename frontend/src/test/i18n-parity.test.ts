import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '@/locales/en.json';
import fa from '@/locales/fa.json';
import { refinementMessage, refinementMessages } from '@/features/merchant/refinement-messages';

function flattenKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      keys.push(...flattenKeys(value as Record<string, unknown>, full));
    } else {
      keys.push(full);
    }
  }
  return keys.sort();
}

describe('i18n locale parity', () => {
  it('has no empty translations in either locale or the compatibility adapter', () => {
    const check = (value: unknown): void => {
      if (typeof value === 'string') expect(value.trim()).not.toBe('');
      else if (value && typeof value === 'object') Object.values(value).forEach(check);
    };
    check(fa);
    check(en);
    for (const messages of Object.values(refinementMessages)) {
      expect(Object.keys(messages).sort()).toEqual(['en', 'fa']);
      check(messages);
    }
  });

  it('preserves the exact adapter locale values and interpolation behavior', () => {
    for (const [key, messages] of Object.entries(refinementMessages)) {
      expect(messages.fa).toBe(fa.merchant.refinements[key as keyof typeof fa.merchant.refinements]);
      expect(messages.en).toBe(en.merchant.refinements[key as keyof typeof en.merchant.refinements]);
    }
    expect(refinementMessage('channelSuccess', 'fa-IR', { id: 42, count: 2 })).toBe('پیام با شناسه 42 به کانال فرستاده شد؛ 2 تصویر ارسال شد.');
    expect(refinementMessage('channelSuccess', 'en-US', { id: 42, count: 2 })).toBe('Message 42 was sent to the channel; 2 images sent.');
  });

  it('preserves owner-requested Persian labels from the locale source', () => {
    const strings = JSON.stringify(fa);
    for (const label of ['تخفیف‌ها', 'QR code محصول', 'پست آماده محصول', 'ارسال به تلگرام', 'مبلغ تخفیف بیش از قیمت محصول است']) {
      expect(strings).toContain(label);
    }
    expect(fa.merchant.refinements.qrProductLabel).toBe('QR code محصول');
    // v0.5.0 item 2 — the duplicate «ارسال به کانال» button is gone, so its copy is too:
    // `ChannelPublishPanel` is the only channel surface and owns its own `channel.publish.*`
    // labels. A leftover leaf here would be an unreachable string nobody dares delete.
    expect(fa.merchant.refinements).not.toHaveProperty('shareSendChannel');
    expect(en.merchant.refinements).not.toHaveProperty('shareSendChannel');
  });
  // S5-01 — parity alone cannot catch a call-site key defined in neither
  // locale (common.loading / app.saving / common.retry rendered raw). Every
  // literal t('…') key in src must resolve in both merged bundles.
  it('resolves every literal t() key in both merged locale bundles', () => {
    const srcDir = join(process.cwd(), 'src');
    const mergedKeys = (lang: string) =>
      new Set(
        readdirSync(join(srcDir, 'locales'))
          .filter((name) => name === `${lang}.json` || name.endsWith(`.${lang}.json`))
          .flatMap((name) =>
            flattenKeys(JSON.parse(readFileSync(join(srcDir, 'locales', name), 'utf8'))),
          ),
      );
    const faKeys = mergedKeys('fa');
    const enKeys = mergedKeys('en');
    const used = new Set<string>();
    for (const entry of readdirSync(srcDir, { recursive: true }) as string[]) {
      if (!/\.(ts|tsx)$/.test(entry) || entry.startsWith('test/')) continue;
      const text = readFileSync(join(srcDir, entry), 'utf8');
      for (const match of text.matchAll(/\bt\(\s*'([A-Za-z0-9_.-]+)'/g)) {
        if (match[1]) used.add(match[1]);
      }
    }
    expect(used.size).toBeGreaterThan(1000);
    expect([...used].filter((key) => !faKeys.has(key))).toEqual([]);
    expect([...used].filter((key) => !enKeys.has(key))).toEqual([]);
  });

  it('maintains 100% key parity between fa.json and en.json', () => {
    const faKeys = flattenKeys(fa);
    const enKeys = flattenKeys(en);
    expect(faKeys).toEqual(enKeys);
    expect(faKeys.length).toBeGreaterThan(20);
  });

  // L-3 — a duplicate slug-taken string per surface drifts (three English
  // wordings for one server code before this wave). Exactly one key may carry
  // that meaning, and it is the canonical `errors.slug_taken`.
  it('carries exactly one slug-taken key per locale, and it is errors.slug_taken', () => {
    for (const [locale, keys] of [
      ['en', flattenKeys(en)],
      ['fa', flattenKeys(fa)],
    ] as const) {
      const slugTakenKeys = keys.filter((key) => /^slug_?taken$/i.test(key.split('.').at(-1) ?? ''));
      expect(slugTakenKeys, `${locale} must have one slug-taken key`).toEqual(['errors.slug_taken']);
    }
  });
});
