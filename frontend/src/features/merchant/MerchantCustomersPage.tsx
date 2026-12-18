import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  Check,
  ChevronDown,
  Copy,
  Loader2,
  MessageCircle,
  Pencil,
  Phone,
  Plus,
  Search,
  Send,
  Tag,
  Trash2,
  User,
  Users,
  X,
} from '@/shared/ui/icons';
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
} from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { z } from 'zod';
// The hashed-tag isolate lives with the campaign rules that already own the
// bidi helpers (§4.3) — importing the module does not pull the composer in.
import { isolateBidi } from './campaigns/campaign-rules';
// v0.6.0-f2b — the campaigns entry button borrows the lazy v060 copy bundle, so the
// label stays out of the entry chunk (ADR-0019 §11.1).
import '@/shared/lib/i18n-v060';
import { useAuth } from '@/features/auth/auth-context';
import { apiClient, extractProblemCode, problemMessage } from '@/shared/api/client';
import {
  buildTelegramChatUrl,
  formatDate,
  formatMoney,
  formatNumber,
  formatOrderCode,
  formatOrderMoney,
  isValidOptionalPhone,
  isValidOptionalTelegramUsername,
  normalizePhoneToE164,
  normalizeTelegramUsername,
  toLatinDigits,
  toNumber,
} from '@/shared/lib/format';
import { cn } from '@/shared/lib/cn';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { usePermissions } from '@/features/auth/permissions';
import { copyTextToClipboard, openTelegramLink, triggerHaptic } from '@/shared/lib/telegram';
import { Badge } from '@/shared/ui/badge';
import { BottomSheet } from '@/shared/ui/bottom-sheet';
import { ConfirmDialog } from '@/shared/ui/confirm-dialog';
import { Button } from '@/shared/ui/button';
import { Card } from '@/shared/ui/card';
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
 * TASKS.md C4-10..C4-12 (chunk-4 wave C4-C) — merchant customers, orders grammar.
 *
 * The list is `main ol > li` rows with a 44 px expand button; the profile grid
 * that used to live in a `ModalDialog` renders inline in the expanded region
 * (same queries, same fields — the frozen `CustomerDto` still has no
 * `phoneNumber`, and its `stats` aggregate, added by D-W3, is rendered as a
 * compact row line plus a block in that region). The add/edit form moved
 * into a `BottomSheet` (single overlay arbiter) and tag management into an
 * inline panel — no modal remains on this page. The row quick action is a real
 * anchor so the audit marker (`a[href^="https://t.me/"]`) matches the DOM;
 * `resolveChatHref` is unchanged: username → `https://t.me/<username>`, phone →
 * `https://t.me/+<e164>`, else the numeric Telegram id. W6-3 adds an on-demand
 * handle refresh behind both chat surfaces (see `useDirectChatAction`).
 * Mutations stay non-optimistic with inline `role="status"` errors, and every
 * query key keeps its tenant prefix.
 */

type CustomerDto = components['schemas']['CustomerDto'];
type PagedCustomerDto = components['schemas']['PagedResultOfCustomerDto'];
type CustomerStats = components['schemas']['CustomerStatsDto'];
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

/**
 * Primary deep link (W5-4): username → `https://t.me/<username>`, then a
 * registered phone → `https://t.me/+<e164 digits>`, and the numeric Telegram id
 * last (`tg://user?id=<id>`). The phone button below uses the same helper.
 */
function resolveChatHref(customer: ChatTarget): string {
  const username = customer.telegramUsername
    ? normalizeTelegramUsername(customer.telegramUsername)
    : '';
  if (username) {
    return buildTelegramChatUrl(username, customer.telegramUserId);
  }
  const phoneHref = resolvePhoneChatHref(customer);
  if (phoneHref) {
    return phoneHref;
  }
  return buildTelegramChatUrl(null, customer.telegramUserId);
}

/** Secondary "chat by phone" link: `https://t.me/+<e164 digits>` when a phone exists. */
function resolvePhoneChatHref(customer: ChatTarget): string | null {
  if (!customer.phone) {
    return null;
  }
  const phone = normalizePhoneToE164(customer.phone);
  if (!phone) {
    return null;
  }
  return `https://t.me/+${phone.replace(/^\+/, '')}`;
}

/**
 * W5-4 — #30 routed a `tg://` link through `WebApp.openLink`, and Android's
 * WebView rejects every non-http(s) scheme there: the tap fired the haptic and
 * then died, which reads as “short vibration, no chat”. Only `https://t.me/…`
 * now goes to the bridge, through `openTelegramLink` (synchronous, inside the
 * gesture; it falls back to `window.open` when there is no bridge). A
 * `tg://user?id=…` link is left to the anchor's own navigation — the one path
 * the client's WebViewClient resolves.
 */
function handleChatOpen(event: MouseEvent<HTMLAnchorElement>, href: string): void {
  triggerHaptic('light');

  if (!href.startsWith('https://t.me/')) {
    return;
  }

  event.preventDefault();
  openTelegramLink(href);
}

type ChatCustomer = ChatTarget & { id: string; displayName: string | null };

/**
 * W6-3 — client-side mirror of the server cooldown: at most one live Bot API
 * read per customer per five minutes, shared by the row icon and the card CTA.
 */
const TELEGRAM_REFRESH_COOLDOWN_MS = 5 * 60 * 1000;
const telegramRefreshedAt = new Map<string, number>();

function claimTelegramRefresh(customerId: string): boolean {
  const last = telegramRefreshedAt.get(customerId);
  if (last !== undefined && Date.now() - last < TELEGRAM_REFRESH_COOLDOWN_MS) {
    return false;
  }
  telegramRefreshedAt.set(customerId, Date.now());
  return true;
}

/**
 * W6-3 — `POST …/refresh-telegram` is the only way to learn a handle the shop
 * never captured. It answers with the database value (a bare handle or null)
 * plus `synced`. Every failure — a 404 for an id outside the tenant, a timeout,
 * an unconfigured token — stays silent on purpose: the tap keeps the cached
 * handle instead of surfacing an error the merchant cannot act on.
 */
async function readTelegramHandle(customerId: string): Promise<string | null> {
  try {
    const { data, error } = await apiClient.POST(
      '/api/v1/merchant/customers/{id}/refresh-telegram',
      { params: { path: { id: customerId } } },
    );
    if (error || !data?.telegramUsername) {
      return null;
    }
    return normalizeTelegramUsername(data.telegramUsername) || null;
  } catch {
    return null;
  }
}

/**
 * Merges a live handle into both cached surfaces (the paged list and the
 * expanded row's detail) so the next tap resolves `https://t.me/<handle>`
 * without a refetch.
 */
function mergeTelegramHandle(
  queryClient: QueryClient,
  tenantKey: string,
  customerId: string,
  username: string,
): void {
  queryClient.setQueriesData<PagedCustomerDto>(
    { queryKey: ['merchant', tenantKey, 'customers'] },
    (current) => {
      if (!current || !Array.isArray(current.items)) {
        return current;
      }
      const patchable = current.items.some(
        (item) => item.id === customerId && item.telegramUsername !== username,
      );
      if (!patchable) {
        return current;
      }
      return {
        ...current,
        items: current.items.map((item) =>
          item.id === customerId ? { ...item, telegramUsername: username } : item,
        ),
      };
    },
  );
  queryClient.setQueriesData<CustomerDto>(
    { queryKey: ['merchant', tenantKey, 'customer-detail', customerId] },
    (current) =>
      current && current.telegramUsername !== username
        ? { ...current, telegramUsername: username }
        : current,
  );
}

/**
 * W6-3 — one handler for the row icon and the card CTA.
 *
 * A customer with a cached handle (or a registered phone) opens the cached
 * `https://t.me/…` link synchronously inside the tap and refreshes the cache in
 * the background only (5-minute cooldown, never a second navigation). A
 * numeric-id customer has no link Telegram can resolve by name, so the tap asks
 * the Bot API first: spinner → `openTelegramLink('https://t.me/<handle>')`, and
 * when the read still returns nothing the `tg://user?id=…` link stays the
 * fallback.
 */
function useDirectChatAction({ tenantKey, customer }: { tenantKey: string; customer: ChatCustomer }) {
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const inFlightRef = useRef(false);

  const cachedHandle = customer.telegramUsername
    ? normalizeTelegramUsername(customer.telegramUsername)
    : '';
  const href = resolveChatHref(customer);
  // A handle or a registered phone already gives a link the client can open.
  const opensFromCache = !href.startsWith('tg://');

  const rememberHandle = useCallback(
    (handle: string) => mergeTelegramHandle(queryClient, tenantKey, customer.id, handle),
    [queryClient, tenantKey, customer.id],
  );

  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    triggerHaptic('light');
    event.preventDefault();

    if (inFlightRef.current) {
      return;
    }

    if (opensFromCache) {
      // No `await` before this call: the tap must never become a dead button.
      openTelegramLink(href);
      if (!cachedHandle || !claimTelegramRefresh(customer.id)) {
        return;
      }
      void readTelegramHandle(customer.id).then((handle) => {
        // The cached link already opened in this gesture, so a changed handle
        // only refreshes the cache — the tap never opens the chat twice.
        if (handle && handle.toLowerCase() !== cachedHandle.toLowerCase()) {
          rememberHandle(handle);
        }
      });
      return;
    }

    inFlightRef.current = true;
    setRefreshing(true);
    void readTelegramHandle(customer.id)
      .then((handle) => {
        if (handle) {
          rememberHandle(handle);
          openTelegramLink(buildTelegramChatUrl(handle, customer.telegramUserId));
          return;
        }
        // Still no handle: fall back to the numeric-id deep link. The helper
        // sends `tg://` through `location.href` — never `WebApp.openLink`,
        // which Android's WebView rejects.
        openTelegramLink(href);
      })
      .finally(() => {
        inFlightRef.current = false;
        setRefreshing(false);
      });
  };

  return { href, refreshing, onClick };
}

/** The row quick action: a real `a[href^="https://t.me/"]`, a button while busy. */
function CustomerRowChatAction({
  tenantKey,
  customer,
}: {
  tenantKey: string;
  customer: ChatCustomer;
}) {
  const { t } = useTranslation();
  const chat = useDirectChatAction({ tenantKey, customer });

  if (chat.refreshing) {
    return (
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="shrink-0"
        disabled
        aria-label={t('merchant.customers.refreshingTelegram')}
      >
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
      </Button>
    );
  }

  return (
    <Button asChild variant="outline" size="icon" className="shrink-0">
      <a
        href={chat.href}
        onClick={chat.onClick}
        aria-label={t('merchant.customers.directChatFor', {
          name: customer.displayName ?? t('orders.guestCustomer'),
        })}
      >
        <MessageCircle className="size-4 text-primary-text" aria-hidden="true" />
      </a>
    </Button>
  );
}

/** The expanded card's «چت مستقیم» CTA — same handler, same cooldown. */
function DirectChatCta({ tenantKey, customer }: { tenantKey: string; customer: ChatCustomer }) {
  const { t } = useTranslation();
  const chat = useDirectChatAction({ tenantKey, customer });

  if (chat.refreshing) {
    return (
      <Button
        type="button"
        className="w-full"
        disabled
        aria-label={t('merchant.customers.refreshingTelegram')}
      >
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        <span>{t('merchant.customers.refreshingTelegram')}</span>
      </Button>
    );
  }

  return (
    <Button asChild className="w-full">
      <a href={chat.href} onClick={chat.onClick}>
        <MessageCircle className="size-4" aria-hidden="true" />
        <span>{t('merchant.customers.directChatCta')}</span>
      </a>
    </Button>
  );
}

/**
 * D-W3 — the compact stats line under a customer's row header. The count always
 * renders; a customer with no orders reads «هنوز خریدی ثبت نشده» instead of a
 * `0` total. The money run is `<bdi>` (never `dir="ltr"`, see the skill) with
 * `shrink-0`, so a long total can only push the count label to truncate, never
 * wrap the line at 375 px. `stats.currency` — the shop currency the API
 * normalised the total to — is the only unit used here.
 */
function CustomerStatsLine({ stats, lang }: { stats: CustomerStats | undefined; lang: string }) {
  const { t } = useTranslation();
  const orderCount = toNumber(stats?.orderCount, 0);

  return (
    <p className="flex items-center justify-between gap-2 text-caption tabular-nums text-muted-foreground">
      <span className="min-w-0 truncate">
        {t('merchant.customers.statsOrders')}{' '}
        <span className="font-semibold text-foreground">{formatNumber(orderCount, lang)}</span>
      </span>
      <span className="shrink-0 whitespace-nowrap">
        {orderCount > 0 && stats ? (
          <>
            {t('merchant.customers.statsTotal')}{' '}
            <bdi className="font-semibold text-foreground">
              {formatMoney(stats.totalSpent, stats.currency, lang)}
            </bdi>
          </>
        ) : (
          t('merchant.customers.statsNone')
        )}
      </span>
    </p>
  );
}

export function MerchantCustomersPage() {
  const { t, i18n } = useTranslation();
  const { session } = useAuth();
  // v0.8.0 §7.2 — `customers.manage` paints the create/edit/tag controls;
  // `campaigns.manage` paints the campaigns entry. The list, the detail region,
  // the order history and the search stay: the route already requires
  // `customers.read`.
  const { can } = usePermissions();
  const canManageCustomers = can('customers.manage');
  const canCampaigns = can('campaigns.manage');
  const activeShop = session?.activeTenant;
  const tenantKey = activeShop?.id ?? 'none';
  const lang = normalizeLanguage(i18n.language);

  const [searchTerm, setSearchTerm] = useState('');
  const [selectedTagId, setSelectedTagId] = useState<string | undefined>(undefined);
  const [page, setPage] = useState(1);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [sheet, setSheet] = useState<{ open: boolean; editing: CustomerDto | null }>({
    open: false,
    editing: null,
  });
  const [tagsPanelOpen, setTagsPanelOpen] = useState(false);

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
  // W6-2 — the footer only exists when there is a second page; otherwise the
  // `border-t px-3 py-2` wrapper left a hairline + 8–12 px band under the last row.
  const customersTotal = toNumber(customersQuery.data?.total, 0);
  const customersPageSize = toNumber(customersQuery.data?.pageSize, 20);

  const openAddSheet = () => setSheet({ open: true, editing: null });
  const openEditSheet = (customer: CustomerDto) => setSheet({ open: true, editing: customer });
  const closeSheet = () => setSheet({ open: false, editing: null });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-section-title text-foreground">{t('merchant.customers.title')}</h1>
        <div className="flex flex-wrap items-center gap-2">
          {canCampaigns ? (
            <Button asChild variant="outline" size="sm">
              <Link to="/merchant/campaigns">
                <Send className="size-4" aria-hidden="true" />
                <span>{t('merchant.campaigns.entryLink')}</span>
              </Link>
            </Button>
          ) : null}
          {canManageCustomers ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setTagsPanelOpen((open) => !open)}
                aria-expanded={tagsPanelOpen}
                aria-controls="customers-tags-panel"
              >
                <Tag className="size-4" aria-hidden="true" />
                <span>{t('merchant.customers.manageTags')}</span>
              </Button>
              <Button type="button" size="sm" onClick={openAddSheet}>
                <Plus className="size-4" aria-hidden="true" />
                <span>{t('merchant.customers.newCustomer')}</span>
              </Button>
            </>
          ) : null}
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
          className="ps-9 pe-11 text-start"
        />
        {/* Wave 9 §3.3 — the page's own clear control is the only one: the base layer
            hides the WebView's `::-webkit-search-cancel-button`. */}
        {searchTerm ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t('orders.searchClear')}
            onClick={() => {
              setSearchTerm('');
              setPage(1);
            }}
            className="absolute end-0 top-1/2 -translate-y-1/2 text-muted-foreground"
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      {tags.length > 0 ? (
        /* `#VIP`, never `VIP#`: `#` is Neutral and jumps to the wrong side of the run
           inside an RTL chip. Isolating the hashed tag keeps the order without string
           surgery (§4.3). */
        <FilterChips<string>
          mode="single"
          ariaLabel={t('merchant.customers.filterTagLabel')}
          options={tags.map((tag) => ({
            value: tag.id,
            label: isolateBidi(`#${tag.name}`),
          }))}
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

      {tagsPanelOpen && canManageCustomers ? (
        <TagManagerPanel tenantKey={tenantKey} tags={tags} />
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
            canManageCustomers ? (
              <Button type="button" size="sm" onClick={openAddSheet}>
                <Plus className="size-4" aria-hidden="true" />
                <span>{t('merchant.customers.newCustomer')}</span>
              </Button>
            ) : undefined
          }
        />
      ) : (
        <Card className="overflow-hidden p-0">
          <ol className="divide-y divide-border">
            {customers.map((customer) => {
              const isOpen = expandedId === customer.id;
              const customerTags = dedupeById(customer.tags ?? []);
              return (
                <li key={customer.id} className="space-y-3 p-3">
                  <div className="flex items-start gap-2">
                    <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-muted text-primary-text">
                      <User className="size-5" aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <p
                        id={`customers-row-${customer.id}`}
                        className="truncate font-semibold text-foreground"
                      >
                        {customer.displayName ?? t('orders.guestCustomer')}
                      </p>
                      <p className="text-caption flex flex-wrap items-center gap-x-2 text-muted-foreground">
                        {customer.telegramUsername ? (
                          <span className="font-medium text-primary-text" dir="ltr">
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
                    {/* W6-3 — the quick action is still a real anchor
                        (username → https://t.me/<u>, phone → https://t.me/+<digits>,
                        id only → tg://user?id=…); the shared handler refreshes a
                        missing handle on demand and swaps to a busy button. */}
                    <CustomerRowChatAction tenantKey={tenantKey} customer={customer} />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={() => setExpandedId(isOpen ? null : customer.id)}
                      aria-expanded={isOpen}
                      aria-controls={`customers-detail-${customer.id}`}
                      aria-label={t('merchant.customers.detailsButton')}
                    >
                      {/* Disclosure flip is vertical and direction-neutral in both scripts. */}
                      <ChevronDown
                        className={cn('size-4', isOpen && 'rotate-180')}
                        aria-hidden="true"
                      />
                    </Button>
                  </div>

                  {/* D-W3 — the compact purchase-stats line, full row width so
                      neither column re-wraps at 375 px. */}
                  <CustomerStatsLine stats={customer.stats} lang={lang} />

                  {customerTags.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {customerTags.map((tag) => (
                        /* `dir="ltr"` + isolate: the badge is a single hashed tag, so
                           `#VIP` must not render as `VIP#` in an RTL list. */
                        <Badge
                          key={tag.id}
                          variant="secondary"
                          dir="ltr"
                          className="[unicode-bidi:isolate]"
                        >
                          #{tag.name}
                        </Badge>
                      ))}
                    </div>
                  ) : null}

                  {isOpen ? (
                    <div
                      id={`customers-detail-${customer.id}`}
                      role="region"
                      aria-labelledby={`customers-row-${customer.id}`}
                      className="border-t border-border pt-3"
                    >
                      <CustomerDetailRegion
                        tenantKey={tenantKey}
                        customerId={customer.id}
                        allTags={tags}
                        canManage={canManageCustomers}
                        onEdit={openEditSheet}
                      />
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>

          {customersTotal > customersPageSize ? (
            <div className="border-t border-border px-3 py-2">
              <Pagination
                page={toNumber(customersQuery.data?.page, 1)}
                pageSize={customersPageSize}
                total={customersTotal}
                onPageChange={setPage}
              />
            </div>
          ) : null}
        </Card>
      )}

      {sheet.open && canManageCustomers ? (
        <CustomerFormSheet
          tenantKey={tenantKey}
          editing={sheet.editing}
          onClose={closeSheet}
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

/** Add/edit surface (C4-11): one BottomSheet for both, the modal path is gone. */
function CustomerFormSheet({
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
          : problemMessage(err, t),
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
    <BottomSheet
      open
      size="tall"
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
                telegramIdError ? 'text-caption text-destructive' : 'text-caption text-muted-foreground'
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
            <p className="text-caption text-destructive">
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
            <p className="text-caption text-destructive">{t('merchant.customers.validationPhone')}</p>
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
            role="status"
            className="rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {serverError}
          </p>
        ) : null}

        <div className="flex flex-col-reverse gap-2 pb-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={onClose} className="w-full sm:w-auto">
            {t('common.cancel')}
          </Button>
          <Button type="submit" disabled={mutation.isPending} className="w-full sm:w-auto">
            {mutation.isPending ? t('common.saving') : t('common.save')}
          </Button>
        </div>
      </form>
    </BottomSheet>
  );
}

/** Inline tag-management surface (C4-11): create/delete via the existing endpoints. */
function TagManagerPanel({ tenantKey, tags }: { tenantKey: string; tags: TagDto[] }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [deleteTagId, setDeleteTagId] = useState<string | null>(null);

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
          : problemMessage(err, t),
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
    <div
      id="customers-tags-panel"
      className="space-y-3 rounded-control border border-border bg-card p-3"
    >
      <h2 className="text-body font-semibold text-foreground">{t('merchant.customers.tagsTitle')}</h2>

      <form onSubmit={handleSubmit} className="flex items-center gap-2">
        <Input
          className="min-w-0"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('merchant.customers.newTagPlaceholder')}
          aria-label={t('merchant.customers.newTagPlaceholder')}
          maxLength={60}
        />
        <Button type="submit" className="min-h-11 shrink-0" disabled={createMutation.isPending || !name.trim()}>
          {t('merchant.customers.addTag')}
        </Button>
      </form>

      {errorMsg ? (
        <p role="status" className="text-xs text-destructive">
          {errorMsg}
        </p>
      ) : null}

      {tags.length === 0 ? (
        <EmptyState embedded description={t('merchant.customers.emptyTags')} />
      ) : (
        <ul className="divide-y divide-border rounded-control border border-border bg-background">
          {tags.map((tag) => (
            <li key={tag.id} className="flex items-center justify-between gap-2 px-3 py-1.5">
              <span className="text-body font-medium text-foreground">#{tag.name}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t('merchant.customers.removeTagLabel', { name: tag.name })}
                disabled={deleteMutation.isPending}
                onClick={() => setDeleteTagId(tag.id)}
                className="text-destructive hover:bg-destructive/10"
              >
                <Trash2 className="size-4" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={deleteTagId !== null}
        title={t('merchant.customers.removeTagLabel', { name: tags.find((tag) => tag.id === deleteTagId)?.name ?? '' })}
        description={t('merchant.customers.deleteTagConfirmation')}
        busy={deleteMutation.isPending}
        onCancel={() => setDeleteTagId(null)}
        onConfirm={() => {
          if (deleteTagId) deleteMutation.mutate(deleteTagId, { onSettled: () => setDeleteTagId(null) });
        }}
      />
    </div>
  );
}

/**
 * The expanded-row detail, moved from the deleted `CustomerDetailModal`. The
 * row header is the region's label; the grid keeps the existing customer info
 * plus the paged order rows from `GET /merchant/customers/{id}/orders`.
 */
function CustomerDetailRegion({
  tenantKey,
  customerId,
  allTags,
  canManage,
  onEdit,
}: {
  tenantKey: string;
  customerId: string;
  allTags: TagDto[];
  /** `customers.manage` — the edit button and the tag toggles are mutations. */
  canManage: boolean;
  onEdit: (customer: CustomerDto) => void;
}) {
  const { t, i18n } = useTranslation();
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const lang = normalizeLanguage(i18n.language);
  const shopCurrency = session?.activeTenant?.currency ?? 'IRT';
  const [copiedTelegramId, setCopiedTelegramId] = useState(false);
  const [detachTagId, setDetachTagId] = useState<string | null>(null);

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
  const phoneChatHref = customer ? resolvePhoneChatHref(customer) : null;
  const telegramUsername = customer?.telegramUsername
    ? normalizeTelegramUsername(customer.telegramUsername)
    : '';
  const orders = ordersQuery.data?.items ?? [];
  const ordersTotal = toNumber(ordersQuery.data?.total, 0);
  const tagsById = useMemo(() => new Map(allTags.map((tag) => [tag.id, tag])), [allTags]);
  const togglingTag = attachMutation.isPending || detachMutation.isPending;

  /** W5-4 — the icon copies exactly the value the row shows, haptic included. */
  const copyTelegramId = async () => {
    const value = telegramUsername ? `@${telegramUsername}` : String(customer?.telegramUserId ?? '');
    const ok = await copyTextToClipboard(value);
    triggerHaptic(ok ? 'success' : 'error');
    if (!ok) {
      return;
    }
    setCopiedTelegramId(true);
    window.setTimeout(() => setCopiedTelegramId(false), 2000);
  };

  if (customerQuery.isLoading) {
    return <SkeletonGroup variant="row" count={3} />;
  }

  if (customerQuery.isError || !customer) {
    return <ErrorState onRetry={() => void customerQuery.refetch()} />;
  }

  // D-W3 — a payload cached before the field existed carries no `stats`; the
  // empty shape keeps the block readable and falls back to the shop currency.
  const stats: CustomerStats = customer.stats ?? {
    orderCount: 0,
    totalSpent: 0,
    currency: shopCurrency,
    lastOrderAt: null,
    unconvertedOrderCount: 0,
  };
  const hasOrders = toNumber(stats.orderCount, 0) > 0;
  const unconvertedCount = toNumber(stats.unconvertedOrderCount, 0);

  return (
    <div className="space-y-4">
      {/* Profile header with the bold direct-chat CTA and the edit entry. */}
      <div className="space-y-3 rounded-control border border-border bg-muted p-3">
        <div className="flex items-center gap-3">
          <div className="flex size-12 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary-text">
            <User className="size-6" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="text-section-title truncate text-foreground">
              {customer.displayName ?? t('orders.guestCustomer')}
            </p>
            {customer.phone ? (
              <p className="text-caption tabular-nums text-muted-foreground" dir="ltr">
                {customer.phone}
              </p>
            ) : null}
          </div>
          {canManage ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onEdit(customer)}
            >
              <Pencil className="size-3.5" aria-hidden="true" />
              <span>{t('common.edit')}</span>
            </Button>
          ) : null}
        </div>

        {/* W6-3 — the bold CTA shares the row's handler: cached handle opens
            synchronously, a numeric id refreshes first. */}
        <DirectChatCta tenantKey={tenantKey} customer={customer} />

        {/* W4-8 — a registered phone is a second, independent chat path: the
            primary link never carries `tel:`, so an id-only customer is not
            rerouted to a dialer. */}
        {phoneChatHref ? (
          <Button asChild variant="outline" className="w-full">
            <a href={phoneChatHref} onClick={(event) => handleChatOpen(event, phoneChatHref)}>
              <Phone className="size-4" aria-hidden="true" />
              <span>{t('merchant.customers.chatByPhone')}</span>
            </a>
          </Button>
        ) : null}

        {/* Each column aligns label and value at its own start edge; the LTR run is
            isolated on the value span only, so it can never drag the block box. */}
        <div className="grid grid-cols-2 gap-2 border-t border-border pt-2 text-xs sm:gap-3">
          <div className="flex min-w-0 flex-col items-start gap-0.5 text-start">
            <p className="text-muted-foreground">
              {t('merchant.customers.telegramIdValueLabel')}
            </p>
            {/* W6-1 — the value and its copy control are one inline row: the icon
                follows the value on the end side and can never wrap below it or
                land on the wrong edge in RTL. The 44 px box is `size="icon"`. */}
            <div className="inline-flex min-w-0 max-w-full items-center gap-1.5">
              {telegramUsername ? (
                <span
                  dir="ltr"
                  className="min-w-0 truncate font-semibold text-foreground [unicode-bidi:isolate]"
                >
                  @{telegramUsername}
                </span>
              ) : (
                <span
                  dir="ltr"
                  className="min-w-0 truncate font-semibold tabular-nums text-foreground [unicode-bidi:isolate]"
                >
                  {formatNumber(customer.telegramUserId, lang, { useGrouping: false })}
                </span>
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="shrink-0"
                aria-label={
                  copiedTelegramId
                    ? t('merchant.linkCopied')
                    : telegramUsername
                      ? t('merchant.customers.copyUsername')
                      : t('merchant.customers.copyTelegramId')
                }
                onClick={() => void copyTelegramId()}
              >
                {copiedTelegramId ? (
                  <Check className="size-4 text-success-foreground" aria-hidden="true" />
                ) : (
                  <Copy className="size-4" aria-hidden="true" />
                )}
              </Button>
            </div>
          </div>
          <div className="flex min-w-0 flex-col items-start gap-0.5 text-start">
            <p className="text-muted-foreground">{t('merchant.customers.memberSinceLabel')}</p>
            <span className="min-w-0 max-w-full truncate self-start text-start font-semibold tabular-nums text-foreground">
              {formatDate(customer.createdAt, lang)}
            </span>
          </div>
        </div>

        {/* W5-4 — one hint, identical for a @username and an id-only customer. */}
        <p className="text-caption text-muted-foreground">
          {t('merchant.customers.copyTelegramIdHint')}
        </p>
        <p role="status" className="sr-only">
          {copiedTelegramId ? t('merchant.linkCopied') : ''}
        </p>

        {customer.notes ? (
          <p className="border-t border-border pt-2 text-sm text-foreground">
            {customer.notes}
          </p>
        ) : null}
      </div>

      {/* D-W3 — purchase stats: the count, the currency-normalised total and the
          last purchase date. The total is always labelled with `stats.currency`
          (the shop currency the API normalised to), never the cached shop value;
          `statsNone` stands in for a customer with no orders, and the
          unconverted hint is plain wrapping copy, never truncated. */}
      <div className="space-y-2">
        <h3 className="text-body font-semibold text-foreground">
          {t('merchant.customers.statsTitle')}
        </h3>
        <dl className="grid grid-cols-2 gap-2 rounded-control border border-border bg-background p-3 text-xs">
          <div className="flex min-w-0 flex-col items-start gap-0.5 text-start">
            <dt className="text-muted-foreground">{t('merchant.customers.statsOrders')}</dt>
            <dd className="font-semibold tabular-nums text-foreground">
              {formatNumber(stats.orderCount, lang)}
            </dd>
          </div>
          <div className="flex min-w-0 flex-col items-start gap-0.5 text-start">
            <dt className="text-muted-foreground">{t('merchant.customers.statsTotal')}</dt>
            <dd className="min-w-0 max-w-full font-semibold tabular-nums text-foreground">
              {hasOrders ? (
                <bdi>{formatMoney(stats.totalSpent, stats.currency, lang)}</bdi>
              ) : (
                t('merchant.customers.statsNone')
              )}
            </dd>
          </div>
          <div className="flex min-w-0 flex-col items-start gap-0.5 text-start">
            <dt className="text-muted-foreground">{t('merchant.customers.statsLastOrder')}</dt>
            <dd className="font-semibold tabular-nums text-foreground">
              {hasOrders && stats.lastOrderAt
                ? formatDate(stats.lastOrderAt, lang)
                : t('merchant.customers.statsNone')}
            </dd>
          </div>
        </dl>
        {unconvertedCount > 0 ? (
          <p className="text-caption text-muted-foreground">
            {t('merchant.customers.statsUnconverted', {
              count: formatNumber(unconvertedCount, lang),
            })}
          </p>
        ) : null}
      </div>

      {/* Tag management: one chip per tag, toggle attaches/detaches. */}
      <div className="space-y-2">
        <h3 className="text-body font-semibold text-foreground">
          {t('merchant.customers.customerTagsLabel')}
        </h3>
        {allTags.length === 0 ? (
          <p className="text-caption text-muted-foreground">
            {t('merchant.customers.emptyTags')}
          </p>
        ) : canManage ? (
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
                setDetachTagId(tagId);
              } else {
                attachMutation.mutate(tagId);
              }
            }}
          />
        ) : attachedIds.size === 0 ? (
          <p className="text-caption text-muted-foreground">
            {t('merchant.customers.emptyTags')}
          </p>
        ) : (
          /* Without `customers.manage` the tags are read-only: the chip row is a
             mutation surface, so it is replaced by the attached tag badges. */
          <div className="flex flex-wrap gap-1.5">
            {[...attachedIds].map((tagId) => (
              <Badge key={tagId} variant="secondary" dir="ltr" className="[unicode-bidi:isolate]">
                #{tagsById.get(tagId)?.name ?? ''}
              </Badge>
            ))}
          </div>
        )}
      </div>

      {/* Order history summary + rows. */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-body font-semibold text-foreground">
            {t('merchant.customers.orderHistoryTitle')}
          </h3>
          {ordersQuery.data ? (
            <span className="text-caption tabular-nums text-muted-foreground">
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
          <ul className="divide-y divide-border rounded-control border border-border bg-background">
            {orders.map((order) => (
              <li key={order.id} className="space-y-1 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="tabular-nums text-sm font-semibold text-foreground">
                    #{formatOrderCode(order.id, order.orderNumber, lang)}
                  </span>
                  <span className="tabular-nums text-sm font-bold text-primary-text">
                    {/*
                      W3-7: the row formats with the order's own currency snapshot
                      against the shop's current unit, so a legacy IRR order in an
                      IRT shop renders the converted amount — the same string the
                      dashboard shows (ADR-0002 §3.1).
                    */}
                    {formatOrderMoney(order.totalAmount, order.currency, shopCurrency, lang)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                  <OrderStatusBadge status={order.status} />
                  <span className="text-caption tabular-nums">
                    {formatDate(order.placedAt, lang)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <ConfirmDialog
        open={detachTagId !== null}
        title={t('merchant.customers.removeTagLabel', {
          name: tagsById.get(detachTagId ?? '')?.name ?? '',
        })}
        description={t('merchant.customers.detachTagConfirmation')}
        busy={detachMutation.isPending}
        onCancel={() => setDetachTagId(null)}
        onConfirm={() => {
          if (detachTagId) detachMutation.mutate(detachTagId, { onSettled: () => setDetachTagId(null) });
        }}
      />
    </div>
  );
}
