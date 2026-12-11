/**
 * Persian/Arabic text folding for search.
 *
 * Iranian keyboards emit both Arabic and Persian code points for the same letter
 * (`ي` U+064A vs `ی` U+06CC`, `ك` U+0643 vs `ک` U+06A9`) and users sprinkle ZWNJ
 * (U+200C), tatweel (`ـ`) and double spaces into province/city/product names. A raw
 * `String.prototype.includes` therefore misses obvious matches ("كرج" must find
 * "کرج"), so every search box in v0.3.5-a folds both sides through here first.
 *
 * Folding is intentionally lossy: it is only ever used for comparison, never for
 * storing or sending values (the address/filter bodies keep the user's exact string).
 */

const LETTER_FOLD: Readonly<Record<string, string>> = {
  // Arabic → Persian letter forms.
  'ي': 'ی',
  'ى': 'ی',
  'ك': 'ک',
  // Hamza carriers and alef variants collapse onto the bare alef/ye/we forms.
  'أ': 'ا',
  'إ': 'ا',
  'آ': 'ا',
  'ٱ': 'ا',
  'ة': 'ه',
  'ؤ': 'و',
  'ئ': 'ی',
};

const DIGIT_FOLD: Readonly<Record<string, string>> = {
  // Persian digits
  '۰': '0',
  '۱': '1',
  '۲': '2',
  '۳': '3',
  '۴': '4',
  '۵': '5',
  '۶': '6',
  '۷': '7',
  '۸': '8',
  '۹': '9',
  // Arabic-Indic digits
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
};

/**
 * Folds a user- or dataset-supplied string into its comparison form: Persian letter
 * forms, no ZWNJ/ZWJ/tatweel, ASCII digits, lowercase Latin, single spaces, trimmed.
 */
export function normalizePersian(input: string): string {
  if (!input) {
    return '';
  }

  let out = '';
  for (const char of input.normalize('NFC')) {
    const code = char.codePointAt(0) ?? 0;

    // ZWNJ (200C) joins two halves of one word in Persian (می‌اندوآب), and tatweel
    // (0640) is a pure elongation, so both are dropped: «می‌اندوآب» and «میاندوآب»
    // have to fold to the same key. Only real whitespace becomes a word boundary.
    if (code === 0x200c || code === 0x200d || code === 0x0640) {
      continue;
    }
    if (/\s/u.test(char)) {
      out += ' ';
      continue;
    }

    out += LETTER_FOLD[char] ?? DIGIT_FOLD[char] ?? char;
  }

  return out.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Token-wise search used by the comboboxes: every whitespace-separated token of
 * `query` must occur somewhere in `values` (label + optional hint), after folding.
 * An empty query matches everything.
 */
export function searchMatches(values: readonly string[], query: string): boolean {
  const tokens = normalizePersian(query).split(' ').filter(Boolean);
  if (tokens.length === 0) {
    return true;
  }

  const haystack = values.map(normalizePersian).join(' ');
  return tokens.every((token) => haystack.includes(token));
}
