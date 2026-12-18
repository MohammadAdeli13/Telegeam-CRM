import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  PERMISSION_CODES,
  isPermissionCode,
  type PermissionCode,
} from '@/features/auth/permissions';
// v0.8.0 §7.5 — the code→label map lives in the overlay, so the toggles must load it.
import '@/shared/lib/i18n-v080-staff';
import { Switch } from '@/shared/ui/switch';
import {
  STAFF_PRESETS,
  isSameSet,
  permissionDescriptionKey,
  permissionLabelKey,
} from './staff-presets';

export interface StaffPermissionTogglesProps {
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}

/**
 * v0.8.0 PR-2 — controlled permission editor.
 *
 * Presets are chips that write an exact array; toggling one code afterwards is a
 * union/difference and never resolves back to a preset id (the owner must be able
 * to see a custom set). A stale code — one the catalogue no longer knows — is
 * dropped once on mount instead of being silently carried into a PATCH, because
 * the API rejects unknown codes (§4.3) and a phantom checkbox could not be
 * unchecked.
 */
export function StaffPermissionToggles({
  value,
  onChange,
  disabled = false,
}: StaffPermissionTogglesProps) {
  const { t } = useTranslation();
  const droppedStaleCodes = useRef(false);

  useEffect(() => {
    if (droppedStaleCodes.current) {
      return;
    }
    const known = value.filter(isPermissionCode);
    if (known.length !== value.length) {
      droppedStaleCodes.current = true;
      onChange(known);
    }
  }, [value, onChange]);

  const toggle = (code: PermissionCode, next: boolean) => {
    const without = value.filter((item) => item !== code);
    onChange(next ? [...without, code] : without);
  };

  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <p className="text-label text-foreground">{t('staff.permissions.heading')}</p>
        <div className="flex flex-col gap-2">
          {STAFF_PRESETS.map((preset) => {
            const active = isSameSet(value, preset.codes);
            return (
              <button
                key={preset.id}
                type="button"
                data-testid="staff-preset-chip"
                data-preset={preset.id}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => onChange([...preset.codes])}
                className={[
                  'min-h-11 w-full cursor-pointer rounded-control border px-3 py-2 text-start transition-colors duration-150',
                  'disabled:cursor-not-allowed disabled:opacity-50',
                  active
                    ? 'border-primary bg-primary-soft text-primary-soft-foreground'
                    : 'border-border bg-background text-foreground hover:bg-muted',
                ].join(' ')}
              >
                <span className="block text-label">{t(`staff.presets.${preset.id}.label`)}</span>
                <span className="mt-0.5 block text-caption text-muted-foreground">
                  {t(`staff.presets.${preset.id}.description`)}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-2">
        {PERMISSION_CODES.map((code) => {
          const label = t(permissionLabelKey(code));
          return (
            <label
              key={code}
              data-testid="staff-permission-row"
              data-code={code}
              className="flex min-h-11 cursor-pointer items-start justify-between gap-3 rounded-control border border-border bg-background p-3"
            >
              <span className="min-w-0">
                <span
                  data-testid="staff-permission-label"
                  className="block text-label text-foreground"
                >
                  {label}
                </span>
                <span className="mt-1 block text-caption text-muted-foreground">
                  {t(permissionDescriptionKey(code))}
                </span>
              </span>
              <Switch
                id={`staff-permission-${code}`}
                checked={value.includes(code)}
                onCheckedChange={(next) => toggle(code, next)}
                disabled={disabled}
                ariaLabel={label}
              />
            </label>
          );
        })}
      </div>
    </div>
  );
}
