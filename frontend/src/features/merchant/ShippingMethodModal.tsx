import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { apiClient, extractProblemMessage, problemMessage } from '@/shared/api/client';
import { getCurrencyUnit, toLatinDigits, toNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { triggerHaptic } from '@/shared/lib/telegram';
import { BottomSheet } from '@/shared/ui/bottom-sheet';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { MoneyInput } from '@/shared/ui/money-input';
import { Switch } from '@/shared/ui/switch';
import type { components } from '@/types/api';

type ShippingMethodDto = components['schemas']['ShippingMethodDto'];

const shippingMethodSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500),
  isPayAtDestination: z.boolean(),
  price: z
    .string()
    .trim()
    .refine((v) => {
      if (v === '') {
        return true;
      }
      const n = Number(toLatinDigits(v));
      return !Number.isNaN(n) && n >= 0;
    }),
  freeAboveAmount: z
    .string()
    .trim()
    .refine((v) => {
      if (v === '') {
        return true;
      }
      const n = Number(toLatinDigits(v));
      return !Number.isNaN(n) && n >= 0;
    }),
  estimatedDaysText: z.string().trim().max(80),
  sortOrder: z
    .string()
    .trim()
    .refine((v) => v === '' || (/^\d+$/.test(toLatinDigits(v)) && Number(toLatinDigits(v)) >= 0)),
  isActive: z.boolean(),
  // W5-1 — the switch represents «instant delivery / no address needed», so the field
  // stores the positive fact and the request body sends `requiresAddress: !instantDelivery`.
  instantDelivery: z.boolean(),
});

type ShippingFormValues = z.infer<typeof shippingMethodSchema>;

/**
 * Shipping method editor on the shared `BottomSheet` (z-40, `useOverlayBehaviour`:
 * focus trap + Escape + BackButton). Destructive delete lives outside this sheet in
 * the merchant page's `ConfirmDialog` (z-50), so the two layers never compete.
 * Request bodies are unchanged from the Chunk-4 implementation.
 */
export function ShippingMethodModal({
  tenantKey,
  currency,
  editing,
  onClose,
}: {
  tenantKey: string;
  currency: string;
  editing: ShippingMethodDto | null;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const lang = normalizeLanguage(i18n.language);
  const currencyUnit = getCurrencyUnit(currency, lang);
  const [serverError, setServerError] = useState<string | null>(null);

  const {
    register,
    control,
    watch,
    setValue,
    handleSubmit,
    formState: { errors },
  } = useForm<ShippingFormValues>({
    resolver: zodResolver(shippingMethodSchema),
    defaultValues: {
      name: editing?.name ?? '',
      description: editing?.description ?? '',
      isPayAtDestination: editing ? editing.isPayAtDestination : false,
      price: editing ? String(toNumber(editing.price)) : '0',
      freeAboveAmount:
        editing && editing.freeAboveAmount !== null && editing.freeAboveAmount !== undefined
          ? String(toNumber(editing.freeAboveAmount))
          : '',
      estimatedDaysText: editing?.estimatedDaysText ?? '',
      sortOrder: String(editing ? toNumber(editing.sortOrder) : 0),
      isActive: editing ? editing.isActive : true,
      // W5-1 — a new method is physical (`instantDelivery: false` ⇒ `requiresAddress: true`);
      // an existing instant method opens with the switch already on, so the sheet round-trips.
      instantDelivery: editing ? !editing.requiresAddress : false,
    },
  });

  const isPayAtDestination = watch('isPayAtDestination');

  const mutation = useMutation({
    mutationFn: async (values: ShippingFormValues) => {
      const parsedPrice = values.isPayAtDestination
        ? 0
        : Math.max(0, Number(toLatinDigits(values.price)) || 0);
      const cleanFree = toLatinDigits(values.freeAboveAmount).trim();
      const parsedFree =
        values.isPayAtDestination || cleanFree === '' ? null : Math.max(0, Number(cleanFree));
      const parsedOrder = Math.max(0, Number.parseInt(toLatinDigits(values.sortOrder), 10) || 0);

      if (editing) {
        const { error } = await apiClient.PATCH('/api/v1/merchant/shipping-methods/{id}', {
          params: { path: { id: editing.id } },
          body: {
            name: values.name,
            description: values.description || null,
            price: parsedPrice,
            freeAboveAmount: parsedFree,
            clearFreeAboveAmount: parsedFree === null,
            isPayAtDestination: values.isPayAtDestination,
            requiresAddress: !values.instantDelivery,
            estimatedDaysText: values.estimatedDaysText || null,
            sortOrder: parsedOrder,
            isActive: values.isActive,
          },
        });
        if (error) {
          throw error;
        }
      } else {
        const { error } = await apiClient.POST('/api/v1/merchant/shipping-methods', {
          body: {
            name: values.name,
            description: values.description || null,
            price: parsedPrice,
            freeAboveAmount: parsedFree,
            isPayAtDestination: values.isPayAtDestination,
            requiresAddress: !values.instantDelivery,
            estimatedDaysText: values.estimatedDaysText || null,
            sortOrder: parsedOrder,
            isActive: values.isActive,
          },
        });
        if (error) {
          throw error;
        }
      }
    },
    onSuccess: () => {
      triggerHaptic('success');
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'shipping-methods'] });
      onClose();
    },
    onError: (err) => {
      triggerHaptic('error');
      setServerError(problemMessage(err, t));
    },
  });

  return (
    <BottomSheet
      open
      onClose={onClose}
      size="tall"
      title={editing ? t('merchant.shipping.editTitle') : t('merchant.shipping.addNew')}
      footer={
        <div className="flex flex-col-reverse gap-2 pb-[max(env(safe-area-inset-bottom),0.75rem)] sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" className="min-h-11" onClick={onClose} disabled={mutation.isPending}>
            {t('common.discard')}
          </Button>
          <Button type="submit" form="shipping-method-form" className="min-h-11" disabled={mutation.isPending}>
            {mutation.isPending ? t('common.saving') : t('common.save')}
          </Button>
        </div>
      }
    >
      <form
        id="shipping-method-form"
        onSubmit={(event) => void handleSubmit((values) => mutation.mutate(values))(event)}
        className="space-y-3.5 pb-2"
        noValidate
      >
        <div>
          <Label htmlFor="ship-name">{t('merchant.shipping.nameLabel')}</Label>
          <Input
            id="ship-name"
            aria-invalid={Boolean(errors.name)}
            aria-describedby={errors.name ? 'ship-name-error' : undefined}
            {...register('name')}
          />
          {errors.name ? (
            <p id="ship-name-error" className="mt-1 text-caption text-destructive-soft-foreground">
              {t('merchant.catalog.validationName')}
            </p>
          ) : null}
        </div>

        <div>
          <Label htmlFor="ship-desc">{t('merchant.shipping.descriptionLabel')}</Label>
          <Input id="ship-desc" {...register('description')} />
        </div>

        <div className="flex items-start justify-between gap-2 rounded-control border border-border bg-background p-3">
          <div className="min-w-0">
            <Label htmlFor="ship-requires-address">
              {t('merchant.shipping.requiresAddressLabel')}
            </Label>
            <p className="mt-1 text-caption text-muted-foreground">
              {t('merchant.shipping.requiresAddressHint')}
            </p>
          </div>
          <Controller
            control={control}
            name="instantDelivery"
            render={({ field }) => (
              <Switch
                id="ship-requires-address"
                checked={field.value}
                onCheckedChange={field.onChange}
                ariaLabel={t('merchant.shipping.requiresAddressLabel')}
              />
            )}
          />
        </div>

        <div className="flex items-start justify-between gap-2 rounded-control border border-border bg-background p-3">
          <p className="min-w-0 text-label text-foreground">
            {t('merchant.shipping.payAtDestinationLabel')}
          </p>
          <Controller
            control={control}
            name="isPayAtDestination"
            render={({ field }) => (
              <Switch
                id="ship-pay-dest"
                checked={field.value}
                onCheckedChange={field.onChange}
                ariaLabel={t('merchant.shipping.payAtDestinationLabel')}
              />
            )}
          />
        </div>

        {!isPayAtDestination ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="ship-price">
                {t('merchant.shipping.priceLabel', { currency: currencyUnit })}
              </Label>
              <MoneyInput
                id="ship-price"
                currency={currency}
                value={watch('price')}
                onChange={(raw) => setValue('price', raw, { shouldDirty: true })}
                aria-invalid={Boolean(errors.price)}
                aria-describedby={errors.price ? 'ship-price-error' : undefined}
              />
              {errors.price ? (
                <p id="ship-price-error" className="mt-1 text-caption text-destructive-soft-foreground">
                  {t('merchant.catalog.validationPrice')}
                </p>
              ) : null}
            </div>

            <div>
              <Label htmlFor="ship-free">
                {t('merchant.shipping.freeAboveLabel', { currency: currencyUnit })}
              </Label>
              <MoneyInput
                id="ship-free"
                currency={currency}
                value={watch('freeAboveAmount')}
                onChange={(raw) => setValue('freeAboveAmount', raw, { shouldDirty: true })}
                aria-invalid={Boolean(errors.freeAboveAmount)}
                aria-describedby={errors.freeAboveAmount ? 'ship-free-above-error' : undefined}
              />
              {errors.freeAboveAmount ? (
                <p
                  id="ship-free-above-error"
                  role="status"
                  className="mt-1 text-caption text-destructive"
                >
                  {t('merchant.shipping.validationFreeAbove')}
                </p>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="ship-days">{t('merchant.shipping.estimatedDaysLabel')}</Label>
            <Input
              id="ship-days"
              placeholder={t('merchant.shipping.estimatedDaysPlaceholder')}
              {...register('estimatedDaysText')}
            />
          </div>

          <div>
            <Label htmlFor="ship-order">{t('merchant.shipping.sortOrderLabel')}</Label>
            <Input id="ship-order" dir="ltr" inputMode="numeric" {...register('sortOrder')} />
          </div>
        </div>

        <div className="flex items-start justify-between gap-2 rounded-control border border-border bg-background p-3">
          <p className="min-w-0 text-label text-foreground">{t('merchant.shipping.activeLabel')}</p>
          <Controller
            control={control}
            name="isActive"
            render={({ field }) => (
              <Switch
                id="ship-active"
                checked={field.value}
                onCheckedChange={field.onChange}
                ariaLabel={t('merchant.shipping.activeLabel')}
              />
            )}
          />
        </div>

        {serverError ? (
          <p
            role="status"
            data-error-detail={extractProblemMessage(mutation.error, '') || undefined}
            className="rounded-control border border-destructive-soft bg-destructive-soft px-3 py-2 text-caption text-destructive-soft-foreground"
          >
            {serverError}
          </p>
        ) : null}
      </form>
    </BottomSheet>
  );
}
