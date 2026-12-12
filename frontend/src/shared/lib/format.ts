const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const E164_PHONE_REGEX = /^\+[1-9]\d{6,14}$/;
const TELEGRAM_USERNAME_REGEX = /^[a-zA-Z][a-zA-Z0-9_]{3,31}$/;

/**
 * Converts OpenAPI 3.1 numeric union values (`number | string`) emitted by ASP.NET Core
 * System.Text.Json schemas into a safe finite number.
 */
export function toNumber(value: number | string | null | undefined, fallback = 0): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : fallback;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(toLatinDigits(value));
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

export function toLatinDigits(raw: string): string {
  let out = '';
  for (const ch of raw) {
    const faIndex = PERSIAN_DIGITS.indexOf(ch);
    if (faIndex >= 0) {
      out += String(faIndex);
      continue;
    }
    const arIndex = ARABIC_DIGITS.indexOf(ch);
    if (arIndex >= 0) {
      out += String(arIndex);
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * v0.3.0-b3 F8 — the ONE grouping rule for the whole app.
 *
 * Digits are grouped in threes from the right with the **ASCII comma** in both
 * locales, while the digit shapes stay locale-native (`fa` → Persian digits,
 * `en` → Latin). `Intl` for `fa-IR` writes the Arabic thousands separator
 * (U+066C) and the Arabic decimal separator (U+066B), so both are rewritten
 * after formatting; `en-US` already writes `,`/`.`.
 *
 * The same pass drops the leading LEFT-TO-RIGHT MARK and maps the locale minus
 * sign (U+2212) to the ASCII hyphen, so a negative amount reads identically in
 * both locales. Callers that need an ungrouped number pass `useGrouping: false`
 * (order codes, zero-padded counters) and keep their exact previous output.
 */
export function formatGroupedNumber(
  numeric: number,
  language: string,
  options?: Intl.NumberFormatOptions,
): string {
  const locale = language.startsWith('fa') ? 'fa-IR' : 'en-US';
  return new Intl.NumberFormat(locale, options)
    .format(numeric)
    .replace(/[\u066C\u060C]/g, ',')
    .replace(/\u066B/g, '.')
    .replace(/\u2212/g, '-')
    .replace(/\u200e/g, '');
}

export function formatNumber(
  value: number | string | null | undefined,
  language: string,
  options?: Intl.NumberFormatOptions,
): string {
  return formatGroupedNumber(toNumber(value), language, options);
}

/**
 * Formats a human-friendly sequential order number (e.g. `۱۰۰۱` / `1001`) without
 * thousands separators, falling back to an 8-character uppercase GUID prefix.
 */
export function formatOrderCode(
  orderId: string,
  orderNumber: number | string | null | undefined,
  language: string,
): string {
  const num = toNumber(orderNumber, 0);
  if (num > 0) {
    return formatNumber(num, language, { useGrouping: false });
  }
  return orderId.slice(0, 8).toUpperCase();
}

/**
 * v0.3.0-a2 §3.1 — the four wire codes keep their API/DB/snapshot meaning; these
 * are the only display labels. An unknown code falls back to itself.
 */
const CURRENCY_LABELS: Record<string, { fa: string; en: string }> = {
  IRT: { fa: 'تومان', en: 'Toman' },
  IRR: { fa: 'ریال', en: 'Rial' },
  USD: { fa: 'دلار', en: 'Dollar' },
  EUR: { fa: 'یورو', en: 'Euro' },
};

export function getCurrencyUnit(currency: string, language: string): string {
  const code = (currency || 'IRT').toUpperCase();
  const labels = CURRENCY_LABELS[code];
  return labels ? (language.startsWith('fa') ? labels.fa : labels.en) : code;
}

export function formatMoney(
  amount: number | string,
  currency: string,
  language: string,
): string {
  const numeric = toNumber(amount);
  const code = (currency || 'IRT').toUpperCase();
  const isFa = language.startsWith('fa');
  const isZeroDecimal = code === 'IRT' || code === 'IRR';

  // The label is the only currency token in visible text: no Intl `currency`
  // style (its `$`/`€` symbols) and never the raw wire code.
  const formatted = formatGroupedNumber(numeric, language, {
    minimumFractionDigits: isZeroDecimal ? 0 : 2,
    maximumFractionDigits: isZeroDecimal ? 0 : 2,
  });
  return `${formatted} ${getCurrencyUnit(code, isFa ? 'fa' : 'en')}`;
}

/**
 * ADR-0002 §3.1 — `Order.Currency` is a snapshot taken at order creation, so a legacy
 * `IRR` order keeps its stored number after the shop switches to `IRT`. Labelling
 * that number with the shop unit without converting would be a 10x error, so the one
 * fixed ratio of `CurrencyConverter` (1 IRR = 0.1 IRT) is applied before formatting:
 * rial is divided by ten to read in toman, toman is multiplied by ten to read in rial.
 * Rounded to the whole unit on the absolute value (sign preserved). Any other
 * mismatch (USD/EUR) has no rate, so the snapshot label is kept unchanged.
 */
export function formatOrderMoney(
  amount: number | string,
  orderCurrency: string,
  shopCurrency: string,
  language: string,
): string {
  const orderCode = (orderCurrency || 'IRT').toUpperCase();
  const shopCode = (shopCurrency || 'IRT').toUpperCase();

  if (orderCode === shopCode) {
    return formatMoney(amount, shopCode, language);
  }

  const numeric = toNumber(amount);
  const sign = numeric < 0 ? -1 : 1;

  if (orderCode === 'IRR' && shopCode === 'IRT') {
    return formatMoney(sign * Math.round(Math.abs(numeric) / 10), 'IRT', language);
  }
  if (orderCode === 'IRT' && shopCode === 'IRR') {
    return formatMoney(sign * Math.round(Math.abs(numeric) * 10), 'IRR', language);
  }

  return formatMoney(numeric, orderCode, language);
}

export function formatDate(isoDate: string, language: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) {
    return isoDate;
  }
  const locale = language.startsWith('fa') ? 'fa-IR-u-ca-persian' : 'en-US';
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(date);
}

export function formatDateTime(isoDate: string, language: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) {
    return isoDate;
  }
  const locale = language.startsWith('fa') ? 'fa-IR-u-ca-persian' : 'en-US';
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatCardNumberDisplay(raw: string | null | undefined): string {
  if (!raw) {
    return '';
  }
  const digits = toLatinDigits(raw).replace(/\D/g, '');
  if (digits.length === 16) {
    return `${digits.slice(0, 4)}-${digits.slice(4, 8)}-${digits.slice(8, 12)}-${digits.slice(12, 16)}`;
  }
  return raw.trim();
}

export function formatRemainingTime(
  expiresAtIso: string,
  nowMs: number,
  language: string,
): { expired: boolean; text: string } {
  const targetMs = new Date(expiresAtIso).getTime();
  if (Number.isNaN(targetMs)) {
    return { expired: true, text: '00:00' };
  }
  const diffSeconds = Math.floor((targetMs - nowMs) / 1000);
  if (diffSeconds <= 0) {
    return { expired: true, text: language.startsWith('fa') ? '۰۰:۰۰' : '00:00' };
  }

  const hours = Math.floor(diffSeconds / 3600);
  const minutes = Math.floor((diffSeconds % 3600) / 60);
  const seconds = diffSeconds % 60;
  const pad = (n: number) =>
    formatNumber(n, language, { minimumIntegerDigits: 2, useGrouping: false });

  const text =
    hours > 0 ? `${pad(hours)}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
  return { expired: false, text };
}

export function computeEffectiveShippingCost(
  method: {
    price: number | string;
    freeAboveAmount?: number | string | null;
    isPayAtDestination: boolean;
  },
  subtotal: number,
): number {
  if (method.isPayAtDestination) {
    return 0;
  }
  if (method.freeAboveAmount !== null && method.freeAboveAmount !== undefined) {
    const threshold = toNumber(method.freeAboveAmount, -1);
    if (threshold >= 0 && subtotal >= threshold) {
      return 0;
    }
  }
  return toNumber(method.price, 0);
}

/**
 * Normalises local Iranian phone numbers (e.g. `09121234567`, `۰۹۱۲...`, `0098912...`)
 * into canonical E.164 format (`+989121234567`) while keeping other international numbers intact.
 */
export function normalizePhoneToE164(raw: string): string {
  const latin = toLatinDigits(raw).trim();
  if (!latin) {
    return '';
  }

  const compact = latin.replace(/[\s\-().]/g, '');
  if (compact.startsWith('00')) {
    return `+${compact.slice(2)}`;
  }
  if (/^09\d{9}$/.test(compact)) {
    return `+98${compact.slice(1)}`;
  }
  if (/^9\d{9}$/.test(compact)) {
    return `+98${compact}`;
  }
  if (/^989\d{9}$/.test(compact)) {
    return `+${compact}`;
  }
  return compact;
}

export function isValidOptionalPhone(raw: string): boolean {
  const normalized = normalizePhoneToE164(raw);
  if (!normalized) {
    return true;
  }
  return E164_PHONE_REGEX.test(normalized);
}

/**
 * v0.5.0 — the checkout phone is mandatory and must be a routable Iranian mobile, so
 * `+98` followed by exactly ten digits whose first digit is `9` (`+989xxxxxxxxx`) is the
 * only accepted canonical shape. `normalizePhoneToE164` stays deliberately permissive
 * (a merchant's support line or a customer's saved number may be foreign); this predicate
 * is the strict gate layered on top for the surfaces that need it.
 */
export function isValidIranianMobile(raw: string): boolean {
  return /^\+989\d{9}$/.test(normalizePhoneToE164(raw));
}

export function normalizeTelegramUsername(raw: string): string {
  return raw.trim().replace(/^@+/, '');
}

export function isValidOptionalTelegramUsername(raw: string): boolean {
  const normalized = normalizeTelegramUsername(raw);
  if (!normalized) {
    return true;
  }
  return TELEGRAM_USERNAME_REGEX.test(normalized);
}

export function buildTelegramChatUrl(
  username: string | null | undefined,
  telegramUserId: number | string,
): string {
  const clean = username ? normalizeTelegramUsername(username) : '';
  if (clean) {
    return `https://t.me/${encodeURIComponent(clean)}`;
  }
  return `tg://user?id=${encodeURIComponent(String(telegramUserId))}`;
}
