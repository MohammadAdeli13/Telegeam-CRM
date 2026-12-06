import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { shopProfileQueryKey } from '@/features/merchant/shop-query';

/**
 * Wave 10 review fix (M1) — the receipt summary reads the seller's card number from the
 * same `GET /merchant/shop` document the settings page writes. When the two surfaces used
 * different cache keys, a successful `PATCH /merchant/shop` left the receipt reader showing
 * the previous card — a stale number on a money surface, with the suite fully green.
 *
 * The fix is structural (one exported key builder used by both readers), so this test guards
 * the structure: the key shape, and the fact that neither surface hand-rolls the tuple again.
 */
describe('merchant shop-profile query key (Wave 10 M1)', () => {
  const merchantDir = path.resolve(__dirname, '..', 'features', 'merchant');
  const readers = ['MerchantSettingsPage.tsx', 'ReceiptReviewPanel.tsx'] as const;

  it('is the tuple the settings PATCH invalidates', () => {
    expect(shopProfileQueryKey('shop-1')).toEqual(['merchant', 'shop-1', 'shop-profile']);
    // A tenant switch must produce a different identity, never a shared stale entry.
    expect(shopProfileQueryKey('shop-2')).not.toEqual(shopProfileQueryKey('shop-1'));
  });

  it.each(readers)('%s consumes the shared builder instead of a literal key', (file) => {
    const source = readFileSync(path.join(merchantDir, file), 'utf8');

    expect(source).toContain("from './shop-query'");
    expect(source).toContain('shopProfileQueryKey(tenantKey)');
    // The literal tuple is banned here: that is exactly how the two readers drifted apart.
    expect(source).not.toContain("['merchant', tenantKey, 'shop-profile']");
  });
});
