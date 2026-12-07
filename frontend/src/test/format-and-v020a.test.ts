import { describe, expect, it } from 'vitest';
import {
  buildTelegramChatUrl,
  formatMoney,
  formatNumber,
  formatOrderMoney,
  isValidOptionalPhone,
  isValidOptionalTelegramUsername,
  normalizePhoneToE164,
  normalizeTelegramUsername,
} from '@/shared/lib/format';

describe('v0.2.0-a formatting, currency (IRT/IRR), phone & Telegram chat helpers', () => {
  it('formats Persian Toman and Rial with number first and Persian digits', () => {
    expect(formatMoney(150000, 'IRT', 'fa')).toBe('۱۵۰٬۰۰۰ تومان');
    expect(formatMoney(150000, 'IRR', 'fa')).toBe('۱۵۰٬۰۰۰ ریال');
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
    expect(formatOrderMoney(250_000, 'IRR', 'IRT', 'fa')).toBe('۲۵٬۰۰۰ تومان');
    expect(formatOrderMoney(250_000, 'IRR', 'IRT', 'en')).toBe(formatMoney(25_000, 'IRT', 'en'));
    expect(formatOrderMoney(250_000, 'IRR', 'IRT', 'en')).toBe('25,000 Toman');
  });

  it('converts a toman snapshot up to rial when the shop reads in IRR', () => {
    expect(formatOrderMoney(250_000, 'IRT', 'IRR', 'fa')).toBe('۲٬۵۰۰٬۰۰۰ ریال');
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
