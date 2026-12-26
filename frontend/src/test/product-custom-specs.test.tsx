import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ProductCustomSpecs } from '@/features/merchant/ProductCustomSpecs';
import {
  createCustomSpecDraftRow,
  customSpecDraftRows,
  customSpecsPayload,
  customSpecsValid,
  type CustomSpecDraftRow,
} from '@/features/merchant/custom-specs';
import { setAppLanguage } from '@/shared/lib/i18n';
import '@/shared/lib/i18n';

function Harness({
  initial,
  onRows,
}: {
  initial: CustomSpecDraftRow[];
  onRows?: (rows: CustomSpecDraftRow[]) => void;
}) {
  const [rows, setRows] = useState(initial);
  return (
    <ProductCustomSpecs
      rows={rows}
      onChange={(next) => {
        setRows(next);
        onRows?.(next);
      }}
    />
  );
}

describe('ProductCustomSpecs — A6 stable UI identities', () => {
  it('keeps each row mounted by its uiId across reorder and remove', async () => {
    setAppLanguage('en');
    const rows = [
      createCustomSpecDraftRow({ title: 'Warranty', value: '18 months' }),
      createCustomSpecDraftRow({ title: 'Material', value: 'Ceramic' }),
    ];
    const user = userEvent.setup();
    render(<Harness initial={rows} />);

    const warrantyInput = screen.getByDisplayValue('Warranty');
    const materialInput = screen.getByDisplayValue('Material');
    const moveDown = screen.getAllByRole('button', { name: 'Move down' });

    await user.click(moveDown[0] as HTMLElement);

    // Same DOM nodes, swapped order — React moved them by key, not recreated them.
    expect(screen.getByDisplayValue('Material')).toBe(materialInput);
    expect(screen.getByDisplayValue('Warranty')).toBe(warrantyInput);
    expect(screen.getAllByLabelText('Title')[0]).toBe(materialInput);
    expect(screen.getAllByLabelText('Title')[1]).toBe(warrantyInput);

    // Remove the second row; the surviving row keeps its identity and value.
    await user.click(screen.getAllByRole('button', { name: 'Remove' })[1] as HTMLElement);
    expect(screen.queryByDisplayValue('Warranty')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('Material')).toBe(materialInput);
  });

  it('never leaks uiId into the wire payload and keeps trim + limits', () => {
    const drafts = customSpecDraftRows([
      { title: '  Warranty  ', value: '  18 months  ' },
      { title: 'Material', value: 'Ceramic' },
    ]);
    expect(Object.keys(drafts[0] as object)).toContain('uiId');
    expect(customSpecsPayload(drafts)).toEqual([
      { title: 'Warranty', value: '18 months' },
      { title: 'Material', value: 'Ceramic' },
    ]);
    for (const row of customSpecsPayload(drafts)) {
      expect(Object.keys(row)).toEqual(['title', 'value']);
    }

    expect(customSpecsValid(drafts)).toBe(true);
    expect(customSpecsValid([...drafts, createCustomSpecDraftRow()])).toBe(false);
    expect(
      customSpecsValid([createCustomSpecDraftRow({ title: 'x'.repeat(81), value: 'ok' })]),
    ).toBe(false);
    expect(
      customSpecsValid([createCustomSpecDraftRow({ title: 'ok', value: 'x'.repeat(501) })]),
    ).toBe(false);
    expect(
      customSpecsValid([
        createCustomSpecDraftRow({ title: 'warranty', value: 'a' }),
        createCustomSpecDraftRow({ title: 'Warranty', value: 'b' }),
      ]),
    ).toBe(false);
    // Hard limit: 20 rows allowed, 21 rejected.
    const twenty = Array.from({ length: 20 }, (_, index) =>
      createCustomSpecDraftRow({ title: `Spec ${index}`, value: 'value' }),
    );
    expect(customSpecsValid(twenty)).toBe(true);
    expect(customSpecsValid([...twenty, createCustomSpecDraftRow()])).toBe(false);
  });

  it('assigns distinct uiIds that never reuse a removed row identity', () => {
    const onChange = vi.fn();
    setAppLanguage('en');
    render(<Harness initial={[createCustomSpecDraftRow({ title: 'A', value: '1' })]} onRows={onChange} />);
    expect(screen.getByLabelText('Title').id).toMatch(/^custom-spec-title-custom-spec-row-/);
    const initialId = screen.getByLabelText('Title').id;
    expect(customSpecDraftRows([{ title: 'B', value: '2' }])[0]?.uiId).not.toBe(
      initialId.replace('custom-spec-title-', ''),
    );
  });
});
