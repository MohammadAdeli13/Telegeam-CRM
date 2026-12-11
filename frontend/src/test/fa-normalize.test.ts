import { describe, expect, it } from 'vitest';

import { normalizePersian, searchMatches } from '@/shared/lib/fa-normalize';

/**
 * v0.3.5-a F1-2 — Persian search folding.
 *
 * Every picker in the wave compares a user's keystrokes against dataset names, and the
 * same shape is typed with different code points (Arabic `ي`/`ك` vs Persian `ی`/`ک`),
 * with or without ZWNJ, and with Persian or ASCII digits. Folding both sides is what
 * makes «كرج» find «کرج».
 */
describe('normalizePersian', () => {
  it('folds the Arabic letter forms onto their Persian counterparts', () => {
    expect(normalizePersian('كرج')).toBe('کرج');
    expect(normalizePersian('كرمانشاه')).toBe(normalizePersian('کرمانشاه'));
    expect(normalizePersian('علي')).toBe('علی');
    expect(normalizePersian('مصطفي')).toBe('مصطفی');
    expect(normalizePersian('ىزد')).toBe('یزد');
  });

  it('collapses hamza carriers, teh marbuta and alef variants', () => {
    expect(normalizePersian('آباد')).toBe('اباد');
    expect(normalizePersian('أحمد')).toBe(normalizePersian('احمد'));
    expect(normalizePersian('إسلام')).toBe(normalizePersian('اسلام'));
    expect(normalizePersian('مدرسة')).toBe(normalizePersian('مدرسه'));
  });

  it('drops ZWNJ, ZWJ and tatweel and squeezes whitespace', () => {
    expect(normalizePersian('می‌آباد')).toBe('میاباد');
    expect(normalizePersian('می\u200cآباد')).toBe('میاباد');
    expect(normalizePersian('می\u200dآباد')).toBe('میاباد');
    expect(normalizePersian('كرـج')).toBe('کرج');
    expect(normalizePersian('  شهر   ری  ')).toBe('شهر ری');
    expect(normalizePersian('شهر\tری')).toBe('شهر ری');
  });

  it('folds Persian and Arabic-Indic digits to ASCII and lowercases Latin', () => {
    expect(normalizePersian('۱۲۳۴۵٦٧٨٩٠')).toBe('1234567890');
    expect(normalizePersian('Region 7')).toBe('region 7');
  });

  it('is stable and returns an empty string for an empty input', () => {
    expect(normalizePersian('')).toBe('');
    const once = normalizePersian('كرج  ');
    expect(normalizePersian(once)).toBe(once);
  });
});

describe('searchMatches', () => {
  it('matches across the Arabic/Persian spelling difference in both directions', () => {
    // The requirement's own example: searching «كرج» must find «کرج».
    expect(searchMatches(['کرج'], 'كرج')).toBe(true);
    expect(searchMatches(['كرج'], 'کرج')).toBe(true);
  });

  it('matches a ZWNJ spelling against the plain one', () => {
    expect(searchMatches(['میاندوآب'], 'می‌اندوآب')).toBe(true);
    expect(searchMatches(['می‌اندوآب'], 'میاندوآب')).toBe(true);
  });

  it('requires every query token to appear, in any order', () => {
    expect(searchMatches(['شهر ری'], 'ری شهر')).toBe(true);
    expect(searchMatches(['شهر ری'], 'شهر قم')).toBe(false);
  });

  it('searches the label together with its hint (province of a county)', () => {
    expect(searchMatches(['شیراز', 'فارس'], 'شیراز')).toBe(true);
    expect(searchMatches(['شیراز', 'فارس'], 'فارس')).toBe(true);
    expect(searchMatches(['شیراز', 'فارس'], 'تهران')).toBe(false);
  });

  it('treats an empty or whitespace-only query as "match everything"', () => {
    expect(searchMatches(['کرج'], '')).toBe(true);
    expect(searchMatches(['کرج'], '   ')).toBe(true);
  });

  it('supports Persian digits typed by a numeric keyboard', () => {
    expect(searchMatches(['منطقه ۱۲'], '۱۲')).toBe(true);
    expect(searchMatches(['منطقه ۱۲'], '12')).toBe(true);
  });
});
