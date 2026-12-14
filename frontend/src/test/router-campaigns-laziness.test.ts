import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * v0.6.0 F2b §11.1 — the campaigns page must stay out of the entry chunk, and the
 * merchant bottom nav must stay five tabs deep.
 *
 * A behavioural test cannot prove either: the page could be statically imported and
 * still pass every UI assertion while quietly costing the entry bundle ~10 kB, and
 * a sixth tab would only be noticed by a human. These are structural checks on the
 * two source files that own those decisions.
 */
const APP_DIR = path.resolve(__dirname, '..', 'app');
const ROUTER = fs.readFileSync(path.join(APP_DIR, 'router.tsx'), 'utf8');
const LAYOUT = fs.readFileSync(
  path.resolve(__dirname, '..', 'features', 'merchant', 'MerchantLayout.tsx'),
  'utf8',
);

const MODULE = '@/features/merchant/MerchantCampaignsPage';

describe('campaigns route laziness', () => {
  it('never imports the page module statically', () => {
    expect(ROUTER).not.toMatch(new RegExp(`import\\s+[^;]*from\\s+'${MODULE}'`));
    expect(ROUTER).not.toMatch(/import\s*\{\s*MerchantCampaignsPage\s*\}/);
  });

  it('wraps the page in a lazy factory that uses a dynamic import', () => {
    expect(ROUTER).toMatch(
      /const\s+MerchantCampaignsPage\s*=\s*lazy\(\s*\(\)\s*=>\s*import\('@\/features\/merchant\/MerchantCampaignsPage'\)/,
    );
    expect(ROUTER).toMatch(/path:\s*'campaigns'/);
    expect(ROUTER).toMatch(/<MerchantCampaignsPage\s*\/>/);
  });

  it('leaves the five-tab shell alone: no campaigns tab, no lost tab', () => {
    // The page is reached from the customers page, never from the bar.
    expect(LAYOUT).not.toMatch(/\/merchant\/campaigns/);

    const navStart = LAYOUT.indexOf('const NAV_GROUPS');
    const navEnd = LAYOUT.indexOf('];', navStart);
    const nav = LAYOUT.slice(navStart, navEnd);
    const destinations = nav.match(/to: '\/merchant\/[a-z-]+'/g) ?? [];
    // Dashboard, products, orders, customers, settings — still exactly five.
    // (`DASHBOARD_ITEM` is a separate const with `to: '/merchant'`, so the scan
    // only sees the four literal entries plus whatever `NAV_GROUPS` spells out.)
    expect(destinations).toEqual([
      "to: '/merchant/products'",
      "to: '/merchant/orders'",
      "to: '/merchant/customers'",
      "to: '/merchant/settings'",
    ]);
    expect(LAYOUT).toMatch(/items: \[DASHBOARD_ITEM\]/);
  });
});
