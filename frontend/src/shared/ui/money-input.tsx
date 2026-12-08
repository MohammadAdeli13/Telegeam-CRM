import { useLayoutEffect, useRef } from 'react';
import { cn } from '@/shared/lib/cn';
import { toLatinDigits } from '@/shared/lib/format';
import {
  groupMoneyValue,
  moneyAllowsDecimals,
  normalizeMoneyRaw,
  type MoneyInputProps,
} from '@/shared/lib/money';
import { Input } from './input';

/**
 * v0.3.0-b3 F8 — the one money field.
 *
 * `value` is the RAW numeric string the form (zod / react-hook-form) and the API
 * already speak (`"1250000"`, `"49.50"`). The field only *displays* the grouped
 * form; every keystroke calls `onChange` with the ungrouped value, so no formatted
 * string can ever travel to the server.
 *
 * Behaviour contract:
 *  - digits are grouped in threes with the ASCII comma while typing;
 *  - Persian/Arabic digits are accepted and normalised to Latin for display;
 *  - `,` and the Arabic thousands separator (`٬`) are accepted typed or pasted
 *    and never stored; everything that is not a digit is dropped;
 *  - a single `.` survives only for a decimal currency (USD/EUR, max 2 digits) —
 *    IRT/IRR stay integers;
 *  - the caret is restored by counting the digits before it, and a backspace that
 *    would only remove a grouping comma deletes the digit in front of it instead;
 *  - `max` clamps the amount (a value above the cap is replaced by the cap).
 */
function countDigits(text: string): number {
  // Counts Persian/Arabic digits too: the caret maths must not depend on the
  // digit shapes the keyboard produced.
  return toLatinDigits(text).replace(/\D/g, '').length;
}

/** Caret index that sits just after `digits` digits of `display`. */
function caretAfterDigits(display: string, digits: number): number {
  if (digits <= 0) {
    return 0;
  }
  // A typed decimal point belongs *behind* the caret: `1,250.` + `7` must become
  // `1,250.7`, not `1,2507.`.
  if (display.endsWith('.') && digits === countDigits(display)) {
    return display.length;
  }
  let seen = 0;
  for (let index = 0; index < display.length; index += 1) {
    const char = display[index] as string;
    if (char >= '0' && char <= '9') {
      seen += 1;
      if (seen === digits) {
        return index + 1;
      }
    }
  }
  return display.length;
}

export function MoneyInput({
  value,
  onChange,
  currency,
  id,
  className,
  disabled,
  max,
  ...rest
}: MoneyInputProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const allowDecimal = moneyAllowsDecimals(currency);
  const display = groupMoneyValue(value === '' ? '' : normalizeMoneyRaw(value, allowDecimal));

  // The caret survives the re-render that re-groups the value: React writes the
  // new value, then this layout effect puts the caret back where the user was.
  useLayoutEffect(() => {
    const input = inputRef.current;
    const target = pendingCaret.current;
    pendingCaret.current = null;
    if (!input || target === null) {
      return;
    }
    const caret = Math.min(target, input.value.length);
    input.setSelectionRange(caret, caret);
  }, [display]);

  const emit = (raw: string, digitsBefore: number) => {
    const nextDisplay = groupMoneyValue(raw);
    pendingCaret.current = caretAfterDigits(nextDisplay, digitsBefore);
    onChange(raw);
  };

  return (
    <Input
      {...rest}
      ref={inputRef}
      id={id}
      type="text"
      inputMode="decimal"
      dir="ltr"
      autoComplete="off"
      disabled={disabled}
      value={display}
      className={cn('text-end tabular-nums', className)}
      onChange={(event) => {
        const input = event.currentTarget;
        const caret = input.selectionStart ?? input.value.length;
        // Backspace (or Delete) that removed only a grouping comma would be undone
        // by the next grouping pass, so it removes the digit in front of the caret.
        const removedOnlySeparator =
          input.value.length < display.length &&
          countDigits(input.value) === countDigits(display) &&
          caret > 0;
        const working = removedOnlySeparator
          ? `${input.value.slice(0, caret - 1)}${input.value.slice(caret)}`
          : input.value;
        const workingCaret = removedOnlySeparator ? caret - 1 : caret;
        const digitsBefore = countDigits(working.slice(0, workingCaret));

        const rawValue = normalizeMoneyRaw(working, allowDecimal);
        const clamped = max !== undefined && rawValue !== '' && Number(rawValue) > max;
        const raw = clamped ? String(max) : rawValue;
        emit(raw, clamped ? countDigits(raw) : digitsBefore);
      }}
    />
  );
}
