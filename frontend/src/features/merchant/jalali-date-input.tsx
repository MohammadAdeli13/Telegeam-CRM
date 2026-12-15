import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  formatJalaliDateInput,
  isoDateToJalaliInput,
  jalaliToIsoDate,
  parseJalaliDateInput,
} from '@/shared/lib/jalali';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { Button } from '@/shared/ui/button';
import { Calendar } from '@/shared/ui/icons';
import { Input } from '@/shared/ui/input';
import { JalaliCalendar } from './jalali-calendar';

/**
 * v0.5.0 item 7 — the Persian half of the coupon date fields.
 *
 * A native `type="date"` control is Gregorian, so in `fa` the merchant gets a
 * Jalali text field instead: it accepts `۱۴۰۵/۰۹/۲۱` (Persian or ASCII digits,
 * `/`, `-` or `.` separators) and always hands the form the Gregorian
 * `yyyy-mm-dd` the API stores. `en` keeps the native date input, so this
 * component never renders there — which also keeps the Jalali mapping out of
 * both the entry chunk and the English code path.
 *
 * The visible draft is local UI state on purpose: a partially typed date
 * (`۱۴۰۵/۰۹/`) has no ISO equivalent, so re-deriving the text from the form
 * value on every keystroke would fight the keyboard. The draft is re-seeded only
 * when the form value changes from *outside* this field (sheet reopened on
 * another row, form reset).
 */
export function JalaliDateInput({
  id,
  value,
  onChange,
  onInvalidChange,
  describedBy,
  invalid,
  testId,
}: {
  id: string;
  /** The form's `yyyy-mm-dd` value; `''` means unset. */
  value: string;
  onChange: (isoDate: string) => void;
  /** Reports unparseable input so the sheet can keep its submit disabled. */
  onInvalidChange?: (invalid: boolean) => void;
  /** id of the hint paragraph that documents the field (also kept while invalid). */
  describedBy?: string;
  /** A cross-field error from the sheet (e.g. expiry before start). */
  invalid?: boolean;
  testId?: string;
}) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const [draft, setDraft] = useState(() => isoDateToJalaliInput(value, lang));
  /** The last ISO value this field emitted — a re-render from it must not reformat the text. */
  const emitted = useRef<string | null>(null);
  /** 6.2 — the month grid is an inline disclosure under this field. */
  const [calendarOpen, setCalendarOpen] = useState(false);
  const triggerId = `${id}-calendar-trigger`;
  const calendarId = `${id}-calendar`;

  useEffect(() => {
    if (value === emitted.current) {
      return;
    }
    emitted.current = null;
    setDraft(isoDateToJalaliInput(value, lang));
  }, [value, lang]);

  const parsed = draft.trim() === '' ? null : parseJalaliDateInput(draft);
  const unparseable = draft.trim() !== '' && parsed === null;
  const errorId = `${id}-date-error`;

  useEffect(() => {
    onInvalidChange?.(unparseable);
  }, [onInvalidChange, unparseable]);

  const handleChange = (raw: string) => {
    setDraft(raw);
    const next = parseJalaliDateInput(raw);
    if (next) {
      const iso = jalaliToIsoDate(next);
      if (iso && iso !== value) {
        emitted.current = iso;
        onChange(iso);
      }
      return;
    }
    if (raw.trim() === '' && value !== '') {
      emitted.current = '';
      onChange('');
    }
  };

  return (
    <div className="space-y-1">
      {/* `dir="ltr"` on the WRAPPER, not just the input: the icon is placed with the logical
          `end-*` inset, which resolves against the element's own direction. With the wrapper
          inheriting the RTL page, `end` landed on the left while `pe-9` reserved space on the
          right — the calendar button sat on top of the «۱۴» of the placeholder (6.1). */}
      <div className="relative" dir="ltr">
        <Input
          id={id}
          dir="ltr"
          inputMode="numeric"
          autoComplete="off"
          className="text-start tabular-nums pe-12"
          placeholder={t('merchant.coupons.datePlaceholder')}
          value={draft}
          onChange={(event) => handleChange(event.target.value)}
          onBlur={() => {
            // Leaving the field normalises «1405-9-1» to «۱۴۰۵/۰۹/۰۱»; garbage stays put so
            // the merchant can fix it instead of losing it silently.
            if (parsed) {
              setDraft(formatJalaliDateInput(parsed, lang));
            }
          }}
          aria-invalid={unparseable || invalid || undefined}
          aria-describedby={[unparseable ? errorId : null, describedBy].filter(Boolean).join(' ') || undefined}
          data-testid={testId}
        />
        <Button
          id={triggerId}
          type="button"
          variant="ghost"
          size="icon"
          className="absolute end-1 top-1/2 size-9 -translate-y-1/2 text-muted-foreground hover:text-foreground"
          aria-label={t('merchant.coupons.pickDate')}
          aria-expanded={calendarOpen}
          aria-controls={calendarId}
          onClick={() => setCalendarOpen((current) => !current)}
          data-testid={testId ? `${testId}-calendar-trigger` : undefined}
        >
          <Calendar className="size-4" aria-hidden="true" />
        </Button>
      </div>
      {calendarOpen ? (
        <JalaliCalendar
          id={calendarId}
          language={lang}
          value={value}
          onSelect={(isoDate) => {
            setDraft(isoDateToJalaliInput(isoDate, lang));
            emitted.current = isoDate;
            onChange(isoDate);
          }}
          onClose={() => {
            setCalendarOpen(false);
            // Return focus to the control that opened the grid, so the keyboard flow
            // continues where the user left it.
            document.getElementById(triggerId)?.focus({ preventScroll: true });
          }}
        />
      ) : null}
      {unparseable ? (
        <p
          id={errorId}
          role="alert"
          className="text-caption text-destructive-soft-foreground"
          data-testid={testId ? `${testId}-error` : undefined}
        >
          {t('merchant.coupons.validation.dateInvalid')}
        </p>
      ) : null}
    </div>
  );
}
