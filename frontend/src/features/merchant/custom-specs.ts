/**
 * Free-form product specification contract (the `other-products` leaf only).
 *
 * A6 — the editor's row components carry a UI-only `uiId` so React keys survive
 * reorder/remove. `customSpecsPayload` is the single wire boundary: it emits
 * exactly `{ title, value }` rows, trimmed, never the client identity.
 */
export interface CustomSpecRow {
  title: string;
  value: string;
}

export interface CustomSpecDraftRow extends CustomSpecRow {
  uiId: string;
}

export const CUSTOM_SPECS_MAX_ROWS = 20;
export const CUSTOM_SPEC_TITLE_MAX = 80;
export const CUSTOM_SPEC_VALUE_MAX = 500;

let customSpecSequence = 0;

/** Non-persisted client identity for one editor row. */
export function newCustomSpecRowId(): string {
  customSpecSequence += 1;
  return `custom-spec-row-${customSpecSequence}`;
}

export function createCustomSpecDraftRow(row: Partial<CustomSpecRow> = {}): CustomSpecDraftRow {
  return {
    uiId: newCustomSpecRowId(),
    title: row.title ?? '',
    value: row.value ?? '',
  };
}

export function customSpecDraftRows(rows: readonly CustomSpecRow[]): CustomSpecDraftRow[] {
  return rows.map((row) => createCustomSpecDraftRow(row));
}

export function customSpecsPayload(rows: readonly CustomSpecRow[]): CustomSpecRow[] {
  return rows.map((row) => ({ title: row.title.trim(), value: row.value.trim() }));
}

export function customSpecsValid(rows: readonly CustomSpecRow[]): boolean {
  if (rows.length > CUSTOM_SPECS_MAX_ROWS) return false;
  const titles = new Set<string>();
  for (const row of rows) {
    const title = row.title.trim();
    const value = row.value.trim();
    if (!title || title.length > CUSTOM_SPEC_TITLE_MAX) return false;
    if (!value || value.length > CUSTOM_SPEC_VALUE_MAX) return false;
    const key = title.toLowerCase();
    if (titles.has(key)) return false;
    titles.add(key);
  }
  return true;
}
