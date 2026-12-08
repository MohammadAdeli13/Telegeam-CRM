import en from '@/locales/en.json';
import fa from '@/locales/fa.json';
import type { DownloadOutcome } from '@/shared/lib/image-download';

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

/**
 * F2 — one mapping from a download outcome to its copy, shared by both QR dialogs.
 *
 * Only an explicit `downloaded` may print the success sentence; a refusal gets its
 * own neutral copy (the fallback still ran, so it was not an error), and an
 * unsupported/blocked path reports the failure copy. `null`/`pending` render
 * nothing: the verdict simply has not arrived.
 */
export function downloadOutcomeMessageKey(
  outcome: DownloadOutcome | null,
): RefinementMessageKey | null {
  switch (outcome) {
    case 'downloaded':
      return 'qrDownloaded';
    case 'refused':
      return 'qrDownloadCancelled';
    case 'unsupported':
    case 'blocked':
      return 'qrFailed';
    default:
      return null;
  }
}
