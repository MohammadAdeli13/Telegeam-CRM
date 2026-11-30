import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MessageCircle, Pencil, Plus, Search, Tag, Trash2, User, Users } from 'lucide-react';
import { useMemo, useState, type FormEvent, type MouseEvent } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { useAuth } from '@/features/auth/auth-context';
import { apiClient, extractProblemCode, extractProblemMessage } from '@/shared/api/client';
import {
  buildTelegramChatUrl,
  formatDate,
  formatMoney,
  formatNumber,
  formatOrderCode,
  isValidOptionalPhone,
  isValidOptionalTelegramUsername,
  normalizePhoneToE164,
  normalizeTelegramUsername,
  toLatinDigits,
  toNumber,
} from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { openTelegramUrl, triggerHaptic } from '@/shared/lib/telegram';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { Card } from '@/shared/ui/card';
import { ModalDialog } from '@/shared/ui/dialog';
import { FilterChips } from '@/shared/ui/filter-chips';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { Pagination } from '@/shared/ui/pagination';
import { SkeletonGroup } from '@/shared/ui/skeleton';
import { EmptyState, ErrorState } from '@/shared/ui/state-views';
import { OrderStatusBadge } from '@/shared/ui/status-badge';
import { Textarea } from '@/shared/ui/textarea';
import type { components } from '@/types/api';

/**
 * TASKS.md row 3.11 — merchant customers.
 *
 * The profile header leads with a bold «چت مستقیم در تلگرام» link. The target is
 * resolved from the customer record the page already holds: a real username first
 * (`https://t.me/<username>`), then the phone number (`tel:`), then the numeric
 * Telegram id (`tg://user?id=`). No new API field is introduced.
 */

type CustomerDto = components['schemas']['CustomerDto'];
type TagDto = components['schemas']['TagDto'];

/** Tag lists can repeat an id after an optimistic refresh; never render a chip twice. */
function dedupeById<T extends { id: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of items) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      result.push(item);
    }
  }
  return result;
}

type ChatTarget = {
  telegramUsername: string | null;
  phone: string | null;
  telegramUserId: string | number;
};

/** Deep-link chain: username → phone → numeric Telegram id. */
function resolveChatHref(customer: ChatTarget): string {
  const username = customer.telegramUsername
    ? normalizeTelegramUsername(customer.telegramUsername)
    : '';
  if (username) {
    return buildTelegramChatUrl(username, customer.telegramUserId);
  }
  if (customer.phone) {
    const phone = normalizePhoneToE164(customer.phone);
    if (phone) {
      return `tel:${phone}`;
    }
  }
  return buildTelegramChatUrl(null, customer.telegramUserId);
}

/** Keeps the anchor semantic; only a real Telegram client takes over the navigation. */
function handleChatOpen(event: MouseEvent<HTMLAnchorElement>, href: string): void {
  triggerHaptic('light');
  if (
    href.startsWith('https://t.me/') &&
    typeof window !== 'undefined' &&
    window.Telegram?.WebApp?.openTelegramLink
  ) {
    event.preventDefault();
    openTelegramUrl(href);
  }
}

export function MerchantCustomersPage() {
  const { t } = useTranslation();
  const { session } = useAuth();
  const activeShop = session?.activeTenant;
  const tenantKey = activeShop?.id ?? 'none';
  const currency = activeShop?.currency ?? 'IRT';

  const [searchTerm, setSearchTerm] = useState('');
  const [selectedTagId, setSelectedTagId] = useState<string | undefined>(undefined);
  const [page, setPage] = useState(1);

  const [formModal, setFormModal] = useState<{ open: boolean; editing: CustomerDto | null }>({
    open: false,
    editing: null,
  });
  const [detailCustomerId, setDetailCustomerId] = useState<string | null>(null);
  const [tagsModalOpen, setTagsModalOpen] = useState(false);

  const tagsQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'tags'],
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/tags');
      if (error || !data) {
        throw new Error('Failed to load tags');
      }
      return data;
    },
  });

  const customersQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'customers', page, selectedTagId ?? 'all', searchTerm.trim()],
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/customers', {
        params: {
          query: {
            page,
            pageSize: 20,
            q: searchTerm.trim() || undefined,
            tagId: selectedTagId,
          },
        },
      });
      if (error || !data) {
        throw new Error('Failed to load customers');
      }
      return data;
    },
  });

  const tags = useMemo(() => dedupeById(tagsQuery.data ?? []), [tagsQuery.data]);
  const customers = customersQuery.data?.items ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="type-title text-foreground">{t('merchant.customers.title')}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => setTagsModalOpen(true)}>
            <Tag className="size-4" aria-hidden="true" />
            <span>{t('merchant.customers.manageTags')}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => setFormModal({ open: true, editing: null })}
          >
            <Plus className="size-4" aria-hidden="true" />
            <span>{t('merchant.customers.newCustomer')}</span>
          </Button>
        </div>
      </div>

      <div className="relative">
        <Search
          className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          type="search"
          value={searchTerm}
          onChange={(e) => {
            setSearchTerm(e.target.value);
            setPage(1);
          }}
          placeholder={t('merchant.customers.searchPlaceholder')}
          aria-label={t('common.search')}
          className="ps-9"
        />
      </div>

      {tags.length > 0 ? (
        <FilterChips<string>
          mode="single"
          ariaLabel={t('merchant.customers.filterTagLabel')}
          options={tags.map((tag) => ({ value: tag.id, label: `#${tag.name}` }))}
          selected={selectedTagId ? [selectedTagId] : []}
          onClear={() => {
            if (selectedTagId) {
              setSelectedTagId(undefined);
              setPage(1);
            }
          }}
          onToggle={(value) => {
            if (value !== selectedTagId) {
              setSelectedTagId(value);
              setPage(1);
            }
          }}
        />
      ) : null}

      {customersQuery.isLoading ? (
        <SkeletonGroup variant="row" count={4} />
      ) : customersQuery.isError ? (
        <ErrorState onRetry={() => void customersQuery.refetch()} />
      ) : customers.length === 0 ? (
        <EmptyState
          icon={<Users className="size-6" aria-hidden="true" />}
          title={t('merchant.customers.empty')}
          description={t('merchant.customers.emptyHint')}
          action={
            <Button
              type="button"
              size="sm"
              onClick={() => setFormModal({ open: true, editing: null })}
            >
              <Plus className="size-4" aria-hidden="true" />
              <span>{t('merchant.customers.newCustomer')}</span>
            </Button>
          }
        />
      ) : (
        <>
          <div className="space-y-2.5">
            {customers.map((customer) => {
              const chatHref = resolveChatHref(customer);
              const customerTags = dedupeById(customer.tags ?? []);
              return (
                <Card key={customer.id} className="space-y-3">
                  <div className="flex items-start gap-3">
                    <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-surface-elevated text-primary">
                      <User className="size-5" aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <h2 className="type-body truncate font-semibold text-foreground">
                        {customer.displayName ?? t('orders.guestCustomer')}
                      </h2>
                      <p className="type-caption flex flex-wrap items-center gap-x-2 text-muted-foreground">
                        {customer.telegramUsername ? (
                          <span className="font-medium text-primary" dir="ltr">
                            @{customer.telegramUsername}
                          </span>
                        ) : null}
                        {customer.phone ? (
                          <span className="tabular-nums" dir="ltr">
                            {customer.phone}
                          </span>
                        ) : null}
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      aria-label={t('merchant.customers.directChatFor', {
                        name: customer.displayName ?? t('orders.guestCustomer'),
                      })}
                      onClick={() => {
                        triggerHaptic('light');
                        openTelegramUrl(chatHref);
                      }}
                    >
                      <MessageCircle className="size-4 text-primary" aria-hidden="true" />
                    </Button>
                  </div>

                  {customerTags.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {customerTags.map((tag) => (
                        <Badge key={tag.id} variant="secondary">
                          #{tag.name}
                        </Badge>
                      ))}
                    </div>
                  ) : null}

                  <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-2.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setFormModal({ open: true, editing: customer })}
                    >
                      <Pencil className="size-3.5" aria-hidden="true" />
                      <span>{t('common.edit')}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => setDetailCustomerId(customer.id)}
                    >
                      {t('merchant.customers.detailsButton')}
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>

          <Pagination
            page={toNumber(customersQuery.data?.page, 1)}
            pageSize={toNumber(customersQuery.data?.pageSize, 20)}
            total={toNumber(customersQuery.data?.total, 0)}
            onPageChange={setPage}
          />
        </>
      )}

      {formModal.open ? (
        <CustomerFormModal
          tenantKey={tenantKey}
          editing={formModal.editing}
          onClose={() => setFormModal({ open: false, editing: null })}
        />
      ) : null}

      {tagsModalOpen ? (
        <ManageTagsModal
          tenantKey={tenantKey}
          tags={tags}
          onClose={() => setTagsModalOpen(false)}
        />
      ) : null}

      {detailCustomerId ? (
        <CustomerDetailModal
          tenantKey={tenantKey}
          currency={currency}
          customerId={detailCustomerId}
          allTags={tags}
          onClose={() => setDetailCustomerId(null)}
        />
      ) : null}
    </div>
  );
}

const customerFormSchema = z.object({
  telegramUserId: z.string().trim(),
  telegramUsername: z.string().trim().refine(isValidOptionalTelegramUsername),
  displayName: z.string().trim().max(200),
  phone: z.string().trim().refine(isValidOptionalPhone),
  notes: z.string().max(2000),
});

type CustomerFormValues = z.infer<typeof customerFormSchema>;

function CustomerFormModal({
  tenantKey,
  editing,
  onClose,
}: {
  tenantKey: string;
  editing: CustomerDto | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [serverError, setServerError] = useState<string | null>(null);
  const [telegramIdError, setTelegramIdError] = useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<CustomerFormValues>({
    resolver: zodResolver(customerFormSchema),
    defaultValues: {
      telegramUserId: editing ? String(editing.telegramUserId) : '',
      telegramUsername: editing?.telegramUsername ?? '',
      displayName: editing?.displayName ?? '',
      phone: editing?.phone ?? '',
      notes: editing?.notes ?? '',
    },
  });

  const mutation = useMutation({
    mutationFn: async (values: CustomerFormValues) => {
      const normalizedPhone = normalizePhoneToE164(values.phone);
      const normalizedUsername = normalizeTelegramUsername(values.telegramUsername);

      if (editing) {
        const { error } = await apiClient.PATCH('/api/v1/merchant/customers/{id}', {
          params: { path: { id: editing.id } },
          body: {
            displayName: values.displayName || null,
            phone: normalizedPhone || null,
            notes: values.notes.trim() || null,
            telegramUsername: normalizedUsername,
          },
        });
        if (error) {
          throw error;
        }
      } else {
        const parsedId = Number.parseInt(toLatinDigits(values.telegramUserId), 10);
        const { error } = await apiClient.POST('/api/v1/merchant/customers', {
          body: {
            telegramUserId: parsedId,
            displayName: values.displayName || null,
            phone: normalizedPhone || null,
            notes: values.notes.trim() || null,
            telegramUsername: normalizedUsername || null,
          },
        });
        if (error) {
          throw error;
        }
      }
    },
    onSuccess: () => {
      triggerHaptic('success');
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'customers'] });
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'kpi-customers'] });
      if (editing) {
        void queryClient.invalidateQueries({
          queryKey: ['merchant', tenantKey, 'customer-detail', editing.id],
        });
      }
      onClose();
    },
    onError: (err) => {
      triggerHaptic('error');
      const code = extractProblemCode(err);
      setServerError(
        code === 'customer_exists'
          ? t('merchant.customers.customerExists')
          : extractProblemMessage(err, t('app.errorGeneric')),
      );
    },
  });

  const onValidSubmit = (values: CustomerFormValues) => {
    setServerError(null);
    setTelegramIdError(false);

    if (!editing) {
      const cleanId = toLatinDigits(values.telegramUserId);
      const parsedId = Number.parseInt(cleanId, 10);
      if (!/^\d+$/.test(cleanId) || Number.isNaN(parsedId) || parsedId <= 0) {
        setTelegramIdError(true);
        return;
      }
    }

    mutation.mutate(values);
  };

  return (
    <ModalDialog
      open
      title={editing ? t('merchant.customers.editCustomer') : t('merchant.customers.newCustomer')}
      onClose={onClose}
    >
      <form
        onSubmit={(e) => void handleSubmit(onValidSubmit)(e)}
        className="space-y-3.5"
        noValidate
      >
        {!editing ? (
          <div className="space-y-1.5">
            <Label htmlFor="cust-tg-id">{t('merchant.customers.telegramIdLabel')}</Label>
            <Input
              id="cust-tg-id"
              dir="ltr"
              inputMode="numeric"
              autoComplete="off"
              aria-invalid={telegramIdError}
              {...register('telegramUserId')}
            />
            <p
              className={
                telegramIdError ? 'type-caption text-destructive' : 'type-caption text-muted-foreground'
              }
            >
              {telegramIdError
                ? t('merchant.customers.validationTelegramId')
                : t('merchant.customers.telegramIdHelper')}
            </p>
          </div>
        ) : null}

        <div className="space-y-1.5">
          <Label htmlFor="cust-name">{t('merchant.customers.displayNameLabel')}</Label>
          <Input id="cust-name" {...register('displayName')} />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="cust-username">{t('merchant.customers.telegramUsernameLabel')}</Label>
          <Input
            id="cust-username"
            dir="ltr"
            placeholder={t('merchant.customers.telegramUsernamePlaceholder')}
            aria-invalid={Boolean(errors.telegramUsername)}
            {...register('telegramUsername')}
          />
          {errors.telegramUsername ? (
            <p className="type-caption text-destructive">
              {t('merchant.customers.validationUsername')}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="cust-phone">{t('merchant.customers.phoneLabel')}</Label>
          <Input
            id="cust-phone"
            dir="ltr"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder={t('merchant.customers.phonePlaceholder')}
            aria-invalid={Boolean(errors.phone)}
            {...register('phone')}
          />
          {errors.phone ? (
            <p className="type-caption text-destructive">{t('merchant.customers.validationPhone')}</p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="cust-notes">{t('merchant.customers.notesLabel')}</Label>
          <Textarea
            id="cust-notes"
            placeholder={t('merchant.customers.notesPlaceholder')}
            {...register('notes')}
          />
        </div>

        {serverError ? (
          <p
            role="alert"
            className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {serverError}
          </p>
        ) : null}

        <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={onClose} className="w-full sm:w-auto">
            {t('common.cancel')}
          </Button>
          <Button type="submit" disabled={mutation.isPending} className="w-full sm:w-auto">
            {mutation.isPending ? t('common.saving') : t('common.save')}
          </Button>
        </div>
      </form>
    </ModalDialog>
  );
}

function ManageTagsModal({
  tenantKey,
  tags,
  onClose,
}: {
  tenantKey: string;
  tags: TagDto[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const createMutation = useMutation({
    mutationFn: async () => {
      const { error } = await apiClient.POST('/api/v1/merchant/tags', {
        body: { name: name.trim() },
      });
      if (error) {
        throw error;
      }
    },
    onSuccess: () => {
      triggerHaptic('success');
      setName('');
      setErrorMsg(null);
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'tags'] });
    },
    onError: (err) => {
      triggerHaptic('error');
      const code = extractProblemCode(err);
      setErrorMsg(
        code === 'tag_exists'
          ? t('merchant.customers.tagExists')
          : extractProblemMessage(err, t('app.errorGeneric')),
      );
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await apiClient.DELETE('/api/v1/merchant/tags/{id}', {
        params: { path: { id } },
      });
      if (error) {
        throw error;
      }
    },
    onSuccess: () => {
      triggerHaptic('success');
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'tags'] });
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'customers'] });
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      return;
    }
    createMutation.mutate();
  };

  return (
    <ModalDialog open title={t('merchant.customers.tagsTitle')} onClose={onClose}>
      <div className="space-y-4">
        <form onSubmit={handleSubmit} className="flex gap-2">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('merchant.customers.newTagPlaceholder')}
            aria-label={t('merchant.customers.newTagPlaceholder')}
            maxLength={60}
          />
          <Button type="submit" disabled={createMutation.isPending || !name.trim()}>
            {t('merchant.customers.addTag')}
          </Button>
        </form>

        {errorMsg ? (
          <p role="alert" className="text-xs text-destructive">
            {errorMsg}
          </p>
        ) : null}

        {tags.length === 0 ? (
          <EmptyState embedded description={t('merchant.customers.emptyTags')} />
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border bg-background">
            {tags.map((tag) => (
              <li key={tag.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
                <span className="type-body font-medium text-foreground">#{tag.name}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t('merchant.customers.removeTagLabel', { name: tag.name })}
                  disabled={deleteMutation.isPending}
                  onClick={() => deleteMutation.mutate(tag.id)}
                  className="text-destructive hover:bg-destructive/10"
                >
                  <Trash2 className="size-4" aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </ModalDialog>
  );
}

function CustomerDetailModal({
  tenantKey,
  currency,
  customerId,
  allTags,
  onClose,
}: {
  tenantKey: string;
  currency: string;
  customerId: string;
  allTags: TagDto[];
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const lang = normalizeLanguage(i18n.language);

  const customerQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'customer-detail', customerId],
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/customers/{id}', {
        params: { path: { id: customerId } },
      });
      if (error || !data) {
        throw new Error('Failed to load customer');
      }
      return data;
    },
  });

  const ordersQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'customer-orders', customerId],
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/customers/{id}/orders', {
        params: { path: { id: customerId }, query: { page: 1, pageSize: 20 } },
      });
      if (error || !data) {
        throw new Error('Failed to load customer orders');
      }
      return data;
    },
  });

  const attachMutation = useMutation({
    mutationFn: async (tagId: string) => {
      const { error } = await apiClient.POST('/api/v1/merchant/customers/{id}/tags', {
        params: { path: { id: customerId } },
        body: { tagId },
      });
      if (error) {
        throw error;
      }
    },
    onSuccess: () => {
      triggerHaptic('selection');
      void queryClient.invalidateQueries({
        queryKey: ['merchant', tenantKey, 'customer-detail', customerId],
      });
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'customers'] });
    },
  });

  const detachMutation = useMutation({
    mutationFn: async (tagId: string) => {
      const { error } = await apiClient.DELETE('/api/v1/merchant/customers/{id}/tags/{tagId}', {
        params: { path: { id: customerId, tagId } },
      });
      if (error) {
        throw error;
      }
    },
    onSuccess: () => {
      triggerHaptic('selection');
      void queryClient.invalidateQueries({
        queryKey: ['merchant', tenantKey, 'customer-detail', customerId],
      });
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'customers'] });
    },
  });

  const customer = customerQuery.data;
  const attachedIds = useMemo(
    () => new Set((customer?.tags ?? []).map((tag) => tag.id)),
    [customer],
  );
  const chatHref = customer ? resolveChatHref(customer) : null;
  const orders = ordersQuery.data?.items ?? [];
  const ordersTotal = toNumber(ordersQuery.data?.total, 0);
  const tagsById = useMemo(() => new Map(allTags.map((tag) => [tag.id, tag])), [allTags]);
  const togglingTag = attachMutation.isPending || detachMutation.isPending;

  return (
    <ModalDialog
      open
      title={customer?.displayName ?? t('orders.guestCustomer')}
      onClose={onClose}
    >
      {customerQuery.isLoading ? (
        <SkeletonGroup variant="row" count={3} />
      ) : customerQuery.isError || !customer ? (
        <ErrorState onRetry={() => void customerQuery.refetch()} />
      ) : (
        <div className="space-y-4">
          {/* Profile header with the bold direct-chat CTA. */}
          <div className="space-y-3 rounded-lg border border-border bg-surface-elevated p-3">
            <div className="flex items-center gap-3">
              <div className="flex size-12 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
                <User className="size-6" aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="type-title truncate text-foreground">
                  {customer.displayName ?? t('orders.guestCustomer')}
                </p>
                {customer.telegramUsername ? (
                  <p className="type-caption font-semibold text-primary" dir="ltr">
                    @{customer.telegramUsername}
                  </p>
                ) : null}
                {customer.phone ? (
                  <p className="type-caption tabular-nums text-muted-foreground" dir="ltr">
                    {customer.phone}
                  </p>
                ) : null}
              </div>
            </div>

            {chatHref ? (
              <Button asChild className="w-full">
                <a href={chatHref} onClick={(event) => handleChatOpen(event, chatHref)}>
                  <MessageCircle className="size-4" aria-hidden="true" />
                  <span>{t('merchant.customers.directChatCta')}</span>
                </a>
              </Button>
            ) : null}

            <div className="grid grid-cols-2 gap-2 border-t border-border pt-2 text-xs">
              <div className="min-w-0 space-y-0.5">
                <p className="text-muted-foreground">
                  {t('merchant.customers.telegramIdValueLabel')}
                </p>
                <p className="tabular-nums font-semibold text-foreground" dir="ltr">
                  {formatNumber(customer.telegramUserId, lang, { useGrouping: false })}
                </p>
              </div>
              <div className="min-w-0 space-y-0.5">
                <p className="text-muted-foreground">{t('merchant.customers.memberSinceLabel')}</p>
                <p className="tabular-nums font-semibold text-foreground">
                  {formatDate(customer.createdAt, lang)}
                </p>
              </div>
            </div>

            {customer.notes ? (
              <p className="border-t border-border pt-2 text-sm text-foreground">
                {customer.notes}
              </p>
            ) : null}
          </div>

          {/* Tag management: one chip per tag, toggle attaches/detaches. */}
          <div className="space-y-2">
            <h3 className="type-body font-semibold text-foreground">
              {t('merchant.customers.customerTagsLabel')}
            </h3>
            {allTags.length === 0 ? (
              <p className="type-caption text-muted-foreground">
                {t('merchant.customers.emptyTags')}
              </p>
            ) : (
              <FilterChips<string>
                mode="multi"
                ariaLabel={t('merchant.customers.customerTagsLabel')}
                options={allTags.map((tag) => ({
                  value: tag.id,
                  label: `#${tagsById.get(tag.id)?.name ?? tag.name}`,
                  disabled: togglingTag,
                }))}
                selected={[...attachedIds]}
                onToggle={(tagId) => {
                  if (attachedIds.has(tagId)) {
                    detachMutation.mutate(tagId);
                  } else {
                    attachMutation.mutate(tagId);
                  }
                }}
              />
            )}
          </div>

          {/* Order history summary + rows. */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="type-body font-semibold text-foreground">
                {t('merchant.customers.orderHistoryTitle')}
              </h3>
              {ordersQuery.data ? (
                <span className="type-caption tabular-nums text-muted-foreground">
                  {t('merchant.customers.ordersCount', {
                    count: formatNumber(ordersTotal, lang),
                  })}
                </span>
              ) : null}
            </div>

            {ordersQuery.isLoading ? (
              <SkeletonGroup variant="row" count={2} />
            ) : ordersQuery.isError ? (
              <ErrorState onRetry={() => void ordersQuery.refetch()} />
            ) : orders.length === 0 ? (
              <EmptyState embedded description={t('merchant.customers.noOrders')} />
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border bg-background">
                {orders.map((order) => (
                  <li key={order.id} className="space-y-1 p-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="tabular-nums text-sm font-semibold text-foreground">
                        #{formatOrderCode(order.id, order.orderNumber, lang)}
                      </span>
                      <span className="tabular-nums text-sm font-bold text-primary">
                        {formatMoney(order.totalAmount, currency, lang)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                      <OrderStatusBadge status={order.status} />
                      <span className="type-caption tabular-nums">
                        {formatDate(order.placedAt, lang)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </ModalDialog>
  );
}
