import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { groupMoneyValue, normalizeMoneyRaw } from '@/shared/lib/money';
import { MoneyInput } from '@/shared/ui/money-input';

/**
 * v0.3.0-b3 F8 — `MoneyInput` groups for the eye and emits the RAW number.
 *
 * Every case asserts both halves: what the merchant sees (grouped, locale-free
 * digits so the value stays copy-pasteable) and what the form/API receives
 * (digits only, no separator, one `.` for a decimal currency).
 */
function Harness({
  initial = '',
  currency = 'IRT',
  max,
}: {
  initial?: string;
  currency?: string;
  max?: number;
}) {
  const [value, setValue] = useState(initial);
  return (
    <div>
      <MoneyInput aria-label="Amount" value={value} onChange={setValue} currency={currency} max={max} />
      <output data-testid="raw">{value}</output>
    </div>
  );
}

const amountInput = () => screen.getByLabelText('Amount') as HTMLInputElement;
const rawValue = () => screen.getByTestId('raw').textContent ?? '';

describe('MoneyInput', () => {
  it('groups live while typing and emits the raw number', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.type(amountInput(), '1250000');

    expect(amountInput()).toHaveValue('1,250,000');
    expect(rawValue()).toBe('1250000');
    // A text field, decimal keypad, LTR digits — never `type="number"`.
    expect(amountInput()).toHaveAttribute('type', 'text');
    expect(amountInput()).toHaveAttribute('inputmode', 'decimal');
    expect(amountInput()).toHaveAttribute('dir', 'ltr');
    expect(amountInput()).toHaveAttribute('autocomplete', 'off');
  });

  it('accepts Persian digits and normalises them to a Latin grouped value', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.type(amountInput(), '۱۲۵۰۰۰۰');

    expect(amountInput()).toHaveValue('1,250,000');
    expect(rawValue()).toBe('1250000');
  });

  it('keeps the caret after the typed digit (no jump to the end)', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = amountInput();

    await user.type(input, '1250000');
    expect(input.value).toBe('1,250,000');

    // Insert in the middle: the caret must stay behind the new digit, not snap.
    input.setSelectionRange(1, 1);
    await user.type(input, '9', { skipClick: true });

    expect(input.value).toBe('19,250,000');
    expect(rawValue()).toBe('19250000');
    expect(input.selectionStart).toBe(2);
  });

  it('deletes the digit in front when backspacing over a grouping comma', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = amountInput();

    await user.type(input, '1250000');
    // Caret directly after the first grouping comma.
    input.setSelectionRange(2, 2);
    await user.type(input, '{Backspace}', { skipClick: true });

    expect(input.value).toBe('250,000');
    expect(rawValue()).toBe('250000');
    expect(input.selectionStart).toBe(0);
  });

  it('accepts a pasted value that already carries commas', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = amountInput();

    await user.click(input);
    await user.paste('1,234,567');

    expect(input.value).toBe('1,234,567');
    expect(rawValue()).toBe('1234567');
  });

  it('drops the decimal separator for IRT/IRR (integers only)', async () => {
    const user = userEvent.setup();
    render(<Harness currency="IRR" />);

    await user.type(amountInput(), '12.5');

    expect(amountInput()).toHaveValue('125');
    expect(rawValue()).toBe('125');
  });

  it('keeps at most two decimals for USD/EUR', async () => {
    const user = userEvent.setup();
    render(<Harness currency="USD" />);

    await user.type(amountInput(), '1250.755');

    expect(amountInput()).toHaveValue('1,250.75');
    expect(rawValue()).toBe('1250.75');
  });

  it('shows an incoming raw value grouped and never sends the grouped string', async () => {
    render(<Harness initial="1250000" />);

    expect(amountInput()).toHaveValue('1,250,000');
    expect(rawValue()).toBe('1250000');
  });

  it('clamps the amount to max', async () => {
    const user = userEvent.setup();
    render(<Harness max={5000} />);

    await user.type(amountInput(), '6000');

    expect(amountInput()).toHaveValue('5,000');
    expect(rawValue()).toBe('5000');
  });
});

describe('money normalisation helpers', () => {
  it('normalises digits, separators and stray characters', () => {
    expect(normalizeMoneyRaw('۱٬۲۵۰٬۰۰۰', false)).toBe('1250000');
    expect(normalizeMoneyRaw('1,250,000', false)).toBe('1250000');
    expect(normalizeMoneyRaw(' 12a3 ', false)).toBe('123');
    expect(normalizeMoneyRaw('007', false)).toBe('7');
    expect(normalizeMoneyRaw('0', false)).toBe('0');
    expect(normalizeMoneyRaw('', false)).toBe('');
    expect(normalizeMoneyRaw('12.345', false)).toBe('12345');
    expect(normalizeMoneyRaw('12.345', true)).toBe('12.34');
    expect(normalizeMoneyRaw('12\u066B5', true)).toBe('12.5');
    expect(normalizeMoneyRaw('12.5.6', true)).toBe('12.56');
  });

  it('groups in threes and keeps a trailing decimal point', () => {
    expect(groupMoneyValue('1250000')).toBe('1,250,000');
    expect(groupMoneyValue('1000')).toBe('1,000');
    expect(groupMoneyValue('0')).toBe('0');
    expect(groupMoneyValue('')).toBe('');
    expect(groupMoneyValue('49.50')).toBe('49.50');
    expect(groupMoneyValue('1250.')).toBe('1,250.');
  });
});
