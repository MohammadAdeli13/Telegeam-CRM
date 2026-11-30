import { describe, expect, it } from 'vitest';
import fa from '@/locales/fa.json';

// Rule C-1: Persian technical nouns
const BANNED_TECHNICAL_NOUNS = ['جادوگر', 'اسلاگ', 'توکن', 'پیلود', 'آدرس کوتاه'];

// Rule C-2: Latin technical noise
// Regex for C-2: [^A-Za-z0-9_] boundary, word, [^A-Za-z0-9_] boundary
const BANNED_LATIN_TECHNICAL_NOISE = [
  'E.164', 'JSON', 'Base64', 'initData', 'localStorage', 'undefined', 'null', 'NaN', '[object Object]'
];

function checkLatinNoise(value: string): string | null {
  for (const banned of BANNED_LATIN_TECHNICAL_NOISE) {
    // Escape regex characters in banned string
    const escaped = banned.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(^|[^A-Za-z0-9_])${escaped}([^A-Za-z0-9_]|$)`, 'i');
    if (regex.test(value)) {
      return `Banned technical term found: "${banned}"`;
    }
  }
  return null;
}

// Rule C-3: Exact-equality after trim against raw statuses
const BANNED_STATUSES = [
  'Pending', 'Confirmed', 'Preparing', 'Shipped', 'Delivered', 'Cancelled', 
  'MerchantOwner', 'MerchantStaff', 'Customer', 'System', 'None', 
  'PayOnDelivery', 'CardToCard', 'AwaitingReceipt', 'Verified', 'Rejected'
];

function checkStatusEquality(value: string): string | null {
  if (BANNED_STATUSES.includes(value.trim())) {
    return `Banned raw status found: "${value.trim()}"`;
  }
  return null;
}

function audit(obj: Record<string, unknown>, path = ''): string[] {
  const errors: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    const fullPath = path ? `${path}.${key}` : key;
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      errors.push(...audit(value as Record<string, unknown>, fullPath));
    } else if (typeof value === 'string') {
      // C-4: Balanced {{ }}
      const open = (value.match(/\{\{/g) || []).length;
      const close = (value.match(/\}\}/g) || []).length;
      if (open !== close) {
        errors.push(`${fullPath}: Unbalanced interpolation {{ }}`);
      }
      // C-4: No empty value
      if (value.trim() === '') {
        errors.push(`${fullPath}: Empty value`);
      }
      // C-4: No leading/trailing whitespace
      if (value !== value.trim()) {
        errors.push(`${fullPath}: Leading or trailing whitespace`);
      }
      
      // C-1
      for (const banned of BANNED_TECHNICAL_NOUNS) {
        if (value.includes(banned)) {
          errors.push(`${fullPath}: Banned Persian technical noun "${banned}"`);
        }
      }
      
      // C-2
      const latinError = checkLatinNoise(value);
      if (latinError) errors.push(`${fullPath}: ${latinError}`);
      
      // C-3
      const statusError = checkStatusEquality(value);
      if (statusError) errors.push(`${fullPath}: ${statusError}`);
    }
  }
  return errors;
}

describe('UX-05: fa.json copy audit', () => {
  it('passes all C-1 to C-4 rules', () => {
    const errors = audit(fa as Record<string, unknown>);
    expect(errors, `Audit failed with errors:\n${errors.join('\n')}`).toEqual([]);
  });

  it('catches planted violations', () => {
    const planted = {
      test: {
        bad1: "جادوگر",
        bad2: "این یک متغیر initData است",
        bad3: " Pending ",
        bad4: "Pending",
        bad5: "سلام {{ جهان",
        bad6: " ",
        ok: "وضعیت پرداخت: تأییدشده"
      }
    };
    const errors = audit(planted);
    expect(errors).toContain('test.bad1: Banned Persian technical noun "جادوگر"');
    expect(errors).toContain('test.bad2: Banned technical term found: "initData"');
    expect(errors).toContain('test.bad3: Leading or trailing whitespace');
    expect(errors).toContain('test.bad4: Banned raw status found: "Pending"');
    expect(errors).toContain('test.bad5: Unbalanced interpolation {{ }}');
    expect(errors).toContain('test.bad6: Empty value');
    expect(errors).not.toContain('test.ok: Banned raw status found: "وضعیت پرداخت: تأییدشده"');
  });
});
