import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Image as ImageIcon, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { buildOpenInTelegramUrl } from '@/app/tma-entry';
import { useAuth } from '@/features/auth/auth-context';
import { apiClient, problemMessage } from '@/shared/api/client';
import { uploadDefaultProductImage, uploadShopLogo } from '@/shared/api/uploads';
import {
  formatMoney,
  isValidOptionalPhone,
  isValidOptionalTelegramUsername,
  normalizeTelegramUsername,
  toLatinDigits,
  toNumber,
} from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { copyTextToClipboard, openTelegramLink, triggerHaptic } from '@/shared/lib/telegram';
import { Badge } from '@/shared/ui/badge';
import { BottomSheet } from '@/shared/ui/bottom-sheet';
import { Button } from '@/shared/ui/button';
import { Card, CardDescription, CardHeader, CardTitle } from '@/shared/ui/card';
import { ConfirmDialog } from '@/shared/ui/confirm-dialog';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { Select } from '@/shared/ui/select';
import { ErrorState, LoadingState } from '@/shared/ui/state-views';
import { Switch } from '@/shared/ui/switch';
import { Textarea } from '@/shared/ui/textarea';
import type { components } from '@/types/api';
import { parseSettingDisplayValue, serializeSettingValue } from './merchant-state';
import { CurrencyChangeWizard } from './CurrencyChangeWizard';
import { ShippingMethodModal } from './ShippingMethodModal';

type MerchantShopDto = components['schemas']['MerchantShopDto'];
type UpdateShopBody = components['schemas']['UpdateMerchantShopRequest'];
type ShopSettingDto = components['schemas']['ShopSettingDto'];
type ShippingMethodDto = components['schemas']['ShippingMethodDto'];

interface CustomSettingRow {
  id: string;
  key: string;
  value: string;
}

/** W6-8 — one Telegram support account; `label` is optional merchant copy. */
interface SupportAccountRow {
  id: string;
  label: string;
  username: string;
}

/** W6-8 — the structured contact-channels block of `ShopSetting` keys. */
interface ContactChannels {
  phone: string;
  email: string;
  channel: string;
  instagram: string;
  website: string;
  hours: string;
  address: string;
}

/** Inline form feedback: one banner component for every section (DESIGN_SPEC §6.7). */
type Msg = { ok: boolean; text: string };
type ShopSection = 'profile' | 'checkout';

/**
 * W6-8 — every structured key the shop-info section renders itself. A row with one
 * of these names would be stored twice (once structured, once as a custom field)
 * and the storefront projection only reads the structured copy.
 */
const KNOWN_KEYS = new Set([
  'support_telegram',
  'support_telegram_accounts',
  'support_phone',
  'support_email',
  'telegram_channel',
  'instagram',
  'website',
  'working_hours',
  'shop_address',
  'store_bio',
  'shipping_note',
]);

/** W6-8 caps, mirrored from the `ShopSetting` contract. */
const SUPPORT_ACCOUNT_LIMIT = 5;
const SUPPORT_ACCOUNT_LABEL_MAX = 40;
const SUPPORT_PHONE_MAX = 32;
const SUPPORT_EMAIL_MAX = 254;
const SUPPORT_HANDLE_MAX = 64;
const SUPPORT_WEBSITE_MAX = 300;
const SUPPORT_HOURS_MAX = 200;
const SUPPORT_ADDRESS_MAX = 300;
const SUPPORT_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SUPPORT_WEBSITE_PATTERN = /^https:\/\/[^\s.]+\.[^\s]+$/;

const EMPTY_CONTACT: ContactChannels = {
  phone: '',
  email: '',
  channel: '',
  instagram: '',
  website: '',
  hours: '',
  address: '',
};

const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const IMAGE_ACCEPT = ALLOWED_IMAGE_TYPES.join(',');
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * W4-6 — the storefront projection normalizes and then drops reserved keys, so a row
 * this predicate rejects could never be published. Reject it at save time instead of
 * storing a field the shop can never read.
 */
const PUBLIC_SETTING_KEY = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const RESERVED_SEGMENT = /^(internal|secret|token|key|password)/;

function normalizeSettingKey(raw: string): string {
  return raw.trim().toLowerCase();
}

function isPublishableSettingKey(key: string): boolean {
  if (!PUBLIC_SETTING_KEY.test(key) || key.startsWith('_')) {
    return false;
  }
  return !key.split(/[._-]/).some((segment) => RESERVED_SEGMENT.test(segment));
}

/**
 * W6-8 — `support_telegram_accounts` is a JSON array inside a setting value, so it is
 * parsed defensively: a hand-written or legacy value can never break this page.
 */
function toSupportAccountRow(value: unknown, index: number): SupportAccountRow | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const username = typeof record.username === 'string' ? record.username : '';
  if (!username.trim()) {
    return null;
  }
  const label = typeof record.label === 'string' ? record.label : '';
  return {
    id: `acct-${index}-${username}`,
    label: label.slice(0, SUPPORT_ACCOUNT_LABEL_MAX),
    username,
  };
}

/**
 * W6-8 — reads the account list, falling back to the legacy `support_telegram` handle
 * as a single unlabelled row (the same fallback the storefront projection applies).
 * One empty row is always present so the handle field is never hidden from the merchant.
 */
function parseSupportAccounts(rawValue: string, legacyHandle: string): SupportAccountRow[] {
  const rows: SupportAccountRow[] = [];
  try {
    const parsed: unknown = JSON.parse(rawValue);
    if (Array.isArray(parsed)) {
      for (const entry of parsed.slice(0, SUPPORT_ACCOUNT_LIMIT)) {
        const row = toSupportAccountRow(entry, rows.length);
        if (row) {
          rows.push(row);
        }
      }
    }
  } catch {
    // Malformed JSON behaves like an empty list; the legacy key still applies.
  }
  if (rows.length === 0 && legacyHandle.trim()) {
    rows.push({ id: 'acct-legacy', label: '', username: legacyHandle.trim() });
  }
  return rows.length > 0 ? rows : [{ id: 'acct-empty', label: '', username: '' }];
}

function createSupportAccountRow(): SupportAccountRow {
  return { id: `acct-${Date.now()}-${Math.random().toString(36).slice(2)}`, label: '', username: '' };
}

/** An account needs a handle; a row that carries a label but no handle is an error. */
function isSupportHandleValid(row: SupportAccountRow): boolean {
  const username = normalizeTelegramUsername(row.username);
  if (!username) {
    return !row.label.trim();
  }
  return isValidOptionalTelegramUsername(username);
}

function isSupportEmailValid(value: string): boolean {
  const email = value.trim();
  return !email || SUPPORT_EMAIL_PATTERN.test(email);
}

function isSupportWebsiteValid(value: string): boolean {
  const website = value.trim();
  return !website || SUPPORT_WEBSITE_PATTERN.test(website);
}

/** Stored as a bare handle: accepts `@handle`, `instagram.com/handle` and the full URL. */
function normalizeInstagramHandle(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\/(?:www\.)?instagram\.com\//i, '')
    .replace(/^@+/, '')
    .replace(/\/+$/, '');
}

function Feedback({ msg }: { msg: Msg | null }) {
  if (!msg) {
    return null;
  }
  const tone = msg.ok
    ? 'border-success-soft bg-success-soft text-success-foreground'
    : 'border-destructive-soft bg-destructive-soft text-destructive-soft-foreground';
  return (
    <p
      role="status"
      className={`rounded-control border px-3 py-2 text-caption ${tone}`}
    >
      {msg.text}
    </p>
  );
}

/** Persistent label + control + hint/error, the §6.7 field contract. */
function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="mt-1 text-caption text-destructive-soft-foreground">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="mt-1 text-caption text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function ToggleRow({
  id,
  label,
  hint,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-2 rounded-control border border-border bg-background p-3">
      <div className="min-w-0">
        <p className="text-label text-foreground">{label}</p>
        {hint ? <p className="mt-1 text-caption text-muted-foreground">{hint}</p> : null}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} ariaLabel={label} />
    </div>
  );
}

/** One branding tile: preview, upload label, remove action (shared/api/uploads). */
function ImageSlot({
  id,
  label,
  hint,
  src,
  busy,
  uploadLabel,
  removeLabel,
  onFile,
  onRemove,
}: {
  id: string;
  label: string;
  hint: string;
  src: string | null;
  busy: boolean;
  uploadLabel: string;
  removeLabel: string;
  onFile: (file: File | null) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-3 rounded-control border border-border bg-background p-3">
      <div className="flex items-center gap-3">
        <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-badge border border-border bg-muted">
          {src ? (
            <img src={src} alt={label} className="size-full object-cover" />
          ) : (
            <ImageIcon className="size-6 text-muted-foreground" aria-hidden="true" />
          )}
        </div>
        <div className="min-w-0">
          <p className="text-card-title text-foreground">{label}</p>
          <p className="text-caption text-muted-foreground">{hint}</p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline" size="sm" className="flex-1">
          <label htmlFor={id} className="cursor-pointer">
            {busy ? t('merchant.catalog.uploading') : uploadLabel}
          </label>
        </Button>
        <input
          id={id}
          type="file"
          accept={IMAGE_ACCEPT}
          className="sr-only"
          disabled={busy}
          onChange={(event) => {
            onFile(event.target.files?.[0] ?? null);
            event.target.value = '';
          }}
        />
        {src ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={onRemove}
            className="text-destructive-soft-foreground"
          >
            {removeLabel}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** Discard + Save row (§6.7): outline reset, default submit. */
function FormActions({
  dirty,
  busy,
  saveLabel,
  onDiscard,
}: {
  dirty: boolean;
  busy: boolean;
  saveLabel: string;
  onDiscard: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <Button type="button" variant="outline" onClick={onDiscard} disabled={!dirty || busy}>
        {t('common.discard')}
      </Button>
      <Button type="submit" disabled={!dirty || busy}>
        {busy ? t('common.saving') : saveLabel}
      </Button>
    </div>
  );
}

export function MerchantSettingsPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { session, telegram, updateActiveTenant, signOut } = useAuth();
  const lang = normalizeLanguage(i18n.language);
  const activeShop = session?.activeTenant;
  const tenantKey = activeShop?.id ?? 'none';

  // Shop profile draft
  const [shopName, setShopName] = useState(activeShop?.name ?? '');
  const [defaultLanguage, setDefaultLanguage] = useState(activeShop?.defaultLanguage ?? 'fa');
  const [profileDirty, setProfileDirty] = useState(false);
  const [profileMsg, setProfileMsg] = useState<Msg | null>(null);

  // Branding
  const [brandingMsg, setBrandingMsg] = useState<Msg | null>(null);

  // Checkout / payment / approval draft
  const [checkout, setCheckout] = useState({
    requireOrderApproval: false,
    enablePayOnDelivery: true,
    enableCardToCard: false,
    showStockCount: false,
    cardNumber: '',
    cardHolderName: '',
    bankName: '',
    paymentExpiryMinutes: '60',
  });
  const [checkoutDirty, setCheckoutDirty] = useState(false);
  const [checkoutMsg, setCheckoutMsg] = useState<Msg | null>(null);

  // Shipping methods
  const [shippingModal, setShippingModal] = useState<{ open: boolean; editing: ShippingMethodDto | null }>({
    open: false,
    editing: null,
  });
  const [deletingShipping, setDeletingShipping] = useState<ShippingMethodDto | null>(null);
  const [shippingMsg, setShippingMsg] = useState<Msg | null>(null);

  // Shop info key/value editor
  const [supportAccounts, setSupportAccounts] = useState<SupportAccountRow[]>([]);
  const [contact, setContact] = useState<ContactChannels>(EMPTY_CONTACT);
  const [storeBio, setStoreBio] = useState('');
  const [shippingNote, setShippingNote] = useState('');
  const [customRows, setCustomRows] = useState<CustomSettingRow[]>([]);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [detailsDirty, setDetailsDirty] = useState(false);
  const [detailsChecked, setDetailsChecked] = useState(false);
  const [detailsMsg, setDetailsMsg] = useState<Msg | null>(null);

  // Currency sheet + link feedback
  const [currencyWizardOpen, setCurrencyWizardOpen] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);

  const shopQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'shop-profile'],
    enabled: Boolean(activeShop),
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/shop');
      if (error || !data) {
        throw new Error('Failed to load shop profile');
      }
      return data;
    },
  });

  const shippingQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'shipping-methods'],
    enabled: Boolean(activeShop),
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/shipping-methods');
      if (error || !data) {
        throw new Error('Failed to load shipping methods');
      }
      return data;
    },
  });

  const settingsQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'settings'],
    enabled: Boolean(activeShop),
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/settings');
      if (error || !data) {
        throw new Error('Failed to load settings');
      }
      return data;
    },
  });

  /** Load the server draft into the profile + checkout forms (also the Discard target). */
  const applyShopDraft = useCallback((shop: MerchantShopDto) => {
    setShopName(shop.name);
    setDefaultLanguage(shop.defaultLanguage);
    setProfileDirty(false);
    setProfileMsg(null);
    setCheckout({
      requireOrderApproval: shop.requireOrderApproval,
      enablePayOnDelivery: shop.enablePayOnDelivery,
      enableCardToCard: shop.enableCardToCard,
      showStockCount: shop.showStockCount,
      cardNumber: shop.cardNumber ?? '',
      cardHolderName: shop.cardHolderName ?? '',
      bankName: shop.bankName ?? '',
      paymentExpiryMinutes: String(toNumber(shop.paymentExpiryMinutes, 60)),
    });
    setCheckoutDirty(false);
    setCheckoutMsg(null);
  }, []);

  /** Load `ShopSettingDto[]` into the friendly fields + the custom rows. */
  const applySettingsDraft = useCallback(
    (settings: ShopSettingDto[]) => {
      const map = new Map(settings.map((item) => [item.key, item.value]));
      const read = (key: string) =>
        map.has(key) ? parseSettingDisplayValue(map.get(key) ?? '') : '';
      const legacyHandle = read('support_telegram');
      setSupportAccounts(
        parseSupportAccounts(read('support_telegram_accounts'), legacyHandle),
      );
      setContact({
        phone: read('support_phone'),
        email: read('support_email'),
        channel: read('telegram_channel'),
        instagram: read('instagram'),
        website: read('website'),
        hours: read('working_hours'),
        address: read('shop_address'),
      });
      setStoreBio(read('store_bio'));
      setShippingNote(read('shipping_note'));
      setCustomRows(
        settings
          .filter((item) => !KNOWN_KEYS.has(item.key))
          .map((item, index) => ({
            id: `${tenantKey}-custom-${index}-${item.key}`,
            key: item.key,
            value: parseSettingDisplayValue(item.value),
          })),
      );
      setDetailsDirty(false);
      setDetailsChecked(false);
      setDetailsMsg(null);
    },
    [tenantKey],
  );

  useEffect(() => {
    if (shopQuery.data) {
      applyShopDraft(shopQuery.data);
    }
  }, [applyShopDraft, tenantKey, shopQuery.data]);

  useEffect(() => {
    if (settingsQuery.data) {
      applySettingsDraft(settingsQuery.data);
    }
  }, [applySettingsDraft, tenantKey, settingsQuery.data]);

  const shopMutation = useMutation({
    mutationFn: async ({ body }: { body: UpdateShopBody; section: ShopSection }) => {
      const { data, error } = await apiClient.PATCH('/api/v1/merchant/shop', { body });
      if (error || !data) {
        throw error ?? new Error('Failed to update shop');
      }
      return data;
    },
    onSuccess: (updated, vars) => {
      triggerHaptic('success');
      updateActiveTenant({
        name: updated.name,
        defaultLanguage: updated.defaultLanguage,
        currency: updated.currency,
        logoUrl: updated.logoUrl,
        defaultProductImageUrl: updated.defaultProductImageUrl,
      });
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'shop-profile'] });
      void queryClient.invalidateQueries({ queryKey: ['storefront-shop', updated.slug] });
      const done: Msg = {
        ok: true,
        text:
          vars.section === 'profile'
            ? t('merchant.settings.profileSaved')
            : t('merchant.checkoutSettings.checkoutSettingsSaved'),
      };
      if (vars.section === 'profile') {
        setProfileDirty(false);
        setProfileMsg(done);
        window.setTimeout(() => setProfileMsg(null), 2500);
      } else {
        setCheckoutDirty(false);
        setCheckoutMsg(done);
        window.setTimeout(() => setCheckoutMsg(null), 2500);
      }
    },
    onError: (err, vars) => {
      triggerHaptic('error');
      const failed: Msg = { ok: false, text: problemMessage(err, t) };
      if (vars.section === 'profile') {
        setProfileMsg(failed);
      } else {
        setCheckoutMsg(failed);
      }
    },
  });

  const brandingMutation = useMutation({
    mutationFn: async ({ kind, file }: { kind: 'logo' | 'default'; file: File | null }) => {
      const result =
        kind === 'logo'
          ? file
            ? await uploadShopLogo(file)
            : await apiClient.DELETE('/api/v1/merchant/shop/logo')
          : file
            ? await uploadDefaultProductImage(file)
            : await apiClient.DELETE('/api/v1/merchant/shop/default-product-image');
      if (result.error || !result.data) {
        throw result.error ?? new Error('Branding update failed');
      }
      return result.data;
    },
    onSuccess: (updated) => {
      triggerHaptic('success');
      setBrandingMsg(null);
      updateActiveTenant({
        logoUrl: updated.logoUrl,
        defaultProductImageUrl: updated.defaultProductImageUrl,
      });
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'shop-profile'] });
      void queryClient.invalidateQueries({ queryKey: ['storefront-shop', updated.slug] });
    },
    onError: (err) => {
      triggerHaptic('error');
      setBrandingMsg({ ok: false, text: problemMessage(err, t) });
    },
  });

  const saveSettingsMutation = useMutation({
    mutationFn: async (settings: ShopSettingDto[]) => {
      const { data, error } = await apiClient.PUT('/api/v1/merchant/settings', {
        body: { settings },
      });
      if (error || !data) {
        throw error ?? new Error('Failed to save settings');
      }
      return data;
    },
    onSuccess: () => {
      triggerHaptic('success');
      setDetailsDirty(false);
      setDetailsMsg({ ok: true, text: t('common.saved') });
      window.setTimeout(() => setDetailsMsg(null), 2500);
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'settings'] });
      // W3-5 — the merchant-authored About fields live in these settings, so the
      // buyer's cached `['storefront-shop', slug]` entry must be refreshed too.
      // The PUT returns settings only, so the slug comes from the shop profile
      // (the same object the shop PATCH handlers read `updated.slug` from).
      const slug = shopQuery.data?.slug ?? activeShop?.slug;
      if (slug) {
        void queryClient.invalidateQueries({ queryKey: ['storefront-shop', slug] });
      }
    },
    onError: (err) => {
      triggerHaptic('error');
      setDetailsMsg({ ok: false, text: problemMessage(err, t) });
    },
  });

  const deleteShippingMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await apiClient.DELETE('/api/v1/merchant/shipping-methods/{id}', {
        params: { path: { id } },
      });
      if (error) {
        throw error;
      }
    },
    onSuccess: () => {
      triggerHaptic('success');
      setShippingMsg(null);
      setDeletingShipping(null);
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'shipping-methods'] });
    },
    onError: (err) => {
      triggerHaptic('error');
      setDeletingShipping(null);
      setShippingMsg({ ok: false, text: problemMessage(err, t) });
    },
  });

  const handleProfileSubmit = (event: FormEvent) => {
    event.preventDefault();
    setProfileMsg(null);
    if (shopName.trim().length < 2) {
      setProfileMsg({ ok: false, text: t('onboarding.validationName') });
      return;
    }
    shopMutation.mutate({ section: 'profile', body: { name: shopName.trim(), defaultLanguage } });
  };

  const handleCheckoutSubmit = (event: FormEvent) => {
    event.preventDefault();
    setCheckoutMsg(null);
    const digitsOnly = toLatinDigits(checkout.cardNumber).replace(/\D/g, '');
    if (checkout.enableCardToCard && digitsOnly.length < 12) {
      setCheckoutMsg({ ok: false, text: t('merchant.checkoutSettings.cardNumberRequired') });
      return;
    }
    const parsedExpiry = Math.min(
      10080,
      Math.max(5, Number.parseInt(toLatinDigits(checkout.paymentExpiryMinutes), 10) || 60),
    );
    shopMutation.mutate({
      section: 'checkout',
      body: {
        requireOrderApproval: checkout.requireOrderApproval,
        enablePayOnDelivery: checkout.enablePayOnDelivery,
        enableCardToCard: checkout.enableCardToCard,
        showStockCount: checkout.showStockCount,
        cardNumber: toLatinDigits(checkout.cardNumber).trim(),
        cardHolderName: checkout.cardHolderName.trim(),
        bankName: checkout.bankName.trim(),
        paymentExpiryMinutes: parsedExpiry,
      },
    });
  };

  const handleBrandingFile = (kind: 'logo' | 'default', file: File | null) => {
    setBrandingMsg(null);
    if (!file) {
      return;
    }
    if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
      setBrandingMsg({ ok: false, text: t('merchant.catalog.invalidFileType') });
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setBrandingMsg({ ok: false, text: t('merchant.catalog.fileTooLarge') });
      return;
    }
    brandingMutation.mutate({ kind, file });
  };

  const handleCopyLink = async () => {
    const ok = await copyTextToClipboard(shopLink);
    if (ok) {
      triggerHaptic('success');
      setLinkCopied(true);
      window.setTimeout(() => setLinkCopied(false), 2000);
    }
  };

  const handleDetailsSubmit = (event: FormEvent) => {
    event.preventDefault();
    setDetailsMsg(null);
    setDetailsChecked(true);

    // W6-8 — the account list is the source of truth; a row that only carries a label
    // (no handle) is an error, a completely empty row is ignored rather than saved.
    const accounts = supportAccounts
      .filter((row) => normalizeTelegramUsername(row.username) !== '' || row.label.trim() !== '')
      .map((row) => ({
        label: row.label.trim().slice(0, SUPPORT_ACCOUNT_LABEL_MAX),
        username: normalizeTelegramUsername(row.username),
      }));
    if (accounts.some((account) => !account.username || !isValidOptionalTelegramUsername(account.username))) {
      setDetailsMsg({ ok: false, text: t('merchant.settings.validationSupportUsername') });
      return;
    }
    if (!isValidOptionalPhone(contact.phone)) {
      setDetailsMsg({ ok: false, text: t('merchant.settings.validationSupportPhone') });
      return;
    }
    if (!isSupportEmailValid(contact.email)) {
      setDetailsMsg({ ok: false, text: t('merchant.settings.validationSupportEmail') });
      return;
    }
    if (!isSupportWebsiteValid(contact.website)) {
      setDetailsMsg({ ok: false, text: t('merchant.settings.validationSupportWebsite') });
      return;
    }

    const seen = new Set<string>();
    const payload: ShopSettingDto[] = [];
    const push = (key: string, value: string, preserve: boolean) => {
      seen.add(key);
      payload.push({ key, value: serializeSettingValue(value, { preserveStructuredJson: preserve }) });
    };

    if (accounts.length > 0) {
      // The array is the structured value; the legacy key always mirrors account 1 so
      // clients that predate W6-8 keep resolving the shop's main support handle.
      const first = accounts[0];
      push(
        'support_telegram_accounts',
        JSON.stringify(accounts.map((account) => ({ label: account.label || null, username: account.username }))),
        true,
      );
      if (first) {
        push('support_telegram', first.username, false);
      }
    }

    const pushText = (key: string, value: string) => {
      const trimmed = value.trim();
      if (trimmed) {
        push(key, trimmed, false);
      }
    };

    pushText('support_phone', contact.phone);
    pushText('support_email', contact.email);
    pushText('telegram_channel', normalizeTelegramUsername(contact.channel));
    pushText('instagram', normalizeInstagramHandle(contact.instagram));
    pushText('website', contact.website);
    pushText('working_hours', contact.hours);
    pushText('shop_address', contact.address);
    pushText('store_bio', storeBio);
    pushText('shipping_note', shippingNote);

    for (const row of customRows) {
      const key = normalizeSettingKey(row.key);
      if (!key) {
        setDetailsMsg({ ok: false, text: t('merchant.settings.emptyKey') });
        return;
      }
      if (!isPublishableSettingKey(key)) {
        setDetailsMsg({ ok: false, text: t('merchant.settings.invalidKey') });
        return;
      }
      // A structured key belongs to its own block above; saving it as a custom field too
      // would write the same name twice and the storefront only reads the structured copy.
      if (KNOWN_KEYS.has(key) || seen.has(key)) {
        setDetailsMsg({ ok: false, text: t('merchant.settings.duplicateKey') });
        return;
      }
      push(key, row.value.trim(), true);
    }

    saveSettingsMutation.mutate(payload);
  };

  const shopProfile = shopQuery.data;
  const shopCurrency = shopProfile?.currency ?? activeShop?.currency ?? 'IRT';
  const shopSlug = shopProfile?.slug ?? activeShop?.slug ?? null;
  const shopLink = buildOpenInTelegramUrl(shopSlug);
  const logoUrl = shopProfile?.logoUrl ?? activeShop?.logoUrl ?? null;
  const defaultProductImageUrl =
    shopProfile?.defaultProductImageUrl ?? activeShop?.defaultProductImageUrl ?? null;
  const shopGate = shopQuery.isLoading ? (
    <LoadingState rows={2} />
  ) : shopQuery.isError ? (
    <ErrorState onRetry={() => void shopQuery.refetch()} />
  ) : null;
  const shippingMethods = shippingQuery.data ?? [];
  const brandingBusy = brandingMutation.isPending;
  // One computed message per validated field: inline error, `aria-invalid` and
  // `aria-describedby` all read the same value, so they can never disagree.
  const phoneError =
    detailsChecked && !isValidOptionalPhone(contact.phone)
      ? t('merchant.settings.validationSupportPhone')
      : null;
  const emailError =
    detailsChecked && !isSupportEmailValid(contact.email)
      ? t('merchant.settings.validationSupportEmail')
      : null;
  const websiteError =
    detailsChecked && !isSupportWebsiteValid(contact.website)
      ? t('merchant.settings.validationSupportWebsite')
      : null;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h1 className="text-page-title text-foreground">{t('merchant.settings.title')}</h1>
        <p className="text-caption text-muted-foreground">{t('merchant.settings.subtitle')}</p>
      </div>

      {/* 1 — Shop profile */}
      <Card>
        <CardHeader>
          <CardTitle>{
            t('merchant.settings.profileTitle')
          }</CardTitle>
          <CardDescription>{
            t('merchant.settings.profileDesc')
          }</CardDescription>
        </CardHeader>
        {shopGate ?? (
          <form onSubmit={handleProfileSubmit} noValidate className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field
                id="settings-shop-name"
                label={t('merchant.settings.shopNameLabel')}
                error={profileMsg && !profileMsg.ok ? profileMsg.text : null}
              >
                <Input
                  id="settings-shop-name"
                  value={shopName}
                  maxLength={120}
                  aria-invalid={profileMsg ? !profileMsg.ok : undefined}
                  aria-describedby={profileMsg && !profileMsg.ok ? 'settings-shop-name-error' : undefined}
                  onChange={(event) => {
                    setShopName(event.target.value);
                    setProfileDirty(true);
                  }}
                />
              </Field>

              <Field id="settings-shop-slug" label={t('merchant.settings.shopSlugReadonly')}>
                <Input id="settings-shop-slug" dir="ltr" value={shopSlug ?? ''} disabled />
              </Field>
            </div>

            <Field id="settings-shop-lang" label={t('onboarding.languageLabel')}>
              <Select
                id="settings-shop-lang"
                value={defaultLanguage}
                onChange={(event) => {
                  setDefaultLanguage(event.target.value);
                  setProfileDirty(true);
                }}
              >
                <option value="fa">{t('app.persian')}</option>
                <option value="en">{t('app.english')}</option>
              </Select>
            </Field>

            {profileMsg?.ok ? <Feedback msg={profileMsg} /> : null}

            <FormActions
              dirty={profileDirty}
              busy={shopMutation.isPending}
              saveLabel={t('merchant.settings.saveProfile')}
              onDiscard={() => {
                if (shopProfile) {
                  applyShopDraft(shopProfile);
                }
              }}
            />
          </form>
        )}
      </Card>

      {/* 2 — Storefront Mini App link (built by the single ADR-0003 helper) */}
      <Card>
        <CardHeader>
          <CardTitle>{
            t('merchant.settings.storefrontLinkTitle')
          }</CardTitle>
          <CardDescription>{
            t('merchant.settings.storefrontLinkDesc')
          }</CardDescription>
        </CardHeader>
        <div className="space-y-3">
          <Input dir="ltr" readOnly value={shopLink} aria-label={t('merchant.settings.storefrontLinkTitle')} className="cursor-default" />
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => void handleCopyLink()}>
              {linkCopied ? t('merchant.linkCopied') : t('merchant.copyShopLink')}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => openTelegramLink(shopLink)}>
              {t('merchant.settings.openInTelegram')}
            </Button>
          </div>
        </div>
      </Card>

      {/* 3 — Branding */}
      <Card>
        <CardHeader>
          <CardTitle>{
            t('merchant.settings.brandingTitle')
          }</CardTitle>
          <CardDescription>{
            t('merchant.settings.brandingDesc')
          }</CardDescription>
        </CardHeader>
        <div className="space-y-4">
          <Feedback msg={brandingMsg} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <ImageSlot
              id="settings-shop-logo"
              label={t('merchant.settings.logoLabel')}
              hint={t('merchant.settings.logoHint')}
              src={logoUrl}
              busy={brandingBusy}
              uploadLabel={t('merchant.settings.uploadLogo')}
              removeLabel={t('merchant.settings.removeLogo')}
              onFile={(file) => handleBrandingFile('logo', file)}
              onRemove={() => brandingMutation.mutate({ kind: 'logo', file: null })}
            />
            <ImageSlot
              id="settings-default-image"
              label={t('merchant.settings.defaultProductImageLabel')}
              hint={t('merchant.settings.defaultProductImageHint')}
              src={defaultProductImageUrl}
              busy={brandingBusy}
              uploadLabel={t('merchant.settings.uploadDefaultProductImage')}
              removeLabel={t('merchant.settings.removeDefaultProductImage')}
              onFile={(file) => handleBrandingFile('default', file)}
              onRemove={() => brandingMutation.mutate({ kind: 'default', file: null })}
            />
          </div>
        </div>
      </Card>

      {/* 4 — Currency (read-only value; the wizard owns every write) */}
      <Card>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1">
            <Label htmlFor="settings-shop-currency">{t('onboarding.currencyLabel')}</Label>
            <Input
              id="settings-shop-currency"
              dir="ltr"
              value={shopCurrency}
              readOnly
              aria-describedby="settings-shop-currency-hint"
              className="cursor-default"
            />
            <p id="settings-shop-currency-hint" className="mt-1 text-caption text-muted-foreground">
              {t('merchant.settings.currencyReadonlyHint')}
            </p>
          </div>
          <Button type="button" variant="outline" aria-haspopup="dialog" onClick={() => setCurrencyWizardOpen(true)}>
            {t('merchant.settings.changeCurrencyCta')}
          </Button>
        </div>
      </Card>

      {/* 5 — Checkout, payment & order approval */}
      <Card>
        <CardHeader>
          <CardTitle>{
            t('merchant.checkoutSettings.sectionTitle')
          }</CardTitle>
          <CardDescription>{
            t('merchant.checkoutSettings.sectionDesc')
          }</CardDescription>
        </CardHeader>
        {shopGate ?? (
          <form onSubmit={handleCheckoutSubmit} noValidate className="space-y-4">
            <ToggleRow
              id="chk-require-approval"
              label={t('merchant.checkoutSettings.requireApprovalLabel')}
              hint={t('merchant.checkoutSettings.requireApprovalHint')}
              checked={checkout.requireOrderApproval}
              onChange={(next) => {
                setCheckout((prev) => ({ ...prev, requireOrderApproval: next }));
                setCheckoutDirty(true);
              }}
            />
            <ToggleRow
              id="chk-pay-on-delivery"
              label={t('merchant.checkoutSettings.enablePayOnDeliveryLabel')}
              checked={checkout.enablePayOnDelivery}
              onChange={(next) => {
                setCheckout((prev) => ({ ...prev, enablePayOnDelivery: next }));
                setCheckoutDirty(true);
              }}
            />
            <ToggleRow
              id="chk-card-to-card"
              label={t('merchant.checkoutSettings.enableCardToCardLabel')}
              checked={checkout.enableCardToCard}
              onChange={(next) => {
                setCheckout((prev) => ({ ...prev, enableCardToCard: next }));
                setCheckoutDirty(true);
              }}
            />

            {checkout.enableCardToCard ? (
              <div className="space-y-3 rounded-control border border-border bg-background p-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field
                    id="chk-card-number"
                    label={t('merchant.checkoutSettings.cardNumberLabel')}
                    error={checkoutMsg && !checkoutMsg.ok ? checkoutMsg.text : null}
                  >
                    <Input
                      id="chk-card-number"
                      dir="ltr"
                      inputMode="numeric"
                      maxLength={25}
                      value={checkout.cardNumber}
                      aria-invalid={checkoutMsg ? !checkoutMsg.ok : undefined}
                      aria-describedby={checkoutMsg && !checkoutMsg.ok ? 'chk-card-number-error' : undefined}
                      onChange={(event) => {
                        setCheckout((prev) => ({ ...prev, cardNumber: event.target.value }));
                        setCheckoutDirty(true);
                      }}
                    />
                  </Field>
                  <Field
                    id="chk-card-holder"
                    label={t('merchant.checkoutSettings.cardHolderLabel')}
                  >
                    <Input
                      id="chk-card-holder"
                      maxLength={120}
                      value={checkout.cardHolderName}
                      onChange={(event) => {
                        setCheckout((prev) => ({ ...prev, cardHolderName: event.target.value }));
                        setCheckoutDirty(true);
                      }}
                    />
                  </Field>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field id="chk-bank-name" label={t('merchant.checkoutSettings.bankNameLabel')}>
                    <Input
                      id="chk-bank-name"
                      maxLength={80}
                      value={checkout.bankName}
                      onChange={(event) => {
                        setCheckout((prev) => ({ ...prev, bankName: event.target.value }));
                        setCheckoutDirty(true);
                      }}
                    />
                  </Field>
                  <Field
                    id="chk-expiry-min"
                    label={t('merchant.checkoutSettings.expiryMinutesLabel')}
                    hint={t('merchant.checkoutSettings.expiryMinutesHint')}
                  >
                    <Input
                      id="chk-expiry-min"
                      dir="ltr"
                      inputMode="numeric"
                      value={checkout.paymentExpiryMinutes}
                      aria-describedby="chk-expiry-min-hint"
                      onChange={(event) => {
                        setCheckout((prev) => ({ ...prev, paymentExpiryMinutes: event.target.value }));
                        setCheckoutDirty(true);
                      }}
                    />
                  </Field>
                </div>
              </div>
            ) : null}

            {/* D-W2-1 / R7 — storefront display option that travels in the same
                draft and the same single PATCH as the payment booleans. */}
            <ToggleRow
              id="chk-show-stock-count"
              label={t('merchant.settings.showStockCount')}
              hint={t('merchant.settings.showStockCountHint')}
              checked={checkout.showStockCount}
              onChange={(next) => {
                setCheckout((prev) => ({ ...prev, showStockCount: next }));
                setCheckoutDirty(true);
              }}
            />

            {checkoutMsg?.ok ? <Feedback msg={checkoutMsg} /> : null}

            <FormActions
              dirty={checkoutDirty}
              busy={shopMutation.isPending}
              saveLabel={t('merchant.checkoutSettings.saveCheckoutSettings')}
              onDiscard={() => {
                if (shopProfile) {
                  applyShopDraft(shopProfile);
                }
              }}
            />
          </form>
        )}
      </Card>

      {/* 6 — Shipping methods */}
      <Card>
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>{t('merchant.shipping.sectionTitle')}</CardTitle>
            <CardDescription>{t('merchant.shipping.sectionDesc')}</CardDescription>
          </div>
          <Button type="button" size="sm" onClick={() => setShippingModal({ open: true, editing: null })}>
            {t('merchant.shipping.addNew')}
          </Button>
        </div>

        <Feedback msg={shippingMsg} />

        {shippingQuery.isLoading ? (
          <LoadingState rows={2} />
        ) : shippingQuery.isError ? (
          <ErrorState onRetry={() => void shippingQuery.refetch()} />
        ) : shippingMethods.length === 0 ? (
          <p className="rounded-control border border-dashed border-border bg-background p-4 text-center text-caption text-muted-foreground">
            {t('merchant.shipping.empty')}
          </p>
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-control border border-border bg-background">
            {shippingMethods.map((method) => {
              const priceVal = toNumber(method.price);
              const freeAboveVal =
                method.freeAboveAmount === null || method.freeAboveAmount === undefined
                  ? null
                  : toNumber(method.freeAboveAmount);

              return (
                <li
                  key={method.id}
                  className={`flex flex-wrap items-center justify-between gap-3 p-3.5 ${method.isActive ? '' : 'opacity-60'}`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-card-title text-foreground">{method.name}</p>
                      {method.requiresAddress === false ? (
                        <Badge variant="secondary">{t('merchant.shipping.instantBadge')}</Badge>
                      ) : null}
                      {method.isPayAtDestination ? (
                        <Badge variant="secondary">{t('orders.payAtDestination')}</Badge>
                      ) : priceVal === 0 ? (
                        <Badge variant="secondary">{t('orders.shippingFree')}</Badge>
                      ) : (
                        <span className="tabular-nums text-caption font-semibold text-primary">
                          {formatMoney(priceVal, shopCurrency, lang)}
                        </span>
                      )}
                      {method.isActive ? (
                        <Badge variant="secondary">{t('merchant.shipping.activeLabel')}</Badge>
                      ) : null}
                    </div>

                    {method.description ? (
                      <p className="text-caption text-muted-foreground">{method.description}</p>
                    ) : null}

                    <div className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
                      {method.estimatedDaysText ? <span>{method.estimatedDaysText}</span> : null}
                      {!method.isPayAtDestination && freeAboveVal !== null ? (
                        <span className="tabular-nums">
                          {t('orders.shippingFree')}: ≥ {formatMoney(freeAboveVal, shopCurrency, lang)}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setShippingModal({ open: true, editing: method })}
                    >
                      {t('common.edit')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={t('common.delete')}
                      onClick={() => setDeletingShipping(method)}
                      className="text-destructive-soft-foreground"
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {/* 7 — Shop info: friendly fields + the custom key/value rows */}
      <Card>
        <CardHeader>
          <CardTitle>{
            t('merchant.settings.shopInfoTitle')
          }</CardTitle>
          <CardDescription>{
            t('merchant.settings.shopInfoDesc')
          }</CardDescription>
        </CardHeader>
        {settingsQuery.isLoading ? (
          <LoadingState rows={2} />
        ) : settingsQuery.isError ? (
          <ErrorState onRetry={() => void settingsQuery.refetch()} />
        ) : (
          <form onSubmit={handleDetailsSubmit} noValidate className="space-y-4">
            {/* W6-8 — up to 5 support accounts; account 1 also mirrors to the legacy
                `support_telegram` key on save so older clients keep working. */}
            <div
              role="group"
              aria-labelledby="settings-support-accounts-title"
              className="space-y-3 rounded-control border border-border bg-background p-3"
            >
              <div>
                <h3 id="settings-support-accounts-title" className="text-label text-foreground">
                  {t('merchant.settings.supportAccountsTitle')}
                </h3>
                <p className="mt-1 text-caption text-muted-foreground">
                  {t('merchant.settings.supportAccountsDesc')}
                </p>
              </div>

              <div className="space-y-2.5">
                {supportAccounts.map((row, index) => {
                  const handleError = detailsChecked && !isSupportHandleValid(row);
                  return (
                    <div
                      key={row.id}
                      className="grid grid-cols-1 gap-2 rounded-badge border border-border bg-card p-3 sm:grid-cols-[1fr_1.4fr_auto] sm:items-end"
                    >
                      <Field
                        id={`acct-label-${row.id}`}
                        label={t('merchant.settings.supportAccountLabel')}
                      >
                        <Input
                          id={`acct-label-${row.id}`}
                          value={row.label}
                          maxLength={SUPPORT_ACCOUNT_LABEL_MAX}
                          placeholder={t('merchant.settings.supportAccountLabelPlaceholder')}
                          onChange={(event) => {
                            const nextLabel = event.target.value;
                            setSupportAccounts((prev) =>
                              prev.map((item) =>
                                item.id === row.id ? { ...item, label: nextLabel } : item,
                              ),
                            );
                            setDetailsDirty(true);
                          }}
                        />
                      </Field>

                      <Field
                        id={`acct-user-${row.id}`}
                        label={t('merchant.settings.supportAccountUsername')}
                        error={
                          handleError ? t('merchant.settings.validationSupportUsername') : null
                        }
                      >
                        <Input
                          id={`acct-user-${row.id}`}
                          dir="ltr"
                          maxLength={SUPPORT_HANDLE_MAX}
                          value={row.username}
                          placeholder={t('merchant.settings.supportAccountUsernamePlaceholder')}
                          aria-invalid={handleError || undefined}
                          aria-describedby={handleError ? `acct-user-${row.id}-error` : undefined}
                          onChange={(event) => {
                            const nextUsername = event.target.value;
                            setSupportAccounts((prev) =>
                              prev.map((item) =>
                                item.id === row.id ? { ...item, username: nextUsername } : item,
                              ),
                            );
                            setDetailsDirty(true);
                          }}
                        />
                      </Field>

                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`${t('merchant.settings.removeSupportAccount')} ${index + 1}`}
                        onClick={() => {
                          setSupportAccounts((prev) => prev.filter((item) => item.id !== row.id));
                          setDetailsDirty(true);
                        }}
                        className="text-destructive-soft-foreground"
                      >
                        <Trash2 className="size-4" aria-hidden="true" />
                      </Button>
                    </div>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={supportAccounts.length >= SUPPORT_ACCOUNT_LIMIT}
                  onClick={() => {
                    setSupportAccounts((prev) =>
                      prev.length >= SUPPORT_ACCOUNT_LIMIT
                        ? prev
                        : [...prev, createSupportAccountRow()],
                    );
                    setDetailsDirty(true);
                  }}
                >
                  {t('merchant.settings.addSupportAccount')}
                </Button>
                {supportAccounts.length >= SUPPORT_ACCOUNT_LIMIT ? (
                  <p className="text-caption text-muted-foreground">
                    {t('merchant.settings.supportAccountsMax')}
                  </p>
                ) : null}
              </div>
            </div>

            {/* W6-8 — structured contact channels (rendered by the storefront About page). */}
            <div
              role="group"
              aria-labelledby="settings-support-contact-title"
              className="space-y-3 rounded-control border border-border bg-background p-3"
            >
              <div>
                <h3 id="settings-support-contact-title" className="text-label text-foreground">
                  {t('merchant.settings.supportContactTitle')}
                </h3>
                <p className="mt-1 text-caption text-muted-foreground">
                  {t('merchant.settings.supportContactDesc')}
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field
                  id="setting-support-phone"
                  label={t('merchant.settings.supportPhoneLabel')}
                  error={phoneError}
                >
                  <Input
                    id="setting-support-phone"
                    dir="ltr"
                    type="tel"
                    inputMode="tel"
                    maxLength={SUPPORT_PHONE_MAX}
                    value={contact.phone}
                    placeholder={t('merchant.settings.supportPhonePlaceholder')}
                    aria-invalid={phoneError ? true : undefined}
                    aria-describedby={phoneError ? 'setting-support-phone-error' : undefined}
                    onChange={(event) => {
                      setContact((prev) => ({ ...prev, phone: event.target.value }));
                      setDetailsDirty(true);
                    }}
                  />
                </Field>

                <Field
                  id="setting-support-email"
                  label={t('merchant.settings.supportEmailLabel')}
                  error={emailError}
                >
                  <Input
                    id="setting-support-email"
                    dir="ltr"
                    type="email"
                    inputMode="email"
                    autoComplete="off"
                    maxLength={SUPPORT_EMAIL_MAX}
                    value={contact.email}
                    placeholder={t('merchant.settings.supportEmailPlaceholder')}
                    aria-invalid={emailError ? true : undefined}
                    aria-describedby={emailError ? 'setting-support-email-error' : undefined}
                    onChange={(event) => {
                      setContact((prev) => ({ ...prev, email: event.target.value }));
                      setDetailsDirty(true);
                    }}
                  />
                </Field>

                <Field
                  id="setting-telegram-channel"
                  label={t('merchant.settings.telegramChannelLabel')}
                >
                  <Input
                    id="setting-telegram-channel"
                    dir="ltr"
                    maxLength={SUPPORT_HANDLE_MAX}
                    value={contact.channel}
                    placeholder={t('merchant.settings.telegramChannelPlaceholder')}
                    onChange={(event) => {
                      setContact((prev) => ({ ...prev, channel: event.target.value }));
                      setDetailsDirty(true);
                    }}
                  />
                </Field>

                <Field id="setting-instagram" label={t('merchant.settings.instagramLabel')}>
                  <Input
                    id="setting-instagram"
                    dir="ltr"
                    maxLength={SUPPORT_HANDLE_MAX}
                    value={contact.instagram}
                    placeholder={t('merchant.settings.instagramPlaceholder')}
                    onChange={(event) => {
                      setContact((prev) => ({ ...prev, instagram: event.target.value }));
                      setDetailsDirty(true);
                    }}
                  />
                </Field>

                <Field
                  id="setting-website"
                  label={t('merchant.settings.websiteLabel')}
                  error={websiteError}
                >
                  <Input
                    id="setting-website"
                    dir="ltr"
                    type="url"
                    inputMode="url"
                    autoComplete="off"
                    maxLength={SUPPORT_WEBSITE_MAX}
                    value={contact.website}
                    placeholder={t('merchant.settings.websitePlaceholder')}
                    aria-invalid={websiteError ? true : undefined}
                    aria-describedby={websiteError ? 'setting-website-error' : undefined}
                    onChange={(event) => {
                      setContact((prev) => ({ ...prev, website: event.target.value }));
                      setDetailsDirty(true);
                    }}
                  />
                </Field>

                <Field
                  id="setting-working-hours"
                  label={t('merchant.settings.workingHoursLabel')}
                >
                  <Input
                    id="setting-working-hours"
                    maxLength={SUPPORT_HOURS_MAX}
                    value={contact.hours}
                    placeholder={t('merchant.settings.workingHoursPlaceholder')}
                    onChange={(event) => {
                      setContact((prev) => ({ ...prev, hours: event.target.value }));
                      setDetailsDirty(true);
                    }}
                  />
                </Field>

                <Field id="setting-shop-address" label={t('merchant.settings.shopAddressLabel')}>
                  <Input
                    id="setting-shop-address"
                    maxLength={SUPPORT_ADDRESS_MAX}
                    value={contact.address}
                    placeholder={t('merchant.settings.shopAddressPlaceholder')}
                    onChange={(event) => {
                      setContact((prev) => ({ ...prev, address: event.target.value }));
                      setDetailsDirty(true);
                    }}
                  />
                </Field>
              </div>
            </div>

            <Field id="setting-store-bio" label={t('merchant.settings.storeBioLabel')}>
              <Textarea
                id="setting-store-bio"
                value={storeBio}
                onChange={(event) => {
                  setStoreBio(event.target.value);
                  setDetailsDirty(true);
                }}
              />
            </Field>

            <Field id="setting-shipping-note" label={t('merchant.settings.shippingNoteLabel')}>
              <Textarea
                id="setting-shipping-note"
                value={shippingNote}
                onChange={(event) => {
                  setShippingNote(event.target.value);
                  setDetailsDirty(true);
                }}
              />
            </Field>

            <div className="rounded-control border border-border bg-background">
              <button
                type="button"
                aria-expanded={advancedOpen}
                aria-controls="settings-advanced-rows"
                onClick={() => setAdvancedOpen((prev) => !prev)}
                className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2 text-start text-label text-muted-foreground hover:text-foreground"
              >
                <span>{t('merchant.settings.advancedToggle')}</span>
                <ChevronDown
                  className={`size-4 transition-transform duration-150 ${advancedOpen ? 'rotate-180' : ''}`}
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </button>

              {advancedOpen ? (
                <div id="settings-advanced-rows" className="space-y-3 border-t border-border p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-caption text-muted-foreground">
                      {t('merchant.settings.advancedDesc')}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setCustomRows((prev) => [
                          ...prev,
                          {
                            id: `new-${Date.now()}-${Math.random().toString(36).slice(2)}`,
                            key: '',
                            value: '',
                          },
                        ]);
                        setDetailsDirty(true);
                      }}
                    >
                      {t('merchant.settings.addRow')}
                    </Button>
                  </div>

                  {customRows.length === 0 ? (
                    <p className="text-caption text-muted-foreground">{t('merchant.settings.empty')}</p>
                  ) : (
                    <div className="space-y-2.5">
                      {customRows.map((row, index) => (
                        <div
                          key={row.id}
                          className="grid grid-cols-1 gap-2 rounded-badge border border-border bg-card p-3 sm:grid-cols-[1fr_1.4fr_auto] sm:items-end"
                        >
                          <Field id={`ckey-${row.id}`} label={t('merchant.settings.keyLabel')}>
                            <Input
                              id={`ckey-${row.id}`}
                              dir="ltr"
                              value={row.key}
                              onChange={(event) => {
                                const nextKey = event.target.value;
                                setCustomRows((prev) =>
                                  prev.map((item) => (item.id === row.id ? { ...item, key: nextKey } : item)),
                                );
                                setDetailsDirty(true);
                              }}
                            />
                          </Field>

                          <Field id={`cval-${row.id}`} label={t('merchant.settings.valueLabel')}>
                            <Input
                              id={`cval-${row.id}`}
                              value={row.value}
                              onChange={(event) => {
                                const nextValue = event.target.value;
                                setCustomRows((prev) =>
                                  prev.map((item) =>
                                    item.id === row.id ? { ...item, value: nextValue } : item,
                                  ),
                                );
                                setDetailsDirty(true);
                              }}
                            />
                          </Field>

                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={`${t('common.delete')} ${row.key.trim() || `#${index + 1}`}`}
                            onClick={() => {
                              setCustomRows((prev) => prev.filter((item) => item.id !== row.id));
                              setDetailsDirty(true);
                            }}
                            className="text-destructive-soft-foreground"
                          >
                            <Trash2 className="size-4" aria-hidden="true" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}
            </div>

            {detailsMsg ? <Feedback msg={detailsMsg} /> : null}

            <FormActions
              dirty={detailsDirty}
              busy={saveSettingsMutation.isPending}
              saveLabel={t('common.save')}
              onDiscard={() => {
                if (settingsQuery.data) {
                  applySettingsDraft(settingsQuery.data);
                }
              }}
            />
          </form>
        )}
      </Card>

      {/* 8 — Session & account */}
      <Card className={telegram.inTelegram ? 'space-y-3 lg:hidden' : 'space-y-3'}>
        <CardHeader>
          <CardTitle>{t('merchant.settings.sessionSectionTitle')}</CardTitle>
          <CardDescription>{activeShop?.name}</CardDescription>
        </CardHeader>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm" className="lg:hidden">
            <Link to="/auth">{t('merchant.switchShop')}</Link>
          </Button>

          {!telegram.inTelegram ? (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => {
                signOut();
                void navigate('/auth', { replace: true });
              }}
            >
              {t('auth.signOut')}
            </Button>
          ) : null}
        </div>
      </Card>

      {shippingModal.open ? (
        <ShippingMethodModal
          tenantKey={tenantKey}
          currency={shopCurrency}
          editing={shippingModal.editing}
          onClose={() => setShippingModal({ open: false, editing: null })}
        />
      ) : null}

      <BottomSheet
        open={currencyWizardOpen}
        onClose={() => setCurrencyWizardOpen(false)}
        title={t('merchant.currencyWizard.title')}
        description={t('merchant.currencyWizard.desc')}
        size="tall"
      >
        <CurrencyChangeWizard
          currentCurrency={shopCurrency}
          role={activeShop?.role ?? null}
          onReloadShop={() => {
            void shopQuery.refetch();
          }}
          onApplied={(nextCurrency) => {
            updateActiveTenant({ currency: nextCurrency });
          }}
        />
      </BottomSheet>

      {deletingShipping ? (
        <ConfirmDialog
          open
          title={t('merchant.shipping.deleteTitle')}
          description={t('merchant.shipping.confirmDelete', { name: deletingShipping.name })}
          busy={deleteShippingMutation.isPending}
          onConfirm={() => deleteShippingMutation.mutate(deletingShipping.id)}
          onCancel={() => setDeletingShipping(null)}
        />
      ) : null}
    </div>
  );
}
