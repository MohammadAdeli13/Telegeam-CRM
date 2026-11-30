export type CurrencyCode = 'IRT' | 'IRR' | 'USD' | 'EUR';
export type ConversionMode = 'AutoFixedRatio' | 'CustomExchangeRate' | 'KeepRawNumbers';

export const CURRENCY_CODES: readonly CurrencyCode[] = ['IRT', 'IRR', 'USD', 'EUR'];

export const CONVERSION_MODES: readonly ConversionMode[] = [
  'AutoFixedRatio',
  'CustomExchangeRate',
  'KeepRawNumbers',
];

/** ADR-0002 §3.2: the fixed 10:1 ratio only exists between IRR and IRT. */
export function isAutoFixedRatioPair(from: string, to: string): boolean {
  return (from === 'IRR' && to === 'IRT') || (from === 'IRT' && to === 'IRR');
}

export function isModeAllowed(from: string, to: string, mode: ConversionMode): boolean {
  if (mode === 'AutoFixedRatio') {
    return isAutoFixedRatioPair(from, to);
  }
  if (mode === 'CustomExchangeRate') {
    return !isAutoFixedRatioPair(from, to);
  }
  return true;
}

export function defaultModeForPair(from: string, to: string): ConversionMode {
  return isAutoFixedRatioPair(from, to) ? 'AutoFixedRatio' : 'CustomExchangeRate';
}
