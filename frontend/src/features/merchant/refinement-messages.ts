import en from '@/locales/en.json';
import fa from '@/locales/fa.json';

export type RefinementLanguage = 'fa' | 'en';

export type RefinementMessageKey = keyof typeof fa.merchant.refinements;

// Preserve the legacy key-first API; all copy comes from the i18n resources.
export const refinementMessages = Object.fromEntries(
  (Object.keys(fa.merchant.refinements) as RefinementMessageKey[]).map((key) => [
    key,
    { fa: fa.merchant.refinements[key], en: en.merchant.refinements[key] },
  ]),
) as { readonly [Key in RefinementMessageKey]: Readonly<Record<RefinementLanguage, string>> };

export function refinementMessage(key: RefinementMessageKey, language: string, values?: Record<string, string | number>): string {
  const lang: RefinementLanguage = language.toLowerCase().startsWith('fa') ? 'fa' : 'en';
  return Object.entries(values ?? {}).reduce<string>(
    (message, [name, value]) => message.replaceAll(`{{${name}}}`, String(value)),
    refinementMessages[key][lang],
  );
}
