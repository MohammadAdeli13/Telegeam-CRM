import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Phone } from 'lucide-react';
import { useId, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { apiClient, extractProblemMessage } from '@/shared/api/client';
import { cn } from '@/shared/lib/cn';
import {
  isValidOptionalPhone,
  normalizePhoneToE164,
  toLatinDigits,
} from '@/shared/lib/format';
import {
  canRequestContact,
  requestContact,
  triggerHaptic,
} from '@/shared/lib/telegram';
import { BottomSheet } from '@/shared/ui/bottom-sheet';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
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
  phone: z
    .string()
    .trim()
    .min(1)
    .refine((v) => v.trim().length > 0 && isValidOptionalPhone(v)),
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
 * Customer address form (TASKS v0.2.5 row 2.5).
 *
 * Rendered inside `BottomSheet` so overlay behaviour (scroll lock, Escape, BackButton,
 * focus trap/restore) comes from the single arbiter. Only the six primary fields are
 * visible; the address label, unit, postal code and the default flag sit in a
 * collapsed «تنظیمات پیشرفته» disclosure whose state is local and never persisted.
 * Validation rules, field names and the submit payload are unchanged.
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
    setValue,
    handleSubmit,
    formState: { errors },
  } = useForm<AddressFormValues>({
    resolver: zodResolver(addressFormSchema),
    defaultValues: {
      title: editing?.title ?? '',
      recipientName: editing?.recipientName ?? '',
      phone: editing?.phone ?? '',
      province: editing?.province ?? '',
      city: editing?.city ?? '',
      addressLine: editing?.addressLine ?? '',
      plaque: editing?.plaque ?? '',
      unit: editing?.unit ?? '',
      postalCode: editing?.postalCode ?? '',
      isDefault: editing ? editing.isDefault : true,
    },
  });

  const mutation = useMutation({
    mutationFn: async (values: AddressFormValues) => {
      const normalizedPhone = normalizePhoneToE164(values.phone);
      const cleanPostal = toLatinDigits(values.postalCode).trim();

      if (editing) {
        const { data, error } = await apiClient.PATCH(
          '/api/v1/storefront/{shopSlug}/addresses/{id}',
          {
            params: { path: { shopSlug, id: editing.id } },
            body: {
              title: values.title,
              recipientName: values.recipientName,
              phone: normalizedPhone,
              province: values.province,
              city: values.city,
              addressLine: values.addressLine,
              plaque: values.plaque || null,
              unit: values.unit || null,
              postalCode: cleanPostal || null,
              isDefault: values.isDefault,
            },
          },
        );
        if (error || !data) {
          throw error ?? new Error('Failed to update address');
        }
        return data;
      }

      const { data, error } = await apiClient.POST('/api/v1/storefront/{shopSlug}/addresses', {
        params: { path: { shopSlug } },
        body: {
          title: values.title,
          recipientName: values.recipientName,
          phone: normalizedPhone,
          province: values.province,
          city: values.city,
          addressLine: values.addressLine,
          plaque: values.plaque || null,
          unit: values.unit || null,
          postalCode: cleanPostal || null,
          isDefault: values.isDefault,
        },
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
      setServerError(extractProblemMessage(err, t('app.errorGeneric')));
    },
  });

  const handleSharePhone = async () => {
    const shared = await requestContact();
    if (!shared) {
      return;
    }
    setValue('phone', normalizePhoneToE164(shared), { shouldValidate: true });
    triggerHaptic('success');
  };

  const submit = handleSubmit((values) => {
    // Advanced field left untouched ⇒ derive the label so the sheet is submittable
    // without opening it (progressive disclosure must never hide a blocking error).
    const fallbackTitle = values.title.trim() || values.recipientName.trim();
    mutation.mutate({ ...values, title: fallbackTitle.slice(0, TITLE_MAX_LENGTH) });
  });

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
        <div className="space-y-1">
          <Label htmlFor="addr-recipient">{t('storefront.addresses.recipientLabel')}</Label>
          <Input
            id="addr-recipient"
            type="text"
            inputMode="text"
            autoComplete="name"
            aria-invalid={Boolean(errors.recipientName)}
            {...register('recipientName')}
          />
          {errors.recipientName ? (
            <p className="type-caption text-destructive">
              {t('storefront.addresses.validationRequired')}
            </p>
          ) : null}
        </div>

        <div className="space-y-1">
          <Label htmlFor="addr-phone">{t('storefront.addresses.phoneLabel')}</Label>
          <div className="flex gap-2">
            <Input
              id="addr-phone"
              dir="ltr"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder={t('storefront.phonePlaceholder')}
              aria-invalid={Boolean(errors.phone)}
              {...register('phone')}
            />
            {canRequestContact() ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void handleSharePhone()}
                className="shrink-0"
              >
                <Phone className="size-4" aria-hidden="true" />
                <span>{t('storefront.sharePhoneButton')}</span>
              </Button>
            ) : null}
          </div>
          {errors.phone ? (
            <p className="type-caption text-destructive">{t('storefront.phoneInvalid')}</p>
          ) : null}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <Label htmlFor="addr-province">{t('storefront.addresses.provinceLabel')}</Label>
            <Input
              id="addr-province"
              placeholder={t('storefront.addresses.provincePlaceholder')}
              aria-invalid={Boolean(errors.province)}
              {...register('province')}
            />
            {errors.province ? (
              <p className="type-caption text-destructive">
                {t('storefront.addresses.validationRequired')}
              </p>
            ) : null}
          </div>

          <div className="space-y-1">
            <Label htmlFor="addr-city">{t('storefront.addresses.cityLabel')}</Label>
            <Input
              id="addr-city"
              placeholder={t('storefront.addresses.cityPlaceholder')}
              aria-invalid={Boolean(errors.city)}
              {...register('city')}
            />
            {errors.city ? (
              <p className="type-caption text-destructive">
                {t('storefront.addresses.validationRequired')}
              </p>
            ) : null}
          </div>
        </div>

        <div className="space-y-1">
          <Label htmlFor="addr-line">{t('storefront.addresses.addressLineLabel')}</Label>
          <Textarea
            id="addr-line"
            inputMode="text"
            autoComplete="address-line1"
            placeholder={t('storefront.addresses.addressLinePlaceholder')}
            aria-invalid={Boolean(errors.addressLine)}
            {...register('addressLine')}
          />
          {errors.addressLine ? (
            <p className="type-caption text-destructive">
              {t('storefront.addresses.validationRequired')}
            </p>
          ) : null}
        </div>

        <div className="space-y-1">
          <Label htmlFor="addr-plaque">{t('storefront.addresses.plaqueLabel')}</Label>
          <Input
            id="addr-plaque"
            dir="ltr"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            className="max-w-32"
            {...register('plaque')}
          />
        </div>

        <div className="rounded-lg border border-border">
          <button
            type="button"
            id={advancedToggleId}
            aria-expanded={advancedOpen}
            aria-controls={advancedId}
            onClick={() => setAdvancedOpen((current) => !current)}
            className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 px-3 text-start type-caption text-foreground"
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
            <div className="space-y-1">
              <Label htmlFor="addr-title">{t('storefront.addresses.titleLabel')}</Label>
              <Input
                id="addr-title"
                autoComplete="off"
                maxLength={TITLE_MAX_LENGTH}
                placeholder={t('storefront.addresses.titlePlaceholder')}
                aria-invalid={Boolean(errors.title)}
                {...register('title')}
              />
              {errors.title ? (
                <p className="type-caption text-destructive">
                  {t('storefront.addresses.validationRequired')}
                </p>
              ) : null}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label htmlFor="addr-unit">{t('storefront.addresses.unitLabel')}</Label>
                <Input
                  id="addr-unit"
                  dir="ltr"
                  type="text"
                  inputMode="text"
                  autoComplete="off"
                  maxLength={20}
                  {...register('unit')}
                />
              </div>

              <div className="space-y-1">
                <Label htmlFor="addr-postal">{t('storefront.addresses.postalCodeLabel')}</Label>
                <Input
                  id="addr-postal"
                  dir="ltr"
                  type="text"
                  inputMode="numeric"
                  autoComplete="postal-code"
                  maxLength={10}
                  {...register('postalCode')}
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-1.5">
              <Label htmlFor="addr-default-switch" className="cursor-pointer">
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
            className="type-caption rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
          >
            {serverError}
          </p>
        ) : null}
      </form>
    </BottomSheet>
  );
}
