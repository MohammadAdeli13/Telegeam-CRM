export interface CustomSpecRow { title: string; value: string; }
export const CUSTOM_SPECS_MAX_ROWS = 20;
export const CUSTOM_SPEC_TITLE_MAX = 80;
export const CUSTOM_SPEC_VALUE_MAX = 500;

/** Trimmed payload for the API; the parent gates with customSpecsValid first. */
export function customSpecsPayload(rows: readonly CustomSpecRow[]): CustomSpecRow[] {
  return rows.map((row) => ({ title: row.title.trim(), value: row.value.trim() }));
}

/** True when every row is complete, within bounds and has a case-insensitive unique title. */
export function customSpecsValid(rows: readonly CustomSpecRow[]): boolean {
  if (rows.length > CUSTOM_SPECS_MAX_ROWS) return false;
  const seen = new Set<string>();
  for (const row of rows) {
    const title = row.title.trim();
    const value = row.value.trim();
    if (!title || !value) return false;
    if (title.length > CUSTOM_SPEC_TITLE_MAX || value.length > CUSTOM_SPEC_VALUE_MAX) return false;
    const key = title.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}
