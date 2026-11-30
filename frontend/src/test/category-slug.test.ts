import { describe, expect, it, vi } from 'vitest';
import {
  CATEGORY_SLUG_BODY_LENGTH,
  CATEGORY_SLUG_PATTERN,
  CATEGORY_SLUG_PREFIX,
  MAX_SLUG_ATTEMPTS,
  createCategoryWithGeneratedSlug,
  generateCategorySlug,
  isCategorySlugTakenError,
  type CategoryCreateBody,
} from '@/features/merchant/category-slug';

/**
 * ADR-0004 §3.5 — slug generator contract (UX-02). Rules S-1…S-4 are asserted here;
 * S-5 (the edit path resends the stored slug) and S-6 (exhaustion copy) are page
 * behaviour and live in `category-form.test.tsx`.
 */

/** Deterministic LCG so the 1000-sample sweep is reproducible on every run. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

const baseArgs = {
  name: 'قهوه',
  nameEn: 'Coffee',
  sortOrder: 3,
  isActive: true,
};

describe('category slug generator (ADR-0004 §3.5)', () => {
  it('S-1: 1000 injected samples all match ^cat-[a-z0-9]{6}$', () => {
    const random = seededRandom(20261130);
    const samples = new Set<string>();

    for (let index = 0; index < 1000; index += 1) {
      const slug = generateCategorySlug(random);
      samples.add(slug);

      expect(slug).toMatch(CATEGORY_SLUG_PATTERN);
      expect(slug.startsWith(CATEGORY_SLUG_PREFIX)).toBe(true);
      expect(slug).toHaveLength(CATEGORY_SLUG_PREFIX.length + CATEGORY_SLUG_BODY_LENGTH);
      expect(slug.slice(CATEGORY_SLUG_PREFIX.length)).toMatch(/^[a-z0-9]{6}$/);
    }

    // 36^6 bodies: a collision inside 1000 draws would be a real defect.
    expect(samples.size).toBe(1000);
  });

  it('S-1/S-2: clamps out-of-range draws instead of leaving the base36 alphabet', () => {
    expect(generateCategorySlug(() => 1)).toBe('cat-999999');
    expect(generateCategorySlug(() => -1)).toBe('cat-aaaaaa');
    expect(generateCategorySlug(() => Number.NaN)).toBe('cat-aaaaaa');
  });

  it('S-3: retries the first slug_taken and the second body differs', async () => {
    let calls = 0;
    const create = vi.fn(async (_body: CategoryCreateBody) => {
      calls += 1;
      return calls === 1 ? { code: 'slug_taken' } : {};
    });

    const result = await createCategoryWithGeneratedSlug({
      ...baseArgs,
      create,
      random: () => 0.5,
    });

    expect(result).toEqual({ slug: expect.stringMatching(CATEGORY_SLUG_PATTERN) });
    expect(create).toHaveBeenCalledTimes(2);

    const [firstCall, secondCall] = create.mock.calls;
    expect(firstCall?.[0].slug).not.toBe(secondCall?.[0].slug);
    expect(firstCall?.[0].slug).toMatch(CATEGORY_SLUG_PATTERN);
    expect(secondCall?.[0].slug).toMatch(CATEGORY_SLUG_PATTERN);
  });

  it('S-3: three slug_taken answers return exhausted after exactly 3 calls', async () => {
    let calls = 0;
    const create = vi.fn(async (_body: CategoryCreateBody) => {
      calls += 1;
      return { code: 'slug_taken' };
    });

    const result = await createCategoryWithGeneratedSlug({
      ...baseArgs,
      create,
      random: seededRandom(7),
    });

    expect(result).toEqual({ exhausted: true });
    expect(create).toHaveBeenCalledTimes(MAX_SLUG_ATTEMPTS);
    expect(calls).toBe(3);
  });

  it('S-4: never repeats a slug within one create operation', async () => {
    const create = vi.fn(async (_body: CategoryCreateBody) => ({ code: 'slug_taken' }));

    await createCategoryWithGeneratedSlug({
      ...baseArgs,
      create,
      // A constant source would repeat the same body on every attempt.
      random: () => 0,
    });

    const slugs = create.mock.calls.map(([body]) => body.slug);
    expect(slugs).toHaveLength(MAX_SLUG_ATTEMPTS);
    expect(new Set(slugs).size).toBe(MAX_SLUG_ATTEMPTS);
  });

  it('S-3: a network failure is not retried', async () => {
    const networkError = new Error('network down');
    const create = vi.fn(async (_body: CategoryCreateBody) => {
      throw networkError;
    });

    await expect(createCategoryWithGeneratedSlug({ ...baseArgs, create })).rejects.toBe(
      networkError,
    );
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('S-3: a non-slug_taken rejection propagates unchanged after one call', async () => {
    const forbidden = { code: 'forbidden_role', status: 403 };
    const create = vi.fn(async (_body: CategoryCreateBody) => {
      throw forbidden;
    });

    await expect(createCategoryWithGeneratedSlug({ ...baseArgs, create })).rejects.toBe(forbidden);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('S-3: a resolved non-slug failure is surfaced with its code, not retried', async () => {
    const create = vi.fn(async (_body: CategoryCreateBody) => ({ code: 'validation_error' }));

    await expect(createCategoryWithGeneratedSlug({ ...baseArgs, create })).rejects.toMatchObject({
      code: 'validation_error',
    });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('S-7: sends exactly one body with the generated slug and the unchanged fields', async () => {
    const create = vi.fn(async (_body: CategoryCreateBody) => ({}));

    const result = await createCategoryWithGeneratedSlug({
      ...baseArgs,
      isActive: false,
      create,
      random: () => 0.25,
    });

    expect(result).toHaveProperty('slug');
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[0]).toEqual({
      name: 'قهوه',
      nameEn: 'Coffee',
      slug: expect.stringMatching(CATEGORY_SLUG_PATTERN),
      sortOrder: 3,
      isActive: false,
    });
  });

  it('isCategorySlugTakenError matches the code only', () => {
    expect(isCategorySlugTakenError({ code: 'slug_taken' })).toBe(true);
    expect(isCategorySlugTakenError({ code: 'slug_taken', status: 409 })).toBe(true);
    expect(isCategorySlugTakenError({ code: 'forbidden_role' })).toBe(false);
    expect(isCategorySlugTakenError(new Error('slug_taken'))).toBe(false);
    expect(isCategorySlugTakenError('slug_taken')).toBe(false);
    expect(isCategorySlugTakenError(null)).toBe(false);
    expect(isCategorySlugTakenError(undefined)).toBe(false);
  });
});
