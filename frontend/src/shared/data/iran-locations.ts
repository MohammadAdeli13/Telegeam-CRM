import { useEffect, useState } from 'react';

import { normalizePersian } from '@/shared/lib/fa-normalize';

/** A province option: `id` is the DST province id, `slug` is derived from the name. */
export interface IranProvince {
  readonly id: number;
  readonly name: string;
  readonly slug: string;
}

/** A city/county option, always carrying its province so "show all" can disambiguate. */
export interface IranCounty {
  readonly name: string;
  readonly slug: string;
  readonly provinceId: number;
  readonly provinceName: string;
}

export interface IranLocations {
  /** 31 provinces, ascending id. */
  readonly provinces: readonly IranProvince[];
  /** All 484 counties, alphabetical, for the "show all" list when no province is chosen. */
  readonly counties: readonly IranCounty[];
  /** Counties of one province (dataset order = source order); `null` returns every county. */
  countiesOf(provinceId: number | null): readonly IranCounty[];
  findProvince(name: string | null | undefined): IranProvince | undefined;
  findCounty(name: string | null | undefined, provinceId?: number | null): IranCounty | undefined;
}

export interface IranLocationsState {
  readonly status: 'loading' | 'ready' | 'error';
  readonly locations: IranLocations | null;
}

type ProvinceRow = readonly [number, string];

const EMPTY: readonly IranCounty[] = [];

function slugify(name: string): string {
  return name.split(/\s+/).join('-');
}

function buildLocations(
  provinceRows: readonly ProvinceRow[],
  countiesByProvince: Readonly<Record<number, readonly string[]>>,
): IranLocations {
  const provinces: IranProvince[] = [];
  const provincesByName = new Map<string, IranProvince>();
  const countiesByProvinceId = new Map<number, IranCounty[]>();
  const countiesByName = new Map<string, IranCounty[]>();
  const allCounties: IranCounty[] = [];

  for (const [id, name] of provinceRows) {
    const province: IranProvince = { id, name, slug: slugify(name) };
    provinces.push(province);
    provincesByName.set(normalizePersian(name), province);
  }

  for (const province of provinces) {
    const list: IranCounty[] = [];
    for (const name of countiesByProvince[province.id] ?? []) {
      const county: IranCounty = {
        name,
        slug: slugify(name),
        provinceId: province.id,
        provinceName: province.name,
      };
      list.push(county);
      allCounties.push(county);

      const key = normalizePersian(name);
      const bucket = countiesByName.get(key);
      if (bucket) {
        bucket.push(county);
      } else {
        countiesByName.set(key, [county]);
      }
    }
    countiesByProvinceId.set(province.id, list);
  }

  allCounties.sort((a, b) => a.name.localeCompare(b.name, 'fa'));

  return {
    provinces,
    counties: allCounties,
    countiesOf(provinceId) {
      if (provinceId === null) {
        return allCounties;
      }
      return countiesByProvinceId.get(provinceId) ?? EMPTY;
    },
    findProvince(name) {
      const key = normalizePersian(name ?? '');
      return key ? provincesByName.get(key) : undefined;
    },
    findCounty(name, provinceId) {
      const key = normalizePersian(name ?? '');
      if (!key) {
        return undefined;
      }
      const bucket = countiesByName.get(key);
      if (!bucket) {
        return undefined;
      }
      if (provinceId === undefined || provinceId === null) {
        return bucket[0];
      }
      return bucket.find((county) => county.provinceId === provinceId);
    },
  };
}

let pending: Promise<IranLocations> | null = null;

/**
 * Loads the province/county table on demand.
 *
 * The ~10 KB table lives in `iran-locations.dataset.ts` and is pulled in with a dynamic
 * import so it never reaches the entry chunk or any eagerly-loaded route (ADR-0015 §5).
 * The promise is cached, so opening the address sheet ten times fetches the chunk once;
 * a failed chunk load clears the cache to allow a retry on the next open.
 */
export function loadIranLocations(): Promise<IranLocations> {
  pending ??= import('./iran-locations.dataset')
    .then(({ PROVINCES, COUNTIES }) => buildLocations(PROVINCES, COUNTIES))
    .catch((error: unknown) => {
      pending = null;
      throw error;
    });
  return pending;
}

/** React binding for {@link loadIranLocations}; both location pickers share one chunk load. */
export function useIranLocations(): IranLocationsState {
  const [state, setState] = useState<IranLocationsState>({ status: 'loading', locations: null });

  useEffect(() => {
    let active = true;
    loadIranLocations().then(
      (locations) => {
        if (active) {
          setState({ status: 'ready', locations });
        }
      },
      () => {
        if (active) {
          setState({ status: 'error', locations: null });
        }
      },
    );
    return () => {
      active = false;
    };
  }, []);

  return state;
}
