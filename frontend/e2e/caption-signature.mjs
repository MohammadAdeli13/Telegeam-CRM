// The single JavaScript mirror of the server's channel-caption fingerprint.
//
// WHY THIS FILE EXISTS
// --------------------
// `frontend/e2e/v040.mjs` proves §4.4 by recomputing the caption hash the API stores and comparing it
// with the one the channel body would produce. That comparison is only meaningful while the mirror and
// the server agree, so the mirror must never be copy-pasted into a second spec — the first drift
// (v0.4.1 added `FormatVersion`, per-row spec fields and the CTA to the recipe) turned `runV040` red
// and silently skipped every suite wired after it. Import this module instead of re-deriving.
//
// WHAT IT MIRRORS (backend/src/TelegramCrm.Application/Merchant/)
// --------------------------------------------------------------
//   ChannelPostCaption.cs
//     :589-642  Signature(ProductCaptionInput input, string title, string description)
//               — the field list and its order: FormatVersion, title, price, compare-at, sold-out,
//                 then `key` + value for every spec row, then description, then the CTA.
//     :334-337  SpecValue(ProductSpecificationDto row, bool rightToLeft) — options joined, else value.
//     :106      FormatVersion = 4 (v0.8.2 — numeric-entity escape fix)
//     :115      _signatureSeparator = U+001F
//     :133-134  title/description are collapsed to one line before they reach Signature (see below).
//   ChannelCaptionMarkup.cs
//     :130-157  CollapseToSingleLine(string? value) — whitespace runs become one space, trimmed.
//   ChannelPublishCaption.cs
//     :66-67    Hash(string caption) — lowercase hex SHA-256 of the UTF-8 bytes.
//     :70-74    IsSoldOut(Product product) — product.Stock <= 0.
//   ChannelCaptionLabels.cs
//     :27-47    Persian / English copy, including SoldOutLabel and CallToAction.
//   MerchantShareService.cs
//     :39       DeepLinkLabel = the Persian CTA of ChannelCaptionLabels.Persian.
//
// If any of those change, change this file in the same commit; `runV040` is the assertion that catches
// the drift (it compares the delivered hash with the hash recomputed here, not with a stored constant).
// Verified against the live stack on 2026-12-15: for the v040 fixture (title «محصول کانالی کاوش»,
// price 250000 IRT, stock 0, no compare-at, no specs, no description) the server stored
// 40312b71c386c02d65cc6d25cb2150d3c91dd324c49d49be853a8bb44ebb769d and this module reproduces it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

/** ChannelPostCaption.cs:97 — bump together with the server or every post looks stale. */
export const CAPTION_FORMAT_VERSION = 4;

/** ChannelPostCaption.cs:106 — ASCII unit separator; it cannot occur in merchant text. */
export const SIGNATURE_SEPARATOR = '\u001f';

/** ChannelCaptionLabels.cs:27-47 — the copy a caption is built from, keyed by shop language. */
export const CAPTION_LABELS = {
  fa: {
    specificationsHeading: 'مشخصات',
    descriptionHeading: 'توضیحات',
    priceHeading: 'قیمت',
    compareAtHeading: 'قیمت پیشین',
    soldOutLabel: 'ناموجود',
    callToAction: 'مشاهده و خرید محصول', // MerchantShareService.DeepLinkLabel (:39)
    isRightToLeft: true,
  },
  en: {
    specificationsHeading: 'Specifications',
    descriptionHeading: 'Description',
    priceHeading: 'Price',
    compareAtHeading: 'Previous price',
    soldOutLabel: 'Sold out',
    callToAction: 'View and buy product',
    isRightToLeft: false,
  },
};

/** ChannelCaptionLabels.For(bool isPersian). */
export function captionLabels(isPersian = true) {
  return isPersian ? CAPTION_LABELS.fa : CAPTION_LABELS.en;
}

/** .NET `char.IsWhiteSpace` without the U+FEFF that JS `\s` also matches. */
function isWhiteSpace(character) {
  return character !== '\uFEFF' && /\s/u.test(character);
}

/** ChannelCaptionMarkup.cs:130-157 — whitespace runs collapse to one space and the ends are trimmed. */
export function collapseToSingleLine(value) {
  if (!value) {
    return '';
  }

  let collapsed = '';
  let pendingSpace = false;
  for (const character of value) {
    if (isWhiteSpace(character)) {
      pendingSpace = collapsed.length > 0;
      continue;
    }

    if (pendingSpace) {
      collapsed += ' ';
      pendingSpace = false;
    }

    collapsed += character;
  }

  return collapsed;
}

/** ChannelPostCaption.cs:267-270 — the option list when there is one, otherwise the single value. */
export function specValue(row, { rightToLeft = true } = {}) {
  const values = Array.isArray(row.values) ? row.values : null;
  return values && values.length > 0 ? values.join(rightToLeft ? '، ' : ', ') : (row.value ?? '');
}

/**
 * ChannelPostCaption.cs:483-510 — the exact string the server hashes, as a lowercase hex SHA-256.
 *
 * @param {object} caption
 * @param {string} caption.title            `input.Title`; collapsed here exactly like the server does.
 * @param {string} [caption.priceLabel]     `input.PriceLabel`; the localised selling price, or ''.
 * @param {string} [caption.compareAtLabel] `input.CompareAtLabel`; the localised strike-through price, or ''.
 * @param {boolean} [caption.isSoldOut]     `ChannelPublishCaption.IsSoldOut`, i.e. `stock <= 0`.
 * @param {Array<{key: string, value?: string, values?: string[]}>} [caption.specifications] The rows in
 *   the order the caption renders them (the effective category template, not the request order).
 * @param {string} [caption.description]    `input.Description`; collapsed here exactly like the server does.
 * @param {boolean} [caption.isPersian]     The shop's default language is `fa` (→ Persian labels).
 * @param {number} [caption.formatVersion]  Override only when testing an older server on purpose.
 */
export function captionSignature({
  title,
  priceLabel,
  compareAtLabel,
  isSoldOut = false,
  specifications = [],
  description = '',
  isPersian = true,
  labels: explicitLabels,
  formatVersion = CAPTION_FORMAT_VERSION,
} = {}) {
  const labels = explicitLabels ?? captionLabels(isPersian);
  return hashFields(
    signatureFields({
      title,
      priceLabel,
      compareAtLabel,
      soldOutLabel: isSoldOut ? labels.soldOutLabel : '', // ChannelPostCaption.cs:492
      specifications,
      description,
      ctaLabel: labels.callToAction,
      rightToLeft: labels.isRightToLeft,
      formatVersion,
    }),
  );
}

/**
 * ChannelPostCaption.cs:483-510 — the field list, in the exact order the server hashes it, before hashing.
 * Exported so the golden vectors and the live path cannot diverge in field order.
 */
export function signatureFields({
  title,
  priceLabel,
  compareAtLabel,
  soldOutLabel,
  specifications = [],
  description = '',
  ctaLabel,
  rightToLeft = true,
  formatVersion = CAPTION_FORMAT_VERSION,
} = {}) {
  const fields = [
    String(formatVersion),
    collapseToSingleLine(title),
    priceLabel ?? '',
    compareAtLabel ?? '',
    soldOutLabel ?? '',
  ];

  for (const row of specifications ?? []) {
    if (!row) {
      continue; // ChannelPostCaption.cs:497-500
    }

    fields.push(row.key ?? '');
    fields.push(specValue(row, { rightToLeft }));
  }

  fields.push(collapseToSingleLine(description));
  fields.push(ctaLabel ?? '');
  return fields;
}

/** ChannelPublishCaption.cs:66-67 — Convert.ToHexStringLower(SHA256.HashData(UTF8(joined))). */
function hashFields(fields) {
  return crypto.createHash('sha256').update(fields.join(SIGNATURE_SEPARATOR), 'utf8').digest('hex');
}

/**
 * The committed golden, `frontend/e2e/caption-signature.vectors.json` — the same file
 * `backend/tests/TelegramCrm.UnitTests/Merchant/ChannelCaptionSignatureVectorsTests.cs` reads. The C# test
 * recomputes every `expectedSignature` with the live `ChannelPostCaption.Signature`, so a hash that only this
 * mirror agrees with is a red gate, not a stale copy.
 */
export function loadSignatureVectors() {
  const file = new URL('./caption-signature.vectors.json', import.meta.url);
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(parsed.vectors) || parsed.vectors.length === 0) {
    throw new Error(`${file.pathname} must contain a non-empty "vectors" array.`);
  }

  return parsed.vectors;
}

/** Recomputes one golden vector's signature from its full content model. */
export function signatureVectorHash(vector) {
  return hashFields(
    signatureFields({
      title: vector.title,
      priceLabel: vector.priceLabel,
      compareAtLabel: vector.compareAtLabel,
      // The vector carries the shop's sold-out copy; only an actual sold-out post hashes it (ChannelPostCaption.cs:492).
      soldOutLabel: vector.isSoldOut ? vector.soldOutLabel : '',
      specifications: vector.specifications ?? [],
      description: vector.description,
      ctaLabel: vector.ctaLabel,
      rightToLeft: vector.rightToLeft ?? true,
      formatVersion: vector.formatVersion,
    }),
  );
}

// Standalone: `node frontend/e2e/caption-signature.mjs` verifies every golden vector against this mirror, so a
// JS-side drift is a one-command red gate even before the backend test runs.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const vectors = loadSignatureVectors();
  const failures = vectors.filter((vector) => signatureVectorHash(vector) !== vector.expectedSignature);

  for (const vector of vectors) {
    const hash = signatureVectorHash(vector);
    const verdict = hash === vector.expectedSignature ? 'PASS' : 'FAIL';
    console.log(`${verdict} ${vector.id.padEnd(32)} ${hash}`);
  }

  if (failures.length > 0) {
    console.error(
      `${failures.length}/${vectors.length} golden vector(s) disagree with this mirror: ` +
        failures.map((vector) => `${vector.id} (expected ${vector.expectedSignature})`).join(', '),
    );
    process.exitCode = 1;
  } else {
    console.log(`${vectors.length}/${vectors.length} golden vectors match the JavaScript mirror.`);
  }
}

