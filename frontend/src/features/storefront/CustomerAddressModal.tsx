import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown } from '@/shared/ui/icons';
import { useId, useMemo, useState, type ReactNode } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { apiClient, problemMessage } from '@/shared/api/client';
import { useIranLocations } from '@/shared/data/iran-locations';
import { cn } from '@/shared/lib/cn';
import { toLatinDigits } from '@/shared/lib/format';
import { triggerHaptic } from '@/shared/lib/telegram';
// v0.3.5-a copy (province/city picker strings) rides the lazy `i18n-v035a` bundle so the
// entry chunk does not grow (ADR-0015 §5). This sheet is only reachable from the lazy cart route.
import '@/shared/lib/i18n-v035a';
import { BottomSheet } from '@/shared/ui/bottom-sheet';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { SearchableCombobox, type SearchableComboboxOption } from '@/shared/ui/searchable-combobox';
import { Switch } from '@/shared/ui/switch';
import { Textarea } from '@/shared/ui/textarea';
import type { components } from '@/types/api';

type CustomerAddressDto = components['schemas']['CustomerAddressDto'];

const TITLE_MAX_LENGTH = 60;

const addressFormSchema = z.object({
  // Optional in the UI (ADR-0004 §3.8 puts the address label in «تنظیمات پیشرفته»).
  // When it is left blank the submit path falls back to the recipient name, so the
  // request body keeps the same non-empty `title` the API always received.
  title: z.string().trim().max(TITLE_MAX_LENGTH),
  recipientName: z.string().trim().min(2).max(150),
  province: z.string().trim().min(2).max(80),
  city: z.string().trim().min(2).max(80),
  addressLine: z.string().trim().min(4).max(500),
  plaque: z.string().trim().max(20),
  unit: z.string().trim().max(20),
  postalCode: z.string().trim().max(20),
  isDefault: z.boolean(),
});

type AddressFormValues = z.infer<typeof addressFormSchema>;

/**
 * DESIGN_SPEC §6.7 / ADR §3.5 — a persistent `<Label>` above the control and the inline
 * error directly below it, wired through `id` + `aria-describedby` + `aria-invalid`
 * instead of an unattached `<p>` the field never pointed at.
 */
function Field({
  htmlFor,
  label,
  error,
  children,
}: {
  htmlFor: string;
  label: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {error ? (
        <p id={`${htmlFor}-error`} className="text-caption text-destructive-soft-foreground">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Customer address form (TASKS v0.2.5 row 2.5).
 *
 * Rendered inside `BottomSheet` so overlay behaviour (scroll lock, Escape, BackButton,
 * focus trap/restore) comes from the single arbiter. Only the five primary fields are
 * visible; the address label, unit, postal code and the default flag sit in a
 * collapsed «تنظیمات پیشرفته» disclosure whose state is local and never persisted.
 * W5-2: the contact phone lives only in the checkout «شماره تماس» step, so neither the
 * field nor a `phone` member exists here and the address body never carries one.
 */
export function CustomerAddressModal({
  shopSlug,
  editing,
  onSaved,
  onClose,
}: {
  shopSlug: string;
  editing: CustomerAddressDto | null;
  onSaved: (address: CustomerAddressDto) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [serverError, setServerError] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const formId = useId();
  const advancedId = useId();
  const advancedToggleId = useId();

  const {
    register,
    control,
    handleSubmit,
    getValues,
    setValue,
    watch,
    formState: { errors },
  } = useForm<AddressFormValues>({
    resolver: zodResolver(addressFormSchema),
    defaultValues: {
      title: editing?.title ?? '',
      recipientName: editing?.recipientName ?? '',
      province: editing?.province ?? '',
      city: editing?.city ?? '',
      addressLine: editing?.addressLine ?? '',
      plaque: editing?.plaque ?? '',
      unit: editing?.unit ?? '',
      postalCode: editing?.postalCode ?? '',
      isDefault: editing ? editing.isDefault : true,
    },
  });

  // F1-4 — the province/city table is a lazily imported ~10 KB chunk (never in the entry).
  const { status: locationsStatus, locations } = useIranLocations();
  const provinceValue = watch('province');
  const cityValue = watch('city');

  const provinceOptions = useMemo<SearchableComboboxOption[]>(() => {
    if (!locations) {
      return [];
    }
    const rows = [...locations.provinces]
      .sort((a, b) => a.name.localeCompare(b.name, 'fa'))
      .map((province) => ({ value: province.name, label: province.name }));
    // An address saved before the dataset existed (or typed elsewhere) must stay visible and
    // selected while editing: it is shown as a synthetic option and only replaced on an
    // explicit choice. The submitted body keeps plain strings either way.
    if (provinceValue && !locations.findProvince(provinceValue)) {
      rows.unshift({ value: provinceValue, label: provinceValue });
    }
    return rows;
  }, [locations, provinceValue]);

  const cityOptions = useMemo<SearchableComboboxOption[]>(() => {
    if (!locations || !provinceValue) {
      return [];
    }
    const province = locations.findProvince(provinceValue);
    // A province outside the dataset cannot filter the city list, so every county stays
    // reachable rather than trapping the user on a city they can no longer confirm.
    const counties = province ? locations.countiesOf(province.id) : locations.counties;
    const rows = counties.map((county) => ({ value: county.name, label: county.name }));
    if (cityValue && !rows.some((row) => row.value === cityValue)) {
      rows.unshift({ value: cityValue, label: cityValue });
    }
    return rows;
  }, [cityValue, locations, provinceValue]);

  /**
   * F1-4 — a city is only valid inside the selected province, so a province change (or a
   * clear) drops a city that no longer belongs to it. A province the dataset does not know
   * (legacy value) leaves the stored city untouched; clearing the province always clears it.
   */
  const syncCityToProvince = (nextProvince: string | null) => {
    const currentCity = getValues('city');
    if (!currentCity) {
      return;
    }
    if (!nextProvince) {
      setValue('city', '', { shouldDirty: true });
      return;
    }
    const province = locations?.findProvince(nextProvince);
    if (!province) {
      return;
    }
    if (!locations?.findCounty(currentCity, province.id)) {
      setValue('city', '', { shouldDirty: true });
    }
  };

  const mutation = useMutation({
    mutationFn: async (values: AddressFormValues) => {
      const cleanPostal = toLatinDigits(values.postalCode).trim();
      const body = {
        title: values.title,
        recipientName: values.recipientName,
        province: values.province,
        city: values.city,
        addressLine: values.addressLine,
        plaque: values.plaque || null,
        unit: values.unit || null,
        postalCode: cleanPostal || null,
        isDefault: values.isDefault,
      };

      if (editing) {
        const { data, error } = await apiClient.PATCH(
          '/api/v1/storefront/{shopSlug}/addresses/{id}',
          { params: { path: { shopSlug, id: editing.id } }, body },
        );
        if (error || !data) {
          throw error ?? new Error('Failed to update address');
        }
        return data;
      }

      const { data, error } = await apiClient.POST('/api/v1/storefront/{shopSlug}/addresses', {
        params: { path: { shopSlug } },
        body,
      });
      if (error || !data) {
        throw error ?? new Error('Failed to create address');
      }
      return data;
    },
    onSuccess: (saved) => {
      triggerHaptic('success');
      void queryClient.invalidateQueries({ queryKey: ['storefront-addresses', shopSlug] });
      onSaved(saved);
    },
    onError: (err) => {
      triggerHaptic('error');
      setServerError(problemMessage(err, t));
    },
  });

  const submit = handleSubmit((values) => {
    // Advanced field left untouched ⇒ derive the label so the sheet is submittable
    // without opening it (progressive disclosure must never hide a blocking error).
    const fallbackTitle = values.title.trim() || values.recipientName.trim();
    mutation.mutate({ ...values, title: fallbackTitle.slice(0, TITLE_MAX_LENGTH) });
  });

  const required = t('storefront.addresses.validationRequired');

  return (
    <BottomSheet
      open
      onClose={onClose}
      size="tall"
      title={editing ? t('storefront.addresses.editTitle') : t('storefront.addresses.addNew')}
      footer={
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={onClose} className="w-full sm:w-auto">
            {t('common.cancel')}
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={mutation.isPending}
            className="w-full sm:w-auto"
          >
            {mutation.isPending ? t('common.saving') : t('common.save')}
          </Button>
        </div>
      }
    >
      <form
        id={formId}
        onSubmit={(event) => void submit(event)}
        className="space-y-3"
        noValidate
      >
        <Field
          htmlFor="addr-recipient"
          label={t('storefront.addresses.recipientLabel')}
          error={errors.recipientName ? required : undefined}
        >
          <Input
            id="addr-recipient"
            type="text"
            inputMode="text"
            autoComplete="name"
            aria-invalid={Boolean(errors.recipientName)}
            aria-describedby={errors.recipientName ? 'addr-recipient-error' : undefined}
            {...register('recipientName')}
          />
        </Field>

        <Controller
          control={control}
          name="province"
          render={({ field }) => (
            <SearchableCombobox
              id="addr-province"
              label={t('storefront.addresses.provinceLabel')}
              placeholder={t('filters.provincePicker.placeholder')}
              searchPlaceholder={t('filters.provincePicker.searchPlaceholder')}
              showAllLabel={t('filters.provincePicker.showAll')}
              clearLabel={t('filters.provincePicker.clear')}
              noResultsLabel={t('filters.provincePicker.noResults')}
              options={provinceOptions}
              value={field.value || null}
              loading={locationsStatus === 'loading'}
              invalid={Boolean(errors.province)}
              error={errors.province ? required : undefined}
              onChange={(next) => {
                field.onChange(next ?? '');
                syncCityToProvince(next);
              }}
            />
          )}
        />

        <Controller
          control={control}
          name="city"
          render={({ field }) => (
            <SearchableCombobox
              id="addr-city"
              label={t('storefront.addresses.cityLabel')}
              placeholder={t('filters.cityPicker.placeholder')}
              searchPlaceholder={t('filters.cityPicker.searchPlaceholder')}
              showAllLabel={t('filters.cityPicker.showAll')}
              clearLabel={t('filters.cityPicker.clear')}
              noResultsLabel={t('filters.cityPicker.noResults')}
              options={cityOptions}
              value={field.value || null}
              loading={locationsStatus === 'loading'}
              invalid={Boolean(errors.city)}
              error={errors.city ? required : undefined}
              hint={provinceValue ? undefined : t('filters.cityPicker.selectProvinceFirst')}
              disabled={!provinceValue}
              onChange={(next) => field.onChange(next ?? '')}
            />
          )}
        />

        <Field
          htmlFor="addr-line"
          label={t('storefront.addresses.addressLineLabel')}
          error={errors.addressLine ? required : undefined}
        >
          <Textarea
            id="addr-line"
            inputMode="text"
            autoComplete="address-line1"
            placeholder={t('storefront.addresses.addressLinePlaceholder')}
            aria-invalid={Boolean(errors.addressLine)}
            aria-describedby={errors.addressLine ? 'addr-line-error' : undefined}
            {...register('addressLine')}
          />
        </Field>

        <Field htmlFor="addr-plaque" label={t('storefront.addresses.plaqueLabel')}>
          <Input
            id="addr-plaque"
            dir="ltr"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            className="max-w-32"
            {...register('plaque')}
          />
        </Field>

        <div className="rounded-control border border-border">
          <button
            type="button"
            id={advancedToggleId}
            aria-expanded={advancedOpen}
            aria-controls={advancedId}
            onClick={() => setAdvancedOpen((current) => !current)}
            className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 px-3 text-start text-caption text-foreground"
          >
            <span>{t('storefront.addresses.advancedToggle')}</span>
            <ChevronDown
              className={cn('size-4 shrink-0 transition-transform', advancedOpen && 'rotate-180')}
              aria-hidden="true"
            />
          </button>

          <div
            id={advancedId}
            role="region"
            aria-labelledby={advancedToggleId}
            hidden={!advancedOpen}
            className="space-y-3 border-t border-border px-3 py-3"
          >
            <Field
              htmlFor="addr-title"
              label={t('storefront.addresses.titleLabel')}
              error={errors.title ? required : undefined}
            >
              <Input
                id="addr-title"
                autoComplete="off"
                maxLength={TITLE_MAX_LENGTH}
                placeholder={t('storefront.addresses.titlePlaceholder')}
                aria-invalid={Boolean(errors.title)}
                aria-describedby={errors.title ? 'addr-title-error' : undefined}
                {...register('title')}
              />
            </Field>

            <div className="grid grid-cols-2 gap-3">
              <Field htmlFor="addr-unit" label={t('storefront.addresses.unitLabel')}>
                <Input
                  id="addr-unit"
                  dir="ltr"
                  type="text"
                  inputMode="text"
                  autoComplete="off"
                  maxLength={20}
                  {...register('unit')}
                />
              </Field>

              <Field htmlFor="addr-postal" label={t('storefront.addresses.postalCodeLabel')}>
                <Input
                  id="addr-postal"
                  dir="ltr"
                  type="text"
                  inputMode="numeric"
                  autoComplete="postal-code"
                  maxLength={10}
                  {...register('postalCode')}
                />
              </Field>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-control border border-border bg-background px-3 py-1.5">
              <Label htmlFor="addr-default-switch" className="mb-0 cursor-pointer">
                {t('storefront.addresses.makeDefaultLabel')}
              </Label>
              <Controller
                control={control}
                name="isDefault"
                render={({ field }) => (
                  <Switch
                    id="addr-default-switch"
                    checked={field.value}
                    onCheckedChange={field.onChange}
                    ariaLabel={t('storefront.addresses.makeDefaultLabel')}
                  />
                )}
              />
            </div>
          </div>
        </div>

        {serverError ? (
          <p
            role="alert"
            className="text-caption rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
          >
            {serverError}
          </p>
        ) : null}
      </form>
    </BottomSheet>
  );
}
