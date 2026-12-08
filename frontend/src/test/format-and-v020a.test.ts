import { describe, expect, it } from 'vitest';
import {
  buildTelegramChatUrl,
  formatGroupedNumber,
  formatMoney,
  formatNumber,
  formatOrderCode,
  formatOrderMoney,
  isValidOptionalPhone,
  isValidOptionalTelegramUsername,
  normalizePhoneToE164,
  normalizeTelegramUsername,
} from '@/shared/lib/format';

describe('v0.2.0-a formatting, currency (IRT/IRR), phone & Telegram chat helpers', () => {
  it('formats Persian Toman and Rial with number first and Persian digits', () => {
    expect(formatMoney(150000, 'IRT', 'fa')).toBe('۱۵۰,۰۰۰ تومان');
    expect(formatMoney(150000, 'IRR', 'fa')).toBe('۱۵۰,۰۰۰ ریال');
    expect(formatMoney(150000, 'IRT', 'en')).toBe('150,000 Toman');
    expect(formatMoney(49.5, 'USD', 'en')).toBe('49.50 Dollar');
  });

  it('formats numbers cleanly in Persian and English', () => {
    expect(formatNumber(25, 'fa')).toBe('۲۵');
    expect(formatNumber(25, 'en')).toBe('25');
  });

  it('normalizes local Iranian mobile numbers and Persian digits to E.164', () => {
    expect(normalizePhoneToE164('09121234567')).toBe('+989121234567');
    expect(normalizePhoneToE164('۰۹۱۲-۱۲۳-۴۵۶۷')).toBe('+989121234567');
    expect(normalizePhoneToE164('00989121234567')).toBe('+989121234567');
    expect(normalizePhoneToE164('+989121234567')).toBe('+989121234567');

    expect(isValidOptionalPhone('')).toBe(true);
    expect(isValidOptionalPhone('09121234567')).toBe(true);
    expect(isValidOptionalPhone('۰۹۱۲۱۲۳۴۵۶۷')).toBe(true);
    expect(isValidOptionalPhone('123')).toBe(false);
  });

  it('normalizes Telegram usernames and builds direct chat URLs', () => {
    expect(normalizeTelegramUsername('@sara_shop')).toBe('sara_shop');
    expect(isValidOptionalTelegramUsername('@sara_shop')).toBe(true);
    expect(isValidOptionalTelegramUsername('123bad')).toBe(false);

    expect(buildTelegramChatUrl('@sara_shop', 700001)).toBe('https://t.me/sara_shop');
    expect(buildTelegramChatUrl(null, 700001)).toBe('tg://user?id=700001');
  });
});

describe('formatOrderMoney — ADR-0002 order currency snapshot', () => {
  it('is identity when the snapshot and the shop currency agree', () => {
    expect(formatOrderMoney(250_000, 'IRT', 'IRT', 'fa')).toBe(formatMoney(250_000, 'IRT', 'fa'));
    expect(formatOrderMoney(250_000, 'IRT', 'IRT', 'en')).toBe('250,000 Toman');
    expect(formatOrderMoney(9_000_000, 'IRR', 'IRR', 'en')).toBe('9,000,000 Rial');
  });

  it('converts a legacy IRR snapshot into the shop toman unit (1 IRR = 0.1 IRT)', () => {
    expect(formatOrderMoney(250_000, 'IRR', 'IRT', 'fa')).toBe('۲۵,۰۰۰ تومان');
    expect(formatOrderMoney(250_000, 'IRR', 'IRT', 'en')).toBe(formatMoney(25_000, 'IRT', 'en'));
    expect(formatOrderMoney(250_000, 'IRR', 'IRT', 'en')).toBe('25,000 Toman');
  });

  it('converts a toman snapshot up to rial when the shop reads in IRR', () => {
    expect(formatOrderMoney(250_000, 'IRT', 'IRR', 'fa')).toBe('۲,۵۰۰,۰۰۰ ریال');
    expect(formatOrderMoney(250_000, 'IRT', 'IRR', 'en')).toBe('2,500,000 Rial');
  });

  it('rounds to the whole unit and keeps the sign of the amount', () => {
    expect(formatOrderMoney(1_235, 'IRR', 'IRT', 'en')).toBe('124 Toman');
    expect(formatOrderMoney(-1_235, 'IRR', 'IRT', 'en')).toBe('-124 Toman');
  });

  it('keeps the snapshot label when no fixed rate exists (USD in an IRT shop)', () => {
    expect(formatOrderMoney(49.5, 'USD', 'IRT', 'en')).toBe('49.50 Dollar');
    expect(formatOrderMoney(49.5, 'USD', 'IRT', 'en')).toBe(formatMoney(49.5, 'USD', 'en'));
    expect(formatOrderMoney(49.5, 'USD', 'IRT', 'en')).not.toBe(formatMoney(49.5, 'IRT', 'en'));
  });
});

/**
 * v0.3.0-b3 F8 — one grouping rule: the ASCII comma groups in threes from the
 * right in BOTH locales, and only the digit shapes follow the language. `Intl`'s
 * Arabic separators (U+066C grouping / U+066B decimal) never reach the UI.
 */
describe('thousands separator (F8)', () => {
  it('groups 1,000 / 1,250,000 / 0 identically in fa and en', () => {
    expect(formatNumber(1000, 'fa')).toBe('۱,۰۰۰');
    expect(formatNumber(1000, 'en')).toBe('1,000');
    expect(formatNumber(1_250_000, 'fa')).toBe('۱,۲۵۰,۰۰۰');
    expect(formatNumber(1_250_000, 'en')).toBe('1,250,000');
    expect(formatNumber(0, 'fa')).toBe('۰');
    expect(formatNumber(0, 'en')).toBe('0');
    expect(formatMoney(1_250_000, 'IRT', 'fa')).toBe('۱,۲۵۰,۰۰۰ تومان');
    expect(formatMoney(1_250_000, 'IRT', 'en')).toBe('1,250,000 Toman');
  });

  it('never emits the Arabic thousands or decimal separator', () => {
    for (const value of [0, 1, 999, 1000, 12_345, 1_250_000, -1500]) {
      for (const language of ['fa', 'en']) {
        const formatted = formatGroupedNumber(value, language);
        expect(formatted).not.toContain('\u066C');
        expect(formatted).not.toContain('\u066B');
      }
    }
    expect(formatGroupedNumber(1500, 'fa')).toBe('۱,۵۰۰');
  });

  it('keeps USD/EUR decimals with a dot in both locales', () => {
    expect(formatMoney(49.5, 'USD', 'fa')).toBe('۴۹.۵۰ دلار');
    expect(formatMoney(49.5, 'USD', 'en')).toBe('49.50 Dollar');
    expect(formatMoney(1250.75, 'EUR', 'fa')).toBe('۱,۲۵۰.۷۵ یورو');
    expect(formatMoney(1250.75, 'EUR', 'en')).toBe('1,250.75 Euro');
  });

  it('groups a negative amount and keeps one sign shape per locale', () => {
    expect(formatNumber(-1_235, 'en')).toBe('-1,235');
    expect(formatNumber(-1_235, 'fa')).toBe('-۱,۲۳۵');
    expect(formatMoney(-1_250_000, 'IRT', 'fa')).toBe('-۱,۲۵۰,۰۰۰ تومان');
    expect(formatMoney(-49.5, 'USD', 'en')).toBe('-49.50 Dollar');
  });

  it('leaves ungrouped callers ungrouped (order codes, padded counters)', () => {
    expect(formatOrderCode('abcdef1234567890', 1001, 'fa')).toBe('۱۰۰۱');
    expect(formatOrderCode('abcdef1234567890', 1001, 'en')).toBe('1001');
    // `useGrouping: false` is the contract for a sequential counter, not a money run.
    expect(formatNumber(1001, 'fa', { useGrouping: false })).toBe('۱۰۰۱');
    expect(formatNumber(1001, 'en', { useGrouping: false })).toBe('1001');
  });
});
