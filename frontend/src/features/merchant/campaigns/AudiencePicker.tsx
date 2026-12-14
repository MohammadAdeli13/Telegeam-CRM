import { useTranslation } from 'react-i18next';
import type { CampaignAudienceType } from '@/shared/api/campaigns';
import { FilterChips } from '@/shared/ui/filter-chips';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import {
  AUDIENCE_OPTIONS,
  INACTIVE_DAYS_MAX,
  INACTIVE_DAYS_MIN,
  isValidInactiveDays,
} from './campaign-rules';

/**
 * v0.6.0 F2b — the audience half of the composer (§5.5).
 *
 * Four options, and exactly one extra field appears for the two that need one:
 * a tag chip row for `ByTag` and a day count for `InactiveDays`. The extra field
 * is rendered inline under the strip rather than in a nested sheet, so switching
 * audience never hides the field that replaced the previous one.
 */
export interface AudiencePickerProps {
  value: CampaignAudienceType;
  onChange: (value: CampaignAudienceType) => void;
  tagId: string | null;
  onTagChange: (tagId: string | null) => void;
  inactiveDays: string;
  onInactiveDaysChange: (value: string) => void;
  tags: ReadonlyArray<{ id: string; name: string }>;
  tagsLoading: boolean;
  /** Localized copy key already resolved by the composer. */
  error?: string;
}

export function AudiencePicker({
  value,
  onChange,
  tagId,
  onTagChange,
  inactiveDays,
  onInactiveDaysChange,
  tags,
  tagsLoading,
  error,
}: AudiencePickerProps) {
  const { t } = useTranslation();
  const daysInvalid = value === 'InactiveDays' && !isValidInactiveDays(inactiveDays);

  return (
    <div className="space-y-2">
      <p id="campaign-audience-label" className="text-label text-foreground">
        {t('merchant.campaigns.audienceLabel')}
      </p>
      <FilterChips
        mode="single"
        ariaLabel={t('merchant.campaigns.audienceLabel')}
        showCheck
        selected={[value]}
        options={AUDIENCE_OPTIONS.map((option) => ({
          value: option.value,
          label: t(option.copyKey),
        }))}
        onToggle={(next) => onChange(next)}
      />

      {value === 'ByTag' ? (
        <div className="space-y-2 pt-1">
          <p className="text-label text-foreground">{t('merchant.campaigns.tagLabel')}</p>
          {tags.length > 0 ? (
            <FilterChips
              mode="single"
              ariaLabel={t('merchant.campaigns.tagLabel')}
              showCheck
              selected={tagId ? [tagId] : []}
              onToggle={(next) => onTagChange(next)}
              options={tags.map((tag) => ({ value: tag.id, label: `#${tag.name}` }))}
            />
          ) : (
            <p className="text-caption text-muted-foreground" aria-live="polite">
              {tagsLoading ? t('app.loading') : t('merchant.campaigns.tagEmpty')}
            </p>
          )}
          <p className="text-caption text-muted-foreground">{t('merchant.campaigns.tagHint')}</p>
        </div>
      ) : null}

      {value === 'InactiveDays' ? (
        <div className="pt-1">
          <Label htmlFor="campaign-inactive-days">{t('merchant.campaigns.inactiveDaysLabel')}</Label>
          <Input
            id="campaign-inactive-days"
            type="number"
            inputMode="numeric"
            dir="ltr"
            min={INACTIVE_DAYS_MIN}
            max={INACTIVE_DAYS_MAX}
            step={1}
            value={inactiveDays}
            onChange={(event) => onInactiveDaysChange(event.target.value)}
            aria-invalid={daysInvalid || undefined}
            aria-describedby="campaign-inactive-days-hint"
            className="max-w-32"
          />
          <p id="campaign-inactive-days-hint" className="mt-1 text-caption text-muted-foreground">
            {t('merchant.campaigns.inactiveDaysHint')}
          </p>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-caption text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
