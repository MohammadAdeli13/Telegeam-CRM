import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronDown,
  CreditCard,
  Image as ImageIcon,
  Inbox,
  LogIn,
  MessageCircle,
  Plus,
  RefreshCw,
  Send,
  Store,
  Trash2,
  Truck,
  Users,
  type IconComponent,
} from '@/shared/ui/icons';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { buildOpenInTelegramUrl } from '@/app/tma-entry';
import { useAuth } from '@/features/auth/auth-context';
import { usePermissions } from '@/features/auth/permissions';
import { apiClient, problemMessage } from '@/shared/api/client';
import { uploadDefaultProductImage, uploadShopLogo } from '@/shared/api/uploads';
import { isSupportedImageFile } from '@/shared/lib/image-file';
import {
  formatMoney,
  formatNumber,
  getCurrencyUnit,
  isValidOptionalPhone,
  isValidOptionalTelegramUsername,
  normalizeTelegramUsername,
  toLatinDigits,
  toNumber,
} from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { shopProfileQueryKey } from './shop-query';
import { copyTextToClipboard, openTelegramLink, triggerHaptic } from '@/shared/lib/telegram';
import { Badge } from '@/shared/ui/badge';
import { BottomSheet } from '@/shared/ui/bottom-sheet';
import { Button } from '@/shared/ui/button';
import { ConfirmDialog } from '@/shared/ui/confirm-dialog';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { Select } from '@/shared/ui/select';
import { ErrorState, LoadingState } from '@/shared/ui/state-views';
import { StickyFormFooter } from '@/shared/ui/sticky-form-footer';
import { ChannelConnectionPanel } from './ChannelConnectionPanel';
import { MERCHANT_FEATURE, useMerchantFeatures } from './useMerchantFeatures';
import { Switch } from '@/shared/ui/switch';
import { Textarea } from '@/shared/ui/textarea';
import type { components } from '@/types/api';
// `merchant.allowPublicWebCatalog.*` (ADR-0015 §3.2) ships with the v0.3.5-a copy.
import '@/shared/lib/i18n-v035a';
// v0.6.0 — `merchant.digital.*` (delivery type, code pool) ships with this chunk.
import '@/shared/lib/i18n-v060';
// v0.4.0 §2.2 — the channel-block and shipping-summary copy lives in `merchantB.*`.
import '@/shared/lib/i18n-v070-merchant-b';
// v0.8.0 §7.2 — `staff.owner.ownerOnlyHint`, the one line under a read-only section for a MerchantStaff.
import '@/shared/lib/i18n-v080-staff';
import { parseSettingDisplayValue, serializeSettingValue } from './merchant-state';
import { CurrencyChangeWizard } from './CurrencyChangeWizard';
import { ShippingMethodModal } from './ShippingMethodModal';

type MerchantShopDto = components['schemas']['MerchantShopDto'];
type UpdateShopBody = components['schemas']['UpdateMerchantShopRequest'];
/**
 * ADR-0015 §3.2 as the generated contract states it: `MerchantShopDto` carries
 * `allowPublicWebCatalog: boolean` (required, `@default false`) and
 * `UpdateMerchantShopRequest` accepts it as `boolean | null`, so nothing is widened
 * locally any more. The DTO has **no** `webCatalogUrl` — only the prepared-share
 * payload does — so the web link is composed from the slug below.
 */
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

/** W7-1 — the five multi-value contact channels, each held as a list of raw rows. */
type ContactListField = 'phones' | 'emails' | 'channels' | 'instagrams' | 'websites';

/** W7-1 — the structured contact block of `ShopSetting` keys. */
interface ContactDraft extends Record<ContactListField, string[]> {
  hours: string;
  address: string;
}

/** Inline form feedback: one banner component for every section (DESIGN_SPEC §6.7). */
type Msg = { ok: boolean; text: string };
/**
 * `webCatalog` is the opt-in public-catalog switch (ADR-0015 §3.2). It rides the
 * shop PATCH like the other two sections, but it commits on toggle instead of a
 * form submit, so it keeps its own feedback slot.
 */
type ShopSection = 'profile' | 'checkout' | 'webCatalog';

/** W7-2 — every collapsed section of this page, keyed by its `data-testid` suffix. */
type SectionId =
  | 'profile'
  | 'link'
  | 'branding'
  | 'currency'
  | 'checkout'
  | 'shipping'
  | 'details'
  | 'channel'
  | 'session'
  | 'staff';

/**
 * W6-8 / W7-1 / W8-7 — every structured key the shop-info section renders itself. This is
 * an exact mirror of `StorefrontAboutProjection.ConsumedKeys` (16 keys) in
 * `backend/src/TelegramCrm.Application/Storefront/StorefrontAboutProjection.cs`: the
 * projection matches them case-insensitively and never repeats them in `customFields`,
 * so saving one as a custom field would write the same setting twice and the buyer would
 * see the structured value only. Keep the two lists in step.
 */
const CONSUMED_KEYS = new Set([
  'support_telegram',
  'support_telegram_accounts',
  'support_phone',
  'support_phones',
  'support_email',
  'support_emails',
  'telegram_channel',
  'telegram_channels',
  'instagram',
  'instagram_profiles',
  'website',
  'websites',
  'working_hours',
  'shop_address',
  'store_bio',
  'shipping_note',
]);

/** W6-8 caps, mirrored from the `ShopSetting` contract. */
const SUPPORT_ACCOUNT_LIMIT = 5;
/** W7-1 — `MaxContactListItems`, one cap per channel list. */
const CONTACT_VALUE_LIMIT = 5;
const SUPPORT_ACCOUNT_LABEL_MAX = 40;
const SUPPORT_PHONE_MAX = 32;
const SUPPORT_EMAIL_MAX = 254;
const SUPPORT_HANDLE_MAX = 64;
const CONTACT_CHANNEL_MAX = 32;
const SUPPORT_WEBSITE_MAX = 300;
const SUPPORT_HOURS_MAX = 200;
const SUPPORT_ADDRESS_MAX = 300;
const SUPPORT_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SUPPORT_WEBSITE_PATTERN = /^https:\/\/[^\s.]+\.[^\s]+$/;

const EMPTY_CONTACT: ContactDraft = {
  phones: [''],
  emails: [''],
  channels: [''],
  instagrams: [''],
  websites: [''],
  hours: '',
  address: '',
};

const IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function formatCardNumber(raw: string): string {
  const digits = toLatinDigits(raw).replace(/[\s-]/gu, '').replace(/\D/gu, '').slice(0, 16);
  return digits.match(/.{1,4}/gu)?.join(' ') ?? '';
}


/**
 * W8-7 — the custom-field NAME is buyer-facing copy now, not a slug. This mirrors the
 * backend gate in `backend/src/TelegramCrm.Application/Storefront/StorefrontAboutProjection.cs`
 * (`MaxCustomFieldKeyLength` + `CustomFieldKeyRegex` = `\A[^\x00-\x1F\x7F]{1,64}\z`):
 * any printable character is accepted — Persian, Arabic, upper/lower Latin, digits,
 * spaces and punctuation — the name is trimmed once and published verbatim. Only the
 * C0 controls and DEL are refused here; empty, over-long and reserved names are
 * rejected by the predicates below.
 */
const CUSTOM_KEY_MAX_LENGTH = 64;

/** C0 controls (`\0..\x1F`) and DEL (`\x7F`) are the only characters refused (W8-7). */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}
const RESERVED_SEGMENT = /^(internal|secret|token|key|password)/;

/** Trim only: the spelling the merchant typed is what the storefront publishes. */
function normalizeSettingKey(raw: string): string {
  return raw.trim();
}

/**
 * Same gate as the projection: 1–64 printable UTF-16 units, no leading `_`, and no
 * `._-`-separated segment starting with an internal prefix (matched case-insensitively,
 * exactly like the backend, while the published name keeps its original case).
 */
function isPublishableSettingKey(key: string): boolean {
  if (key.length === 0 || key.length > CUSTOM_KEY_MAX_LENGTH || hasControlCharacter(key)) {
    return false;
  }
  if (key.startsWith('_')) {
    return false;
  }
  return !key
    .toLowerCase()
    .split(/[._-]/)
    .some((segment) => RESERVED_SEGMENT.test(segment));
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

/**
 * W7-1 — the plural key wins whenever it holds at least one usable entry; a shop that
 * only ever wrote the legacy scalar still gets a one-row list (F-3 in both directions).
 * One empty row is always present so the field is never hidden from the merchant.
 *
 * `maxLength` mirrors the backend's `NormalizeContactEntry`: an over-cap hand-edited
 * entry is DROPPED (never truncated), so one stale value can no longer make the whole
 * section fail its next save with a 400.
 */
function parseContactList(rawList: string, legacyValue: string, maxLength: number): string[] {
  const values: string[] = [];
  try {
    const parsed: unknown = JSON.parse(rawList);
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (typeof entry === 'string' && entry.trim() && entry.length <= maxLength) {
          values.push(entry);
        }
      }
    }
  } catch {
    // Malformed JSON behaves like an empty list; the legacy scalar still applies.
  }
  const legacy = legacyValue.trim();
  if (values.length === 0 && legacy && legacy.length <= maxLength) {
    values.push(legacy);
  }
  return values.length > 0 ? values.slice(0, CONTACT_VALUE_LIMIT) : [''];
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

const trimContactValue = (raw: string): string => raw.trim();

/**
 * W7-1 (lever L2) — one descriptor per contact channel: the settings key pair, the copy,
 * the cap and the normalise/validate pair. The editor is rendered from this array and the
 * save path loops over it, so a channel is never written twice by hand.
 * `name` resolves the copy keys (`merchant.settings.<name>Label` / `<name>Placeholder`).
 */
interface ContactFieldConfig {
  field: ContactListField;
  id: string;
  key: string;
  legacyKey: string;
  name: string;
  maxLength: number;
  type?: 'tel' | 'email' | 'url';
  normalise: (raw: string) => string;
  valid?: (raw: string) => boolean;
  errorKey?: string;
}

const CONTACT_FIELDS: ContactFieldConfig[] = [
  { field: 'phones', id: 'setting-support-phone', key: 'support_phones', legacyKey: 'support_phone', name: 'supportPhone', maxLength: SUPPORT_PHONE_MAX, type: 'tel', normalise: trimContactValue, valid: isValidOptionalPhone, errorKey: 'merchant.settings.validationSupportPhone' },
  { field: 'emails', id: 'setting-support-email', key: 'support_emails', legacyKey: 'support_email', name: 'supportEmail', maxLength: SUPPORT_EMAIL_MAX, type: 'email', normalise: trimContactValue, valid: isSupportEmailValid, errorKey: 'merchant.settings.validationSupportEmail' },
  { field: 'channels', id: 'setting-telegram-channel', key: 'telegram_channels', legacyKey: 'telegram_channel', name: 'telegramChannel', maxLength: CONTACT_CHANNEL_MAX, normalise: normalizeTelegramUsername, valid: isValidOptionalTelegramUsername, errorKey: 'merchant.settings.validationSupportUsername' },
  { field: 'instagrams', id: 'setting-instagram', key: 'instagram_profiles', legacyKey: 'instagram', name: 'instagram', maxLength: SUPPORT_HANDLE_MAX, normalise: normalizeInstagramHandle },
  { field: 'websites', id: 'setting-website', key: 'websites', legacyKey: 'website', name: 'website', maxLength: SUPPORT_WEBSITE_MAX, type: 'url', normalise: trimContactValue, valid: isSupportWebsiteValid, errorKey: 'merchant.settings.validationSupportWebsite' },
];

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
  className,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string | null;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className}>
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

/** One field inside a dynamic row: everything the builder needs, resolved by the caller. */
interface RowFieldSpec {
  key: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
  id?: string;
  placeholder?: string;
  maxLength?: number;
  ltr?: boolean;
  type?: 'tel' | 'email' | 'url';
  error?: string | null;
}

/**
 * W7-1 (lever L1) — THE dynamic-row group. Support accounts, the custom key/value rows and
 * all five contact channels are one component; nothing here knows what a "channel" is.
 * Row 1 can never be removed (`canRemove`), so a group always keeps one editable row.
 */
function RepeatableRows<Row extends { id: string }>({
  groupId,
  title,
  description,
  rows,
  fieldsForRow,
  onAdd,
  addLabel,
  max,
  maxHint,
  onRemove,
  removeAriaLabel,
  canRemove,
  disabled = false,
}: {
  groupId: string;
  title?: string;
  description?: string;
  rows: Row[];
  fieldsForRow: (row: Row, index: number) => RowFieldSpec[];
  onAdd: () => void;
  addLabel: string;
  max?: number;
  maxHint?: string;
  onRemove?: (row: Row, index: number) => void;
  removeAriaLabel?: (row: Row, index: number) => string;
  canRemove?: (row: Row, index: number) => boolean;
  /** v0.8.0 PR-2 — read-only visit: values stay visible, add/remove/typing stop. */
  disabled?: boolean;
}) {
  const atMax = max !== undefined && rows.length >= max;
  const body = (
    <>
      <div className="space-y-2.5">
        {rows.map((row, index) => {
          const fields = fieldsForRow(row, index);
          const multi = fields.length > 1;
          const removable = onRemove !== undefined && (canRemove?.(row, index) ?? true);
          return (
            <div
              key={row.id}
              data-row-id={`${groupId}-${row.id}`}
              className={
                multi
                  ? 'grid grid-cols-1 gap-2 rounded-control border border-border bg-card p-3 sm:grid-cols-[1fr_1.4fr_auto] sm:items-end'
                  : 'flex items-end gap-2'
              }
            >
              {fields.map((field) => {
                const id = field.id ?? `${groupId}-${row.id}-${field.key}`;
                return (
                  <Field
                    key={field.key}
                    id={id}
                    label={field.label}
                    error={field.error}
                    className={multi ? undefined : 'min-w-0 flex-1'}
                  >
                    <Input
                      id={id}
                      dir={field.ltr ? 'ltr' : undefined}
                      type={field.type ?? 'text'}
                      inputMode={field.type}
                      maxLength={field.maxLength}
                      value={field.value}
                      placeholder={field.placeholder}
                      disabled={disabled}
                      aria-invalid={field.error ? true : undefined}
                      aria-describedby={field.error ? `${id}-error` : undefined}
                      onChange={(event) => field.onChange(event.target.value)}
                    />
                  </Field>
                );
              })}

              {removable ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={removeAriaLabel?.(row, index)}
                  onClick={() => onRemove?.(row, index)}
                  disabled={disabled}
                  className="min-h-11 text-destructive-soft-foreground"
                >
                  <Trash2 className="size-4" aria-hidden="true" />
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={atMax || disabled}
          onClick={onAdd}
        >
          <Plus className="size-4" aria-hidden="true" />
          {addLabel}
        </Button>
        {atMax && maxHint ? (
          <p className="text-caption text-muted-foreground">{maxHint}</p>
        ) : null}
      </div>
    </>
  );

  // A titled group is one named record list (support accounts, custom fields); an
  // untitled one is a plain repeatable field (a contact channel), so it adds no
  // second accessible name that would duplicate the field's own label.
  if (!title) {
    return body;
  }

  return (
    <div
      role="group"
      aria-labelledby={`${groupId}-title`}
      className="space-y-3 rounded-control border border-border bg-background p-3"
    >
      <div>
        <h3 id={`${groupId}-title`} className="text-label text-foreground">
          {title}
        </h3>
        {description ? (
          <p className="mt-1 text-caption text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {body}
    </div>
  );
}

/**
 * W7-2 / Wave 10 B-4 — one collapsed section. Native `<details>`/`<summary>`: zero
 * dependency, keyboard and expanded-state semantics for free, and the chevron
 * rotates off `group-open`.
 *
 * The header is a three-zone budget: a soft squircle icon frame, the title (which
 * WRAPS instead of truncating mid-word — it is copy the merchant must read), and a
 * trailing live-status pill that keeps its own width (`shrink-0`), so at 390 px a
 * long Persian title takes a second line and the pill is never clipped.
 *
 * `open` is never a React prop — the browser owns it, and the page only forces a
 * section open through the imperative ref map when a save has to show an error (see
 * `openSection`).
 */
function SettingsSection({
  id,
  icon: Icon,
  title,
  description,
  summary,
  dirty,
  register,
  onOpen,
  className,
  flushFooter,
  children,
}: {
  id: SectionId;
  icon: IconComponent;
  title: string;
  description?: string;
  summary?: ReactNode;
  dirty?: boolean;
  register: (id: SectionId, node: HTMLDetailsElement | null) => void;
  /** v0.8.0 PR-2 — fires the first time the section is expanded (lazy body mount). */
  onOpen?: () => void;
  className?: string;
  /** A pinned form footer owns the bottom edge; drop the wrapper's trailing padding. */
  flushFooter?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <details
      ref={(node) => register(id, node)}
      onToggle={(event) => {
        if (event.currentTarget.open) {
          onOpen?.();
        }
      }}
      className={`group rounded-card border border-border bg-card text-card-foreground ${className ?? ''}`}
    >
      <summary
        data-testid={`settings-section-${id}`}
        className="flex min-h-11 cursor-pointer list-none items-start gap-2 px-4 py-3 text-start"
      >
        <span
          className="flex size-8 shrink-0 items-center justify-center rounded-control bg-primary/10 text-primary-text"
          aria-hidden="true"
        >
          <Icon className="size-4" strokeWidth={1.75} />
        </span>
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-card-title text-foreground">{title}</span>
          {dirty ? (
            <span className="shrink-0 rounded-full bg-warning-soft px-2.5 py-0.5 text-caption text-warning-foreground">
              {t('merchant.settings.unsaved')}
            </span>
          ) : null}
          {summary ? (
            <span className="ms-auto max-w-full shrink-0 rounded-full bg-primary-soft px-2.5 py-0.5 text-caption text-primary-soft-foreground">
              <bdi className="line-clamp-2 break-words">{summary}</bdi>
            </span>
          ) : null}
        </span>
        <ChevronDown
          className="size-4 shrink-0 transition-transform duration-150 group-open:rotate-180"
          strokeWidth={1.75}
          aria-hidden="true"
        />
      </summary>
      <div className={`space-y-4 border-t border-border p-4 ${flushFooter ? 'pb-0' : ''}`}>
        {description ? (
          <p className="text-caption text-muted-foreground">{description}</p>
        ) : null}
        {children}
      </div>
    </details>
  );
}

function ToggleRow({
  id,
  label,
  hint,
  checked,
  onChange,
  disabled = false,
}: {
  id: string;
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-2 rounded-control border border-border bg-background p-3">
      <div className="min-w-0">
        <p className="text-label text-foreground">{label}</p>
        {hint ? <p className="mt-1 text-caption text-muted-foreground">{hint}</p> : null}
      </div>
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        disabled={disabled}
        ariaLabel={label}
      />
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
          onClick={(event) => {
            // Reset on open, never in `onChange`: clearing the value while the
            // handler still reads the File invalidates the Android WebView URI.
            event.currentTarget.value = '';
          }}
          onChange={(event) => {
            onFile(event.target.files?.[0] ?? null);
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

/** Discard + Save row (§6.7): outline reset, default submit, pinned to the sheet bottom (FR-2). */
function FormActions({
  dirty,
  busy,
  disabled = false,
  saveLabel,
  onDiscard,
}: {
  dirty: boolean;
  busy: boolean;
  /** v0.8.0 PR-2 — the caller's permission gate; never changes the label. */
  disabled?: boolean;
  saveLabel: string;
  onDiscard: () => void;
}) {
  const { t } = useTranslation();
  return (
    // P0-2 — page-level form: the footer must clear the fixed bottom navigation.
    <StickyFormFooter raised>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-h-11"
          onClick={onDiscard}
          disabled={!dirty || busy || disabled}
        >
          {t('common.discard')}
        </Button>
        <Button type="submit" size="sm" className="min-h-11" disabled={!dirty || busy || disabled}>
          {busy ? t('common.saving') : saveLabel}
        </Button>
      </div>
    </StickyFormFooter>
  );
}

/**
 * v0.8.0 PR-2 — the owner's staff surface. Declared at module scope so the lazy
 * component keeps one identity across renders (a `lazy()` inside the component
 * would remount and refetch on every parent render); the chunk is only requested
 * once the owner expands the section.
 */
const StaffSectionBody = lazy(() => import('./StaffSectionBody'));

export function MerchantSettingsPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { session, telegram, updateActiveTenant, signOut } = useAuth();
  const lang = normalizeLanguage(i18n.language);
  const activeShop = session?.activeTenant;
  const tenantKey = activeShop?.id ?? 'none';
  // v0.8.0 PR-2 — staff management is the owner's surface: `MerchantStaff` never
  // gets the section, so no `/staff` request is ever issued for them.
  const { can, isOwner } = usePermissions();
  const [staffOpen, setStaffOpen] = useState(false);
  const staffVisible = isOwner;
  // v0.8.0 §7.2 — one gate for the whole page. The route lets `settings.write` and
  // the owner in; every section below then follows the PR-2 predicate table:
  // owner-only sections disappear, write sections keep their fields with the commit
  // disabled and one hint, and `can()` is `true` for the owner by construction.
  const canWriteSettings = can('settings.write');
  /**
   * v0.8.0 §7.2 / §2.3 row 3+5 — `profile`, `link`, `checkout` and `details` are the
   * OWNER-ONLY surfaces: shop identity (name/slug), the payment methods and the card
   * number, and the shop settings document all commit through `PATCH /shop/` and
   * `PUT /settings/`, which carry the owner policy. `settings.write` does NOT unlock
   * them — a `sales_admin`/`shop_manager` member reads them and writes nothing, so the
   * gate here is the ROLE, not the code array. `branding` and `shipping` stay on the
   * code gate: their endpoints are `settings.write` (§7.2).
   */
  const ownerLocked = !isOwner;
  const ownerOnlyHint = t('staff.owner.ownerOnlyHint');
  const { flags: merchantFlags } = useMerchantFeatures(tenantKey);
  const channelIngestionOn = merchantFlags[MERCHANT_FEATURE.channelIngestion] === true;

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
    /** §4.3 — the storefront low-stock badge threshold (0…999; `0` disables the badge). */
    lowStockThreshold: '5',
    cardNumber: '',
    cardHolderName: '',
    bankName: '',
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
  const [contact, setContact] = useState<ContactDraft>(EMPTY_CONTACT);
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

  /**
   * ADR-0015 §3.2 — public web catalog. The switch commits immediately, so its
   * chosen value is held as an optimistic override on top of the cached shop
   * (`null` = follow the server). Reverting to `null` on failure keeps the server
   * as the single source of truth without copying the DTO into state.
   */
  const [webCatalogOverride, setWebCatalogOverride] = useState<boolean | null>(null);
  const [webLinkCopied, setWebLinkCopied] = useState(false);
  const [catalogMsg, setCatalogMsg] = useState<Msg | null>(null);

  const uiTimersRef = useRef(new Map<string, number>());
  const isMountedRef = useRef(false);
  useEffect(() => {
    const uiTimers = uiTimersRef.current;
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      for (const timer of uiTimers.values()) {
        window.clearTimeout(timer);
      }
      uiTimers.clear();
    };
  }, []);
  const scheduleUiTimeout = useCallback((key: string, callback: () => void, delay: number) => {
    const existingTimer = uiTimersRef.current.get(key);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
    }
    const timer = window.setTimeout(() => {
      uiTimersRef.current.delete(key);
      if (isMountedRef.current) {
        callback();
      }
    }, delay);
    uiTimersRef.current.set(key, timer);
  }, []);

  /**
   * W7-2 — the `<details>` elements are uncontrolled, so a section is re-opened by
   * writing the DOM property (never the React `open` prop, which the browser's own
   * toggle would fight on the next render).
   */
  const sectionRefs = useRef<Partial<Record<SectionId, HTMLDetailsElement | null>>>({});
  const registerSection = useCallback((id: SectionId, node: HTMLDetailsElement | null) => {
    sectionRefs.current[id] = node;
  }, []);
  const openSection = useCallback((id: SectionId) => {
    const node = sectionRefs.current[id];
    if (node && !node.open) {
      node.open = true;
    }
  }, []);

  const shopQuery = useQuery({
    queryKey: shopProfileQueryKey(tenantKey),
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

  /**
   * W7-2 — a failed query renders its ErrorState *inside* a collapsed section, so the
   * failure and its retry would be invisible. Keyed on the error flags (never a render-
   * time call) so the section opens once the query settles into its error state.
   */
  useEffect(() => {
    if (settingsQuery.isError) {
      openSection('details');
    }
    if (shippingQuery.isError) {
      openSection('shipping');
    }
  }, [openSection, settingsQuery.isError, shippingQuery.isError]);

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
      lowStockThreshold: String(toNumber(shop.lowStockThreshold, 5)),
      cardNumber: shop.cardNumber ?? '',
      cardHolderName: shop.cardHolderName ?? '',
      bankName: shop.bankName ?? '',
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
      // W7-1 — the plural list wins, the legacy scalar keeps a pre-W7 shop visible.
      // Each channel carries its own cap so an over-cap stored entry is dropped.
      const readList = (key: string, legacyKey: string, maxLength: number) =>
        parseContactList(read(key), read(legacyKey), maxLength);
      setSupportAccounts(
        parseSupportAccounts(read('support_telegram_accounts'), read('support_telegram')),
      );
      setContact({
        phones: readList('support_phones', 'support_phone', SUPPORT_PHONE_MAX),
        emails: readList('support_emails', 'support_email', SUPPORT_EMAIL_MAX),
        channels: readList('telegram_channels', 'telegram_channel', CONTACT_CHANNEL_MAX),
        instagrams: readList('instagram_profiles', 'instagram', SUPPORT_HANDLE_MAX),
        websites: readList('websites', 'website', SUPPORT_WEBSITE_MAX),
        hours: read('working_hours'),
        address: read('shop_address'),
      });
      setStoreBio(read('store_bio'));
      setShippingNote(read('shipping_note'));
      setCustomRows(
        settings
          .filter((item) => !CONSUMED_KEYS.has(item.key.trim().toLowerCase()))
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

  /** Patch one row of a record list (`supportAccounts`, `customRows`) and mark details dirty. */
  const patchRow = <Row extends { id: string }>(
    setter: (update: (prev: Row[]) => Row[]) => void,
    id: string,
    patch: Partial<Row>,
  ) => {
    setter((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
    setDetailsDirty(true);
  };

  /** W7-1 — one row of one contact channel; every change marks the whole section dirty. */
  const setContactValue = (field: ContactListField, index: number, next: string) => {
    setContact((prev) => ({
      ...prev,
      [field]: prev[field].map((item, itemIndex) => (itemIndex === index ? next : item)),
    }));
    setDetailsDirty(true);
  };

  const addContactValue = (field: ContactListField) => {
    setContact((prev) => ({
      ...prev,
      [field]:
        prev[field].length >= CONTACT_VALUE_LIMIT ? prev[field] : [...prev[field], ''],
    }));
    setDetailsDirty(true);
  };

  const removeContactValue = (field: ContactListField, index: number) => {
    setContact((prev) => ({
      ...prev,
      [field]: prev[field].filter((_, itemIndex) => itemIndex !== index),
    }));
    setDetailsDirty(true);
  };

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
      /**
       * The public-catalog switch commits on its own (no form submit), so it must
       * not refetch this query: `applyShopDraft` reseeds the profile and checkout
       * drafts from it, and a refetch would silently throw away half-typed edits.
       * The switch reads its own optimistic value instead; the next natural refetch
       * (focus/rebuild) reconciles the cache.
       */
      void queryClient.invalidateQueries(
        vars.section === 'webCatalog'
          ? { queryKey: shopProfileQueryKey(tenantKey), refetchType: 'none' }
          : { queryKey: shopProfileQueryKey(tenantKey) },
      );
      void queryClient.invalidateQueries({ queryKey: ['storefront-shop', updated.slug] });
      if (vars.section === 'webCatalog') {
        setCatalogMsg({ ok: true, text: t('merchant.allowPublicWebCatalog.saved') });
        scheduleUiTimeout('catalogMsg', () => setCatalogMsg(null), 2500);
        return;
      }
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
        scheduleUiTimeout('profileMsg', () => setProfileMsg(null), 2500);
      } else {
        setCheckoutDirty(false);
        setCheckoutMsg(done);
        scheduleUiTimeout('checkoutMsg', () => setCheckoutMsg(null), 2500);
      }
    },
    onError: (err, vars) => {
      triggerHaptic('error');
      // W7-2 — a rejected save must land on a visible error, so its section opens.
      if (vars.section === 'webCatalog') {
        // Revert the optimistic switch to the server truth and surface the copy.
        setWebCatalogOverride(null);
        openSection('link');
        setCatalogMsg({
          ok: false,
          text: `${t('merchant.allowPublicWebCatalog.saveError')} ${problemMessage(err, t)}`,
        });
        return;
      }
      openSection(vars.section);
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
      void queryClient.invalidateQueries({ queryKey: shopProfileQueryKey(tenantKey) });
      void queryClient.invalidateQueries({ queryKey: ['storefront-shop', updated.slug] });
    },
    onError: (err) => {
      triggerHaptic('error');
      // W7-2 — the branding banner lives inside the collapsed section.
      openSection('branding');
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
      scheduleUiTimeout('detailsMsg', () => setDetailsMsg(null), 2500);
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
      // W7-2 — the validation error banner lives inside the collapsed section.
      openSection('details');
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
      // W7-2 — the shipping banner lives inside the collapsed section.
      openSection('shipping');
      setShippingMsg({ ok: false, text: problemMessage(err, t) });
    },
  });

  /**
   * Wave 10 B-4 — the inline enable switch on a shipping card. Same endpoint as the
   * edit sheet's save (`PATCH /merchant/shipping-methods/{id}`, every field
   * optional), narrowed to `{ isActive }` so flipping one card never rewrites the
   * name, price or address rules.
   */
  const toggleShippingActiveMutation = useMutation({
    mutationFn: async ({ id, isActive }: { id: string; isActive: boolean }) => {
      const { error } = await apiClient.PATCH('/api/v1/merchant/shipping-methods/{id}', {
        params: { path: { id } },
        body: { isActive },
      });
      if (error) {
        throw error;
      }
    },
    onSuccess: () => {
      triggerHaptic('success');
      setShippingMsg(null);
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'shipping-methods'] });
    },
    onError: (err) => {
      triggerHaptic('error');
      // W7-2 — the shipping banner lives inside the collapsed section.
      openSection('shipping');
      setShippingMsg({ ok: false, text: problemMessage(err, t) });
    },
  });

  const handleProfileSubmit = (event: FormEvent) => {
    event.preventDefault();
    setProfileMsg(null);
    if (shopName.trim().length < 2) {
      openSection('profile');
      setProfileMsg({ ok: false, text: t('onboarding.validationName') });
      return;
    }
    // v0.5.0 item 2 — the seller channel is owned by `<ChannelConnectionPanel>`
    // (one verified link, set through the connect flow). The profile form no longer
    // carries a free-text channel field, so the body omits `telegramChannel`
    // entirely: PATCH leaves the stored value untouched instead of rewriting it
    // from a stale draft.
    shopMutation.mutate({ section: 'profile', body: { name: shopName.trim(), defaultLanguage } });
  };

  const thresholdInvalid = (() => {
    const raw = checkout.lowStockThreshold.trim();
    if (raw === '') {
      return false;
    }
    const parsed = Number.parseInt(toLatinDigits(raw), 10);
    return !Number.isFinite(parsed) || parsed < 0 || parsed > 999;
  })();

  const handleCheckoutSubmit = (event: FormEvent) => {
    event.preventDefault();
    setCheckoutMsg(null);
    const digitsOnly = toLatinDigits(checkout.cardNumber).replace(/\D/g, '');
    if (checkout.enableCardToCard && digitsOnly.length < 12) {
      openSection('checkout');
      setCheckoutMsg({ ok: false, text: t('merchant.checkoutSettings.cardNumberRequired') });
      return;
    }
    // §4.3 — 0…999 inclusive; anything else is rejected before the PATCH (the server's
    // `validation_failed` is the backstop, not the first line of defence).
    const parsedThreshold = Number.parseInt(toLatinDigits(checkout.lowStockThreshold).trim(), 10);
    if (!Number.isFinite(parsedThreshold) || parsedThreshold < 0 || parsedThreshold > 999) {
      openSection('checkout');
      setCheckoutMsg({ ok: false, text: t('merchant.settings.lowStockThresholdInvalid') });
      return;
    }
    shopMutation.mutate({
      section: 'checkout',
      body: {
        requireOrderApproval: checkout.requireOrderApproval,
        enablePayOnDelivery: checkout.enablePayOnDelivery,
        enableCardToCard: checkout.enableCardToCard,
        showStockCount: checkout.showStockCount,
        lowStockThreshold: parsedThreshold,
        cardNumber: toLatinDigits(checkout.cardNumber).replace(/[\s-]/gu, ''),
        cardHolderName: checkout.cardHolderName.trim(),
        bankName: checkout.bankName.trim(),
      },
    });
  };

  const handleBrandingFile = (kind: 'logo' | 'default', file: File | null) => {
    setBrandingMsg(null);
    if (!file) {
      return;
    }
    if (!isSupportedImageFile(file)) {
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
    if (!shopLink) {
      return;
    }
    const ok = await copyTextToClipboard(shopLink);
    if (ok) {
      triggerHaptic('success');
      setLinkCopied(true);
      scheduleUiTimeout('linkCopied', () => setLinkCopied(false), 2000);
    }
  };

  const handleDetailsSubmit = (event: FormEvent) => {
    event.preventDefault();
    setDetailsMsg(null);
    setDetailsChecked(true);
    // W7-2 — the error banner and the inline field errors both live in this section.
    openSection('details');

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
    // W7-1 — the same per-entry rules the projection applies, checked before the PUT.
    for (const channel of CONTACT_FIELDS) {
      const { valid, errorKey } = channel;
      if (valid && errorKey && contact[channel.field].some((value) => !valid(value))) {
        setDetailsMsg({ ok: false, text: t(errorKey) });
        return;
      }
    }

    // W8-7 — the name is buyer-facing copy: trim once, keep the merchant's spelling and
    // script (no lower-casing, no transliteration), and reject only what the projection
    // would drop. Reserved/consumed matching stays case-insensitive like the backend.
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

    // W7-1 / F-9 — one loop over the descriptors: drop the blanks, normalise, write the
    // JSON array under the plural key and mirror item 1 into the legacy scalar in the
    // SAME payload. An empty list omits both keys (the whole-set replace then clears them).
    for (const channel of CONTACT_FIELDS) {
      const values = contact[channel.field]
        .map(channel.normalise)
        .filter((value) => value.length > 0);
      const head = values[0];
      if (head === undefined) {
        continue;
      }
      push(channel.key, JSON.stringify(values), true);
      push(channel.legacyKey, head, false);
    }

    const pushText = (key: string, value: string) => {
      const trimmed = value.trim();
      if (trimmed) {
        push(key, trimmed, false);
      }
    };

    pushText('working_hours', contact.hours);
    pushText('shop_address', contact.address);
    pushText('store_bio', storeBio);
    pushText('shipping_note', shippingNote);

    for (const row of customRows) {
      // Verbatim: `راهنمای سایز` / `Size Guide` are stored exactly as typed (trimmed once).
      const key = normalizeSettingKey(row.key);
      if (!key) {
        setDetailsMsg({ ok: false, text: t('merchant.settings.emptyKey') });
        return;
      }
      if (!isPublishableSettingKey(key)) {
        setDetailsMsg({ ok: false, text: t('merchant.settings.invalidKey') });
        return;
      }
      // A consumed key belongs to its own block above (matched case-insensitively, exactly
      // like the projection); a repeated custom name would hit the (TenantId, Key) index.
      if (CONSUMED_KEYS.has(key.toLowerCase()) || seen.has(key)) {
        setDetailsMsg({ ok: false, text: t('merchant.settings.duplicateKey') });
        return;
      }
      push(key, row.value.trim(), true);
    }

    saveSettingsMutation.mutate(payload);
  };

  const shopProfile: MerchantShopDto | undefined = shopQuery.data;
  const shopCurrency = shopProfile?.currency ?? activeShop?.currency ?? 'IRT';
  const shopSlug = shopProfile?.slug ?? activeShop?.slug ?? null;
  // DTO first (the backend owns the absolute link); the helper only covers a
  // profile that has not been enriched yet, and a relative fallback is not a
  // copyable/shareable address — the actions stay disabled instead.
  const dtoShopLink = (shopProfile?.miniAppUrl ?? activeShop?.miniAppUrl ?? '').trim();
  const fallbackShopLink = buildOpenInTelegramUrl(shopSlug);
  const shopLink =
    dtoShopLink || (/^https?:\/\//i.test(fallbackShopLink) ? fallbackShopLink : '');
  const hasShopLink = shopLink.length > 0;
  /**
   * ADR-0015 §3.2 — the public catalog. The generated `MerchantShopDto` carries
   * `allowPublicWebCatalog` (required) but no `webCatalogUrl`, so the link is the SPA
   * route the visitor actually opens: same origin + `/s/{slug}`.
   */
  const webCatalogEnabled =
    webCatalogOverride ?? (shopProfile?.allowPublicWebCatalog === true);
  const webCatalogUrl = shopSlug
    ? `${typeof window === 'undefined' ? '' : window.location.origin}/s/${shopSlug}`
    : '';
  const hasWebCatalogUrl = webCatalogEnabled && webCatalogUrl.length > 0;

  /**
   * F2-1 — one PATCH per toggle flip. The switch shows the intent immediately;
   * `shopMutation.isPending` disables it until the server answers, and a failure
   * reverts it with the Gate-0 error copy inside the (auto-opened) link section.
   */
  const handleWebCatalogToggle = (next: boolean) => {
    setCatalogMsg(null);
    setWebCatalogOverride(next);
    shopMutation.mutate({ body: { allowPublicWebCatalog: next }, section: 'webCatalog' });
  };

  const handleCopyWebLink = async () => {
    if (!hasWebCatalogUrl) {
      return;
    }
    const ok = await copyTextToClipboard(webCatalogUrl);
    if (ok) {
      triggerHaptic('success');
      setWebLinkCopied(true);
      scheduleUiTimeout('webLinkCopied', () => setWebLinkCopied(false), 2000);
    }
  };
  const logoUrl = shopProfile?.logoUrl ?? activeShop?.logoUrl ?? null;
  const defaultProductImageUrl =
    shopProfile?.defaultProductImageUrl ?? activeShop?.defaultProductImageUrl ?? null;
  const shopGate = shopQuery.isLoading ? (
    <LoadingState rows={2} />
  ) : shopQuery.isError ? (
    <ErrorState onRetry={() => void shopQuery.refetch()} />
  ) : null;
  const shippingMethods = shippingQuery.data ?? [];
  const activeShippingCount = shippingMethods.filter((method) => method.isActive).length;
  const brandingBusy = brandingMutation.isPending;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h1 className="text-page-title text-foreground">{t('merchant.settings.title')}</h1>
        <p className="text-caption text-muted-foreground">{t('merchant.settings.subtitle')}</p>
      </div>

      {/* 1 — Shop profile */}
      <SettingsSection
        id="profile"
        icon={Store}
        title={t('merchant.settings.profileTitle')}
        description={t('merchant.settings.profileDesc')}
        summary={shopName || undefined}
        dirty={profileDirty}
        register={registerSection}
        flushFooter
      >
        {shopGate ?? (
          <form onSubmit={handleProfileSubmit} noValidate className="space-y-4">
            {/* v0.8.0 PR-2 — profile is visible to every member but only the OWNER may
                change it (shop identity is owner-only, §2.3 row 5): the fields go inert
                and ONE hint says why (the same `errors.forbidden` copy the API would
                answer with). `settings.write` does not help here. */}
            {ownerLocked ? (
              <p className="text-caption text-muted-foreground">{ownerOnlyHint}</p>
            ) : null}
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
                  disabled={ownerLocked}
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
                disabled={ownerLocked}
                onChange={(event) => {
                  setDefaultLanguage(event.target.value);
                  setProfileDirty(true);
                }}
              >
                <option value="fa">{t('app.persian')}</option>
                <option value="en">{t('app.english')}</option>
              </Select>
            </Field>

            {profileMsg ? <p role={profileMsg.ok ? 'status' : 'alert'} className={profileMsg.ok ? 'text-caption text-success-foreground' : 'text-caption text-destructive-soft-foreground'}>{profileMsg.text}</p> : null}

            <FormActions
              dirty={profileDirty}
              busy={shopMutation.isPending}
              disabled={ownerLocked}
              saveLabel={t('merchant.settings.saveProfile')}
              onDiscard={() => {
                if (shopProfile) {
                  applyShopDraft(shopProfile);
                }
              }}
            />
          </form>
        )}
      </SettingsSection>

      {/* F2.1 — shop ↔ Telegram channel link. The whole section (header included) is
          flag-gated, so a shop without `channel.ingestion` keeps the page byte-identical. */}
      {channelIngestionOn && isOwner ? (
        <SettingsSection
          id="channel"
          icon={Inbox}
          title={t('channel.title')}
          description={t('merchantB.channel.sectionDescription')}
          register={registerSection}
        >
          <ChannelConnectionPanel />
        </SettingsSection>
      ) : null}

      {/* 2 — Storefront Mini App link (built by the single ADR-0003 helper) */}
      <SettingsSection
        id="link"
        icon={Send}
        title={t('merchant.settings.storefrontLinkTitle')}
        description={t('merchant.settings.storefrontLinkDesc')}
        register={registerSection}
      >
        <div className="space-y-3">
          {/* v0.8.0 PR-2 — the link itself is readable for everyone; the one switch
              that writes the shop is owner-only (§2.3 row 3/5, `PATCH /shop/`), so it
              is disabled for every `MerchantStaff` whatever codes they hold. */}
          {ownerLocked ? (
            <p className="text-caption text-muted-foreground">{ownerOnlyHint}</p>
          ) : null}
          {/* ADR-0015 §3.2 — the opt-in switch. It commits on flip, so it is not
              part of the profile form and has no dirty state / Save button. */}
          <ToggleRow
            id="chk-public-web-catalog"
            label={t('merchant.allowPublicWebCatalog.title')}
            hint={t('merchant.allowPublicWebCatalog.description')}
            checked={webCatalogEnabled}
            disabled={shopMutation.isPending || ownerLocked}
            onChange={handleWebCatalogToggle}
          />
          <p className="text-caption text-muted-foreground">
            {t('merchant.allowPublicWebCatalog.propagationNote')}
          </p>

          {hasWebCatalogUrl ? (
            <div className="space-y-2">
              <p className="text-label text-foreground">
                {t('merchant.allowPublicWebCatalog.webLinkTitle')}
              </p>
              <Input
                dir="ltr"
                readOnly
                value={webCatalogUrl}
                aria-label={t('merchant.allowPublicWebCatalog.webLinkTitle')}
                className="cursor-default"
              />
              <Button type="button" variant="outline" size="sm" onClick={() => void handleCopyWebLink()}>
                {webLinkCopied
                  ? t('merchant.allowPublicWebCatalog.copied')
                  : t('merchant.allowPublicWebCatalog.copy')}
              </Button>
            </div>
          ) : null}

          <Feedback msg={catalogMsg} />

          <Input
            dir="ltr"
            readOnly
            value={shopLink}
            placeholder={t('merchant.settings.storefrontLinkTitle')}
            aria-label={t('merchant.settings.storefrontLinkTitle')}
            className="cursor-default"
          />
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!hasShopLink}
              aria-disabled={!hasShopLink}
              onClick={() => void handleCopyLink()}
            >
              {linkCopied ? t('merchant.linkCopied') : t('merchant.copyShopLink')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!hasShopLink}
              aria-disabled={!hasShopLink}
              onClick={() => {
                if (shopLink) {
                  openTelegramLink(shopLink);
                }
              }}
            >
              {t('merchant.settings.openInTelegram')}
            </Button>
          </div>
        </div>
      </SettingsSection>

      {/* 3 — Branding. v0.8.0 PR-2 — uploads are `settings.write`; a member without
          it loses the section rather than a slot whose picker could only fail. */}
      {canWriteSettings ? (
      <SettingsSection
        id="branding"
        icon={ImageIcon}
        title={t('merchant.settings.brandingTitle')}
        description={t('merchant.settings.brandingDesc')}
        register={registerSection}
      >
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
      </SettingsSection>
      ) : null}

      {/* 4 — Currency (read-only value; the wizard owns every write) — v0.8.0 PR-2:
          the currency wizard is the owner's, so the section is owner-only. */}
      {isOwner ? (
      <SettingsSection
        id="currency"
        icon={RefreshCw}
        title={t('onboarding.currencyLabel')}
        summary={getCurrencyUnit(shopCurrency, lang)}
        register={registerSection}
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1">
            <Label htmlFor="settings-shop-currency">{t('onboarding.currencyLabel')}</Label>
            <Input
              id="settings-shop-currency"
              dir="auto"
              value={getCurrencyUnit(shopCurrency, lang)}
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
      </SettingsSection>
      ) : null}

      {/* 5 — Checkout, payment & order approval */}
      <SettingsSection
        id="checkout"
        icon={CreditCard}
        title={t('merchant.checkoutSettings.sectionTitle')}
        description={t('merchant.checkoutSettings.sectionDesc')}
        dirty={checkoutDirty}
        register={registerSection}
        flushFooter
      >
        {shopGate ?? (
          <form onSubmit={handleCheckoutSubmit} noValidate className="space-y-4">
            {/* v0.8.0 PR-2 — the checkout switches stay readable; the write is the
                owner's (§2.3 row 3, payment settings + card number are non-delegable),
                so every control here is inert for a `MerchantStaff` regardless of
                `settings.write`. */}
            {ownerLocked ? (
              <p className="text-caption text-muted-foreground">{ownerOnlyHint}</p>
            ) : null}
            <ToggleRow
              id="chk-require-approval"
              label={t('merchant.checkoutSettings.requireApprovalLabel')}
              hint={t('merchant.checkoutSettings.requireApprovalHint')}
              checked={checkout.requireOrderApproval}
              disabled={ownerLocked}
              onChange={(next) => {
                setCheckout((prev) => ({ ...prev, requireOrderApproval: next }));
                setCheckoutDirty(true);
              }}
            />
            <ToggleRow
              id="chk-pay-on-delivery"
              label={t('merchant.checkoutSettings.enablePayOnDeliveryLabel')}
              checked={checkout.enablePayOnDelivery}
              disabled={ownerLocked}
              onChange={(next) => {
                setCheckout((prev) => ({ ...prev, enablePayOnDelivery: next }));
                setCheckoutDirty(true);
              }}
            />
            <ToggleRow
              id="chk-card-to-card"
              label={t('merchant.checkoutSettings.enableCardToCardLabel')}
              checked={checkout.enableCardToCard}
              disabled={ownerLocked}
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
                      maxLength={19}
                      value={formatCardNumber(checkout.cardNumber)}
                      autoComplete="cc-number"
                      disabled={ownerLocked}
                      aria-invalid={checkoutMsg ? !checkoutMsg.ok : undefined}
                      aria-describedby={checkoutMsg && !checkoutMsg.ok ? 'chk-card-number-error' : undefined}
                      onChange={(event) => {
                        setCheckout((prev) => ({ ...prev, cardNumber: formatCardNumber(event.target.value) }));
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
                      disabled={ownerLocked}
                      onChange={(event) => {
                        setCheckout((prev) => ({ ...prev, cardHolderName: event.target.value }));
                        setCheckoutDirty(true);
                      }}
                    />
                  </Field>
                </div>

                <Field id="chk-bank-name" label={t('merchant.checkoutSettings.bankNameLabel')}>
                  <Input
                    id="chk-bank-name"
                    maxLength={80}
                    value={checkout.bankName}
                    disabled={ownerLocked}
                    onChange={(event) => {
                      setCheckout((prev) => ({ ...prev, bankName: event.target.value }));
                      setCheckoutDirty(true);
                    }}
                  />
                </Field>
              </div>
            ) : null}

            {/* D-W2-1 / R7 — storefront display option that travels in the same
                draft and the same single PATCH as the payment booleans. */}
            <ToggleRow
              id="chk-show-stock-count"
              label={t('merchant.settings.showStockCount')}
              hint={t('merchant.settings.showStockCountHint')}
              checked={checkout.showStockCount}
              disabled={ownerLocked}
              onChange={(next) => {
                setCheckout((prev) => ({ ...prev, showStockCount: next }));
                setCheckoutDirty(true);
              }}
            />

            {/* §4.3 — the storefront badge threshold: 0…999, `0` turns the badge off, and
                it travels in the same draft and the same single PATCH. */}
            <Field
              id="chk-low-stock-threshold"
              label={t('merchant.settings.lowStockThreshold')}
              hint={t('merchant.settings.lowStockThresholdHint')}
              error={
                thresholdInvalid ? t('merchant.settings.lowStockThresholdInvalid') : null
              }
            >
              <Input
                id="chk-low-stock-threshold"
                dir="ltr"
                inputMode="numeric"
                value={checkout.lowStockThreshold}
                disabled={ownerLocked}
                aria-invalid={thresholdInvalid}
                aria-describedby={
                  thresholdInvalid
                    ? 'chk-low-stock-threshold-error'
                    : 'chk-low-stock-threshold-hint'
                }
                onChange={(event) => {
                  setCheckout((prev) => ({
                    ...prev,
                    lowStockThreshold: event.target.value,
                  }));
                  setCheckoutDirty(true);
                }}
              />
            </Field>

            {checkoutMsg?.ok ? <Feedback msg={checkoutMsg} /> : null}

            <FormActions
              dirty={checkoutDirty}
              busy={shopMutation.isPending}
              disabled={ownerLocked}
              saveLabel={t('merchant.checkoutSettings.saveCheckoutSettings')}
              onDiscard={() => {
                if (shopProfile) {
                  applyShopDraft(shopProfile);
                }
              }}
            />
          </form>
        )}
      </SettingsSection>

      {/* 6 — Shipping methods */}
      <SettingsSection
        id="shipping"
        icon={Truck}
        title={t('merchant.shipping.sectionTitle')}
        summary={t('merchant.settings.shippingSummary', {
          active: formatNumber(activeShippingCount, lang),
          backup: formatNumber(Math.max(0, shippingMethods.length - activeShippingCount), lang),
        })}
        register={registerSection}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <p className="text-caption text-muted-foreground">{t('merchant.shipping.sectionDesc')}</p>
          {/* Exactly ONE «افزودن روش ارسال» control for this section. */}
          <Button
            type="button"
            size="sm"
            className="min-h-11 shrink-0"
            disabled={!canWriteSettings}
            onClick={() => setShippingModal({ open: true, editing: null })}
          >
            <Plus className="size-4 shrink-0" aria-hidden="true" />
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
          <ul className="space-y-2">
            {shippingMethods.map((method) => {
              const priceVal = toNumber(method.price);
              const freeAboveVal =
                method.freeAboveAmount === null || method.freeAboveAmount === undefined
                  ? null
                  : toNumber(method.freeAboveAmount);
              const activeLabel = t('merchant.shipping.activeLabel');

              return (
                <li
                  key={method.id}
                  className="space-y-2.5 rounded-control border border-border bg-background p-3.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="text-card-title text-foreground">{method.name}</p>
                        {method.requiresAddress === false ? (
                          <Badge variant="secondary">{t('merchant.shipping.instantBadge')}</Badge>
                        ) : null}
                      </div>
                      {/* Delivery-time subtitle: the promise the buyer sees. */}
                      {method.estimatedDaysText ? (
                        <p className="text-caption text-muted-foreground">
                          {method.estimatedDaysText}
                        </p>
                      ) : null}
                    </div>

                    <span className="flex shrink-0 items-center gap-1.5">
                      <span className="text-caption tabular-nums text-muted-foreground">
                        {method.isActive ? t('common.active') : t('common.inactive')}
                      </span>
                      <Switch
                        id={`shipping-active-${method.id}`}
                        checked={method.isActive}
                        ariaLabel={`${activeLabel} — ${method.name}`}
                        disabled={toggleShippingActiveMutation.isPending || !canWriteSettings}
                        onCheckedChange={(next) =>
                          toggleShippingActiveMutation.mutate({ id: method.id, isActive: next })
                        }
                      />
                    </span>
                  </div>

                  {/* Clean cost line: the one money run on the card, tabular + isolated. */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <bdi className="tabular-nums text-sm font-bold text-foreground">
                        {method.isPayAtDestination
                          ? t('orders.payAtDestination')
                          : priceVal === 0
                            ? t('orders.shippingFree')
                            : formatMoney(priceVal, shopCurrency, lang)}
                      </bdi>
                      {!method.isPayAtDestination && freeAboveVal !== null ? (
                        <p className="text-caption tabular-nums text-muted-foreground">
                          {t('orders.shippingFree')}: ≥{' '}
                          <bdi className="tabular-nums">
                            {formatMoney(freeAboveVal, shopCurrency, lang)}
                          </bdi>
                        </p>
                      ) : null}
                      {method.description ? (
                        <p className="text-caption text-muted-foreground">{method.description}</p>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="min-h-11"
                        disabled={!canWriteSettings}
                        onClick={() => setShippingModal({ open: true, editing: method })}
                      >
                        {t('common.edit')}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={t('common.delete')}
                        disabled={!canWriteSettings}
                        onClick={() => setDeletingShipping(method)}
                        className="min-h-11 shrink-0 text-destructive-soft-foreground"
                      >
                        <Trash2 className="size-4" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </SettingsSection>

      {/* 7 — Shop info: friendly fields + the custom key/value rows */}
      <SettingsSection
        id="details"
        icon={MessageCircle}
        title={t('merchant.settings.shopInfoTitle')}
        description={t('merchant.settings.shopInfoDesc')}
        dirty={detailsDirty}
        register={registerSection}
        flushFooter
      >
        {settingsQuery.isLoading ? (
          <LoadingState rows={2} />
        ) : settingsQuery.isError ? (
          <ErrorState onRetry={() => void settingsQuery.refetch()} />
        ) : (
          <form onSubmit={handleDetailsSubmit} noValidate className="space-y-4">
            {/* v0.8.0 PR-2 — shop info is visible to every member; the settings
                document is written through `PUT /settings/`, which is owner-only
                (§2.3 row 3), so every field is inert and this one hint says why. */}
            {ownerLocked ? (
              <p className="text-caption text-muted-foreground">{ownerOnlyHint}</p>
            ) : null}
            {/* W6-8 — up to 5 support accounts; account 1 also mirrors to the legacy
                `support_telegram` key on save so older clients keep working. */}
            <RepeatableRows
              groupId="settings-support-accounts"
              disabled={ownerLocked}
              title={t('merchant.settings.supportAccountsTitle')}
              description={t('merchant.settings.supportAccountsDesc')}
              rows={supportAccounts}
              max={SUPPORT_ACCOUNT_LIMIT}
              maxHint={t('merchant.settings.supportAccountsMax')}
              addLabel={t('merchant.settings.addSupportAccount')}
              onAdd={() => {
                setSupportAccounts((prev) =>
                  prev.length >= SUPPORT_ACCOUNT_LIMIT ? prev : [...prev, createSupportAccountRow()],
                );
                setDetailsDirty(true);
              }}
              onRemove={(row) => {
                setSupportAccounts((prev) => prev.filter((item) => item.id !== row.id));
                setDetailsDirty(true);
              }}
              removeAriaLabel={(_row, index) => `${t('merchant.settings.removeSupportAccount')} ${index + 1}`}
              fieldsForRow={(row) => {
                const handleError = detailsChecked && !isSupportHandleValid(row);
                return [
                  {
                    id: `acct-${row.id}-label`,
                    key: 'label',
                    label: t('merchant.settings.supportAccountLabel'),
                    value: row.label,
                    maxLength: SUPPORT_ACCOUNT_LABEL_MAX,
                    placeholder: t('merchant.settings.supportAccountLabelPlaceholder'),
                    onChange: (next) => patchRow(setSupportAccounts, row.id, { label: next }),
                  },
                  {
                    id: `acct-${row.id}-username`,
                    key: 'username',
                    label: t('merchant.settings.supportAccountUsername'),
                    value: row.username,
                    maxLength: SUPPORT_HANDLE_MAX,
                    placeholder: t('merchant.settings.supportAccountUsernamePlaceholder'),
                    ltr: true,
                    error: handleError ? t('merchant.settings.validationSupportUsername') : null,
                    onChange: (next) => patchRow(setSupportAccounts, row.id, { username: next }),
                  },
                ];
              }}
            />

            {/* W7-1 — the five multi-value contact channels, all from CONTACT_FIELDS. */}
            {CONTACT_FIELDS.map((channel) => {
              const label = t(`merchant.settings.${channel.name}Label`);
              return (
                <RepeatableRows
                  key={channel.field}
                  groupId={channel.id}
                  disabled={ownerLocked}
                  rows={contact[channel.field].map((_value, index) => ({ id: `${channel.field}-${index}` }))}
                  max={CONTACT_VALUE_LIMIT}
                  maxHint={t('merchant.settings.contactValuesMax')}
                  addLabel={t('merchant.settings.addValueNamed', { field: label })}
                  onAdd={() => addContactValue(channel.field)}
                  canRemove={(_row, index) => index > 0}
                  onRemove={(_row, index) => removeContactValue(channel.field, index)}
                  removeAriaLabel={(_row, index) => `${t('common.delete')} ${index + 1}`}
                  fieldsForRow={(_row, index) => {
                    const value = contact[channel.field][index] ?? '';
                    const error =
                      detailsChecked && channel.errorKey && !(channel.valid?.(value) ?? true)
                        ? t(channel.errorKey)
                        : null;
                    return [
                      {
                        key: 'value',
                        label: index === 0 ? label : `${label} ${index + 1}`,
                        value,
                        placeholder: t(`merchant.settings.${channel.name}Placeholder`),
                        maxLength: channel.maxLength,
                        ltr: true,
                        type: channel.type,
                        error,
                        onChange: (next) => setContactValue(channel.field, index, next),
                      },
                    ];
                  }}
                />
              );
            })}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field id="setting-working-hours" label={t('merchant.settings.workingHoursLabel')}>
                <Input
                  id="setting-working-hours"
                  maxLength={SUPPORT_HOURS_MAX}
                  value={contact.hours}
                  placeholder={t('merchant.settings.workingHoursPlaceholder')}
                  disabled={ownerLocked}
                  onChange={(event) => {
                    setContact((prev) => ({ ...prev, hours: event.target.value }));
                    setDetailsDirty(true);
                  }}
                />
              </Field>

              {/* W7-3 — the shop address is multi-line copy, so it is a 3-row textarea. */}
              <Field id="setting-shop-address" label={t('merchant.settings.shopAddressLabel')}>
                <Textarea
                  id="setting-shop-address"
                  rows={3}
                  maxLength={SUPPORT_ADDRESS_MAX}
                  value={contact.address}
                  placeholder={t('merchant.settings.shopAddressPlaceholder')}
                  disabled={ownerLocked}
                  onChange={(event) => {
                    setContact((prev) => ({ ...prev, address: event.target.value }));
                    setDetailsDirty(true);
                  }}
                />
              </Field>
            </div>

            <Field id="setting-store-bio" label={t('merchant.settings.storeBioLabel')}>
              <Textarea
                id="setting-store-bio"
                value={storeBio}
                disabled={ownerLocked}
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
                disabled={ownerLocked}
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
                  <p className="text-caption text-muted-foreground">
                    {t('merchant.settings.advancedDesc')}
                  </p>

                  {customRows.length === 0 ? (
                    <p className="text-caption text-muted-foreground">{t('merchant.settings.empty')}</p>
                  ) : null}

                  <RepeatableRows
                    groupId="settings-custom-rows"
                    rows={customRows}
                    disabled={ownerLocked}
                    addLabel={t('merchant.settings.addRow')}
                    onAdd={() => {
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
                    onRemove={(row) => {
                      setCustomRows((prev) => prev.filter((item) => item.id !== row.id));
                      setDetailsDirty(true);
                    }}
                    removeAriaLabel={(row, index) =>
                      `${t('common.delete')} ${row.key.trim() || `#${index + 1}`}`
                    }
                    fieldsForRow={(row) => [
                      {
                        id: `ckey-${row.id}`,
                        key: 'key',
                        label: t('merchant.settings.keyLabel'),
                        value: row.key,
                        // W8-7 — no forced LTR: the name may be Persian, so the field follows
                        // the page direction instead of pinning a Latin run.
                        onChange: (next) => patchRow(setCustomRows, row.id, { key: next }),
                      },
                      {
                        id: `cval-${row.id}`,
                        key: 'value',
                        label: t('merchant.settings.valueLabel'),
                        value: row.value,
                        onChange: (next) => patchRow(setCustomRows, row.id, { value: next }),
                      },
                    ]}
                  />
                </div>
              ) : null}
            </div>

            {detailsMsg ? <Feedback msg={detailsMsg} /> : null}

            <FormActions
              dirty={detailsDirty}
              busy={saveSettingsMutation.isPending}
              disabled={ownerLocked}
              saveLabel={t('common.save')}
              onDiscard={() => {
                if (settingsQuery.data) {
                  applySettingsDraft(settingsQuery.data);
                }
              }}
            />
          </form>
        )}
      </SettingsSection>

      {/* 8 — Session & account. v0.8.0 PR-2 — signing out / switching shop is the
          owner's; a member never sees the section. */}
      {isOwner ? (
      <SettingsSection
        id="session"
        icon={LogIn}
        title={t('merchant.settings.sessionSectionTitle')}
        register={registerSection}
        className={telegram.inTelegram ? 'lg:hidden' : undefined}
      >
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
      </SettingsSection>
      ) : null}

      {/* 9 — v0.8.0 PR-2: staff & access (owner only; body mounts on expand) */}
      {staffVisible ? (
        <SettingsSection
          id="staff"
          icon={Users}
          title={t('merchant.settings.staff.title')}
          description={t('merchant.settings.staff.description')}
          summary={t('merchant.settings.staff.summary')}
          register={registerSection}
          onOpen={() => setStaffOpen(true)}
        >
          {staffOpen ? (
            <Suspense fallback={<LoadingState rows={3} />}>
              <StaffSectionBody />
            </Suspense>
          ) : null}
        </SettingsSection>
      ) : null}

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
