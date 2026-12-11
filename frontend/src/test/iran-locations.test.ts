import { describe, expect, it } from 'vitest';

import { loadIranLocations } from '@/shared/data/iran-locations';

/**
 * v0.3.5-a F1-1 — the Iranian province/county table.
 *
 * The table is generated from the DST dataset (31 provinces, 484 counties) and shipped
 * as a compact tuple module behind a dynamic import. These assertions protect the two
 * things the UI depends on: the shape (ids, derived slugs, county → province links) and
 * the loader contract (one chunk load, memoised, every consumer shares it).
 */
describe('loadIranLocations', () => {
  it('builds 31 provinces and 484 unique counties from the dataset', async () => {
    const locations = await loadIranLocations();

    expect(locations.provinces).toHaveLength(31);
    expect(locations.counties).toHaveLength(484);

    const uniqueNames = new Set(locations.counties.map((county) => county.name));
    expect(uniqueNames.size).toBe(locations.counties.length);
  });

  it('keeps the DST province ids contiguous and derives every slug from the name', async () => {
    const locations = await loadIranLocations();

    const ids = locations.provinces.map((province) => province.id).sort((a, b) => a - b);
    expect(ids).toEqual(Array.from({ length: 31 }, (_, index) => 100 + index));

    for (const province of locations.provinces) {
      expect(province.slug).toBe(province.name.split(/\s+/).join('-'));
    }
    for (const county of locations.counties) {
      expect(county.slug).toBe(county.name.split(/\s+/).join('-'));
    }
  });

  it('links every county to an existing province and never orphans one', async () => {
    const locations = await loadIranLocations();

    const provinceIds = new Set(locations.provinces.map((province) => province.id));
    for (const county of locations.counties) {
      expect(provinceIds.has(county.provinceId)).toBe(true);
      const province = locations.provinces.find((entry) => entry.id === county.provinceId);
      expect(county.provinceName).toBe(province?.name);
    }

    const counted = locations.provinces.reduce(
      (sum, province) => sum + locations.countiesOf(province.id).length,
      0,
    );
    expect(counted).toBe(locations.counties.length);
  });

  it('serves the counties of one province and the whole list for `null`', async () => {
    const locations = await loadIranLocations();
    const tehran = locations.findProvince('تهران');
    if (!tehran) {
      throw new Error('Tehran is missing from the dataset');
    }

    const counties = locations.countiesOf(tehran.id);
    expect(counties.length).toBeGreaterThan(0);
    expect(counties.length).toBeLessThan(200);
    expect(counties.every((county) => county.provinceId === tehran.id)).toBe(true);
    expect(counties.map((county) => county.name)).toContain('تهران');

    expect(locations.countiesOf(null)).toHaveLength(484);
  });

  it('looks up provinces and counties through the same folding as the search box', async () => {
    const locations = await loadIranLocations();

    // Arabic letter forms must find the Persian row (F1-2 is what makes this work).
    expect(locations.findProvince('کرمانشاه')?.name).toBe('کرمانشاه');
    expect(locations.findProvince('كرمانشاه')?.name).toBe('کرمانشاه');
    expect(locations.findProvince('  تهران  ')?.id).toBe(123);
    expect(locations.findProvince('')).toBeUndefined();
    expect(locations.findProvince(null)).toBeUndefined();
    expect(locations.findProvince('استان ناموجود')).toBeUndefined();

    // A county name can repeat across provinces, so the province id disambiguates.
    const province = locations.findProvince('تهران');
    if (!province) {
      throw new Error('Tehran is missing from the dataset');
    }
    expect(locations.findCounty('تهران', province.id)?.provinceId).toBe(province.id);
    expect(locations.findCounty('تهران')?.name).toBe('تهران');
    expect(locations.findCounty('شهری-ناموجود')).toBeUndefined();
  });

  it('loads the chunk once and hands every caller the same instance', async () => {
    const first = await loadIranLocations();
    const second = await loadIranLocations();
    const third = await Promise.all([loadIranLocations(), loadIranLocations()]);

    expect(second).toBe(first);
    expect(third[0]).toBe(first);
    expect(third[1]).toBe(first);
  });
});
