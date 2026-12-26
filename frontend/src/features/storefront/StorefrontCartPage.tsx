import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  Minus,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Star,
  Trash2,
  Truck,
  Upload,
} from '@/shared/ui/icons';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router';
import { useAuth } from '@/features/auth/auth-context';
import { apiClient, extractProblemCode, problemMessage } from '@/shared/api/client';
import { uploadOrderReceipt } from '@/shared/api/uploads';
import { isSupportedImageFile } from '@/shared/lib/image-file';
import { cn } from '@/shared/lib/cn';
import {
  computeEffectiveShippingCost,
  formatCardNumberDisplay,
  formatMoney,
  formatNumber,
  isValidIranianMobile,
  normalizePhoneToE164,
  toNumber,
} from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
// v0.5.0 — the mandatory-phone copy (`storefront.checkout.phoneRequired` / `phoneInvalid`)
// rides the lazy `i18n-v030c` bundle so the entry chunk does not grow; this page is a lazy
// route and already pulls that bundle through `CartCouponBox`.
import '@/shared/lib/i18n-v030c';
import '@/shared/lib/i18n-v070-storefront';
// v0.7.0 §2.7 — variant line copy (`variantLinePrefix`, `cartVariantRequired`).
import '@/shared/lib/i18n-v070-variants';
import {
  canRequestContact,
  copyTextToClipboard,
  requestContact,
  triggerHaptic,
} from '@/shared/lib/telegram';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { Card } from '@/shared/ui/card';
import { ConfirmDialog } from '@/shared/ui/confirm-dialog';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { useOverlayCount } from '@/shared/ui/overlay-behaviour';
import { EmptyState } from '@/shared/ui/state-views';
import { StickyActionBar } from '@/shared/ui/sticky-action-bar';
import { Textarea } from '@/shared/ui/textarea';
import type { components } from '@/types/api';
import { useStorefrontCart } from './cart-context';
// v0.7.0 §2.7 — one line per (product, option) pair; the key is shared with the store.
import { cartLineKey, generateIdempotencyKey } from './cart-store';
import { useCartCoupon } from './cart-coupon';
import { CartCouponBox } from './CartCouponBox';
import { CustomerAddressModal } from './CustomerAddressModal';

type StorefrontShop = components['schemas']['StorefrontShopDto'];
type CustomerAddressDto = components['schemas']['CustomerAddressDto'];

/** W4-2 — the receipt picker validates locally, before the order is even sent. */
const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;
const RECEIPT_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif';

/**
 * W5-5 — the order of the *rendered* checkout steps. The address step disappears for an
 * instant method (`requiresAddress === false`), and the remaining steps are renumbered
 * 1…N so the sequence always starts at ۱.
 */
type CheckoutStepKey = 'address' | 'contact' | 'shipping' | 'payment';

/**
 * One step of the staged checkout (ADR §3.1). An `<li>` so the sequence is announced
 * as an ordered list; `data-step` is the rendered ordinal (1…N, the audit selector) and
 * `data-step-state` is the only state carrier for tests. Exactly one `sr-only`
 * sentence, and only on the `done` state — `aria-current="step"` already covers
 * `current`, and `upcoming` needs no announcement at all.
 */
function CheckoutStep({
  ordinal,
  title,
  description,
  done,
  current,
  children,
}: {
  ordinal: number;
  title: string;
  description?: string;
  done: boolean;
  current: boolean;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const titleId = useId();
  const number = formatNumber(ordinal, normalizeLanguage(i18n.language));

  return (
    <li
      aria-current={current ? 'step' : undefined}
      data-step={ordinal}
      data-step-state={done ? 'done' : current ? 'current' : 'upcoming'}
    >
      <section
        aria-labelledby={titleId}
        className={cn(
          'space-y-3 rounded-control border bg-card p-4',
          current ? 'border-primary/60' : 'border-border',
        )}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <h2 id={titleId} className="text-section-title text-start text-foreground">
              {title}
            </h2>
            {description ? (
              <p className="text-caption text-start text-muted-foreground">{description}</p>
            ) : null}
          </div>

          <span
            aria-hidden="true"
            className={cn(
              'tabular-nums flex size-8 shrink-0 items-center justify-center rounded-full text-caption font-bold',
              done
                ? 'bg-success-soft text-success-foreground'
                : current
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-muted-foreground',
            )}
          >
            {done ? <Check className="size-4" aria-hidden="true" /> : number}
          </span>

          {done ? (
            <span className="sr-only">
              {`${t('storefront.checkout.stepsLabel')} ${number} — ${t('storefront.checkout.stepDone')}`}
            </span>
          ) : null}
        </div>

        {children}
      </section>
    </li>
  );
}

/** Selectable row with a leading radio dot and an optional trailing action slot. */
function OptionRow({
  selected,
  onSelect,
  actions,
  children,
}: {
  selected: boolean;
  onSelect: () => void;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'flex items-start justify-between gap-2 rounded-control border p-3',
        selected ? 'border-primary bg-primary/5' : 'border-border',
      )}
    >
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-start"
      >
        <span
          aria-hidden="true"
          className={cn(
            'mt-1 flex size-4 shrink-0 items-center justify-center rounded-full border-2',
            selected ? 'border-primary' : 'border-muted-foreground/50',
          )}
        >
          {selected ? <span className="size-2 rounded-full bg-primary" /> : null}
        </span>
        <span className="block min-w-0 space-y-0.5">{children}</span>
      </button>

      {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
    </div>
  );
}

/** Whole-row selectable option with an optional end-aligned trailing value. */
function ChoiceRow({
  selected,
  onSelect,
  trailing,
  children,
}: {
  selected: boolean;
  onSelect: () => void;
  trailing?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        'flex w-full cursor-pointer items-start justify-between gap-3 rounded-control border p-3 text-start transition-colors',
        selected ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted',
      )}
    >
      <span className="flex min-w-0 items-start gap-2.5">
        <span
          aria-hidden="true"
          className={cn(
            'mt-1 flex size-4 shrink-0 items-center justify-center rounded-full border-2',
            selected ? 'border-primary' : 'border-muted-foreground/50',
          )}
        >
          {selected ? <span className="size-2 rounded-full bg-primary" /> : null}
        </span>
        <span className="block min-w-0 space-y-0.5">{children}</span>
      </span>

      {trailing ? (
        <span className="tabular-nums shrink-0 text-caption font-bold text-primary-text">
          {trailing}
        </span>
      ) : null}
    </button>
  );
}

/**
 * TASKS v0.2.5 row 2.4 — staged checkout inside the cart page.
 *
 * Presentation refactor only: every request body, the `Idempotency-Key` header, the
 * auto-select effects, the server-side cart validation and the `sessionStorage`-only
 * cart persistence are the v0.2.1 ones. The four steps are address → contact →
 * shipping → payment, the note stays collapsed in «تنظیمات پیشرفته», and the
 * `StickyActionBar` carries the single submit action (hidden while a sheet is open).
 *
 * v0.3.0-b4 W3 — the coupon box sits above the totals card (authenticated buyers
 * only, because validation is customer-scoped): applying a code re-prices every
 * total from `POST …/coupons/validate` and the code travels on the order as
 * `PlaceOrderRequest.couponCode`.
 */
export function StorefrontCartPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { shopSlug = '' } = useParams();
  const shop = useOutletContext<StorefrontShop>();
  const { status: authStatus } = useAuth();
  const { items, subtotal, idempotencyKey, setQuantity, removeItem, clearCart, removeSubmittedItems } =
    useStorefrontCart();
  const overlayCount = useOverlayCount();

  const formId = useId();
  const noteToggleId = useId();
  const noteRegionId = useId();
  const receiptFieldId = useId();

  const [phone, setPhone] = useState('');
  // v0.5.0 — the inline sentence only appears once the buyer has left the field or tried to
  // submit, so a first render (and every keystroke while typing) stays quiet.
  const [phoneTouched, setPhoneTouched] = useState(false);
  const phoneInputRef = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null);
  const [selectedShippingId, setSelectedShippingId] = useState<string | null>(null);
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<
    'CardToCard' | 'PayOnDelivery' | null
  >(() => {
    if (shop.enableCardToCard) {
      return 'CardToCard';
    }
    if (shop.enablePayOnDelivery) {
      return 'PayOnDelivery';
    }
    return null;
  });

  const [addressModal, setAddressModal] = useState<{
    open: boolean;
    editing: CustomerAddressDto | null;
  }>({ open: false, editing: null });
  const [deletingAddress, setDeletingAddress] = useState<CustomerAddressDto | null>(null);
  /** 3.1 — «خالی کردن سبد» is destructive and irreversible, so it asks first. */
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [contactHint, setContactHint] = useState<string | null>(null);
  const [cardCopied, setCardCopied] = useState(false);
  const [amountCopied, setAmountCopied] = useState(false);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [receiptPreviewUrl, setReceiptPreviewUrl] = useState<string | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  // Object URLs must be revoked exactly once; the ref is the single owner so a
  // re-pick, a rejection and unmount can never leak one.
  const receiptPreviewRef = useRef<string | null>(null);
  const attemptedRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const previousShopRef = useRef(shopSlug);

  useEffect(() => {
    if (previousShopRef.current === shopSlug) return;
    previousShopRef.current = shopSlug;
    attemptedRef.current = null;
    setPhone(''); setPhoneTouched(false); setNote(''); setNoteOpen(false);
    setSelectedAddressId(null); setSelectedShippingId(null);
    setSelectedPaymentMethod(shop.enableCardToCard ? 'CardToCard' : shop.enablePayOnDelivery ? 'PayOnDelivery' : null);
    setAddressModal({ open: false, editing: null }); setDeletingAddress(null);
    setConfirmingClear(false); setFormError(null); setContactHint(null);
    setCardCopied(false); setAmountCopied(false); setReceiptFile(null); setReceiptError(null);
    if (receiptPreviewRef.current && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(receiptPreviewRef.current);
    receiptPreviewRef.current = null; setReceiptPreviewUrl(null);
  }, [shopSlug, shop.enableCardToCard, shop.enablePayOnDelivery]);

  const lang = normalizeLanguage(i18n.language);
  const isAuthenticated = authStatus === 'authenticated';
  const cartSignature = items.map((i) => `${cartLineKey(i)}:${i.quantity}`).join('|');

  const shippingQuery = useQuery({
    queryKey: ['storefront-shipping-methods', shopSlug],
    staleTime: 0,
    refetchOnWindowFocus: true,
    enabled: Boolean(shopSlug),
    queryFn: async () => {
      const { data, error } = await apiClient.GET(
        '/api/v1/storefront/{shopSlug}/shipping-methods',
        { params: { path: { shopSlug } } },
      );
      if (error || !data) {
        throw new Error('Failed to load shipping methods');
      }
      return data;
    },
  });

  const addressesQuery = useQuery({
    queryKey: ['storefront-addresses', shopSlug],
    staleTime: 0,
    refetchOnWindowFocus: true,
    enabled: isAuthenticated && Boolean(shopSlug),
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/storefront/{shopSlug}/addresses', {
        params: { path: { shopSlug } },
      });
      if (error || !data) {
        throw new Error('Failed to load addresses');
      }
      return data;
    },
  });

  // Stable references: a fresh `[]` on every render would make the auto-select effects
  // re-run on each paint.
  const shippingMethods = useMemo(() => shippingQuery.data ?? [], [shippingQuery.data]);
  const addresses = useMemo(() => addressesQuery.data ?? [], [addressesQuery.data]);

  // Auto-select default address when loaded.
  useEffect(() => {
    if (addresses.length === 0) {
      setSelectedAddressId(null);
      return;
    }
    if (selectedAddressId && addresses.some((a) => a.id === selectedAddressId)) {
      return;
    }
    const def = addresses.find((a) => a.isDefault) ?? addresses[0];
    if (def) {
      setSelectedAddressId(def.id);
    }
  }, [addresses, selectedAddressId]);

  // Auto-select first shipping method when shop defines shipping options.
  useEffect(() => {
    if (shippingMethods.length === 0) {
      setSelectedShippingId(null);
      return;
    }
    if (selectedShippingId && shippingMethods.some((m) => m.id === selectedShippingId)) {
      return;
    }
    const first = shippingMethods[0];
    if (first) {
      setSelectedShippingId(first.id);
    }
  }, [shippingMethods, selectedShippingId]);

  // Keep payment method valid if shop config updates.
  useEffect(() => {
    if (selectedPaymentMethod === 'CardToCard' && !shop.enableCardToCard) {
      setSelectedPaymentMethod(shop.enablePayOnDelivery ? 'PayOnDelivery' : null);
    } else if (selectedPaymentMethod === 'PayOnDelivery' && !shop.enablePayOnDelivery) {
      setSelectedPaymentMethod(shop.enableCardToCard ? 'CardToCard' : null);
    } else if (!selectedPaymentMethod) {
      if (shop.enableCardToCard) {
        setSelectedPaymentMethod('CardToCard');
      } else if (shop.enablePayOnDelivery) {
        setSelectedPaymentMethod('PayOnDelivery');
      }
    }
  }, [selectedPaymentMethod, shop.enableCardToCard, shop.enablePayOnDelivery]);

  const validateQuery = useQuery({
    queryKey: [
      'storefront-cart-validate',
      shopSlug,
      cartSignature,
      selectedShippingId ?? 'none',
    ],
    enabled: isAuthenticated && items.length > 0 && Boolean(shopSlug),
    staleTime: 0,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const { data, error } = await apiClient.POST('/api/v1/storefront/{shopSlug}/cart/validate', {
        params: { path: { shopSlug } },
        body: {
          items: items.map((item) => ({
            productId: item.productId,
            quantity: item.quantity,
            // §2.7 — a variant line must name its option, or the server answers
            // `variant_required` for that line.
            ...(item.variantId ? { variantId: item.variantId } : {}),
          })),
          shippingMethodId: selectedShippingId,
        },
      });
      if (error || !data) {
        throw error ?? new Error('Cart validation failed');
      }
      return data;
    },
  });

  const setDefaultAddressMutation = useMutation({
    mutationFn: async (addressId: string) => {
      const { error } = await apiClient.POST(
        '/api/v1/storefront/{shopSlug}/addresses/{id}/default',
        { params: { path: { shopSlug, id: addressId } } },
      );
      if (error) {
        throw error;
      }
    },
    onSuccess: () => {
      triggerHaptic('selection');
      void queryClient.invalidateQueries({ queryKey: ['storefront-addresses', shopSlug] });
    },
  });

  const deleteAddressMutation = useMutation({
    mutationFn: async (addressId: string) => {
      const { error } = await apiClient.DELETE('/api/v1/storefront/{shopSlug}/addresses/{id}', {
        params: { path: { shopSlug, id: addressId } },
      });
      if (error) {
        throw error;
      }
    },
    onSuccess: () => {
      triggerHaptic('success');
      setDeletingAddress(null);
      void queryClient.invalidateQueries({ queryKey: ['storefront-addresses', shopSlug] });
    },
  });

  const validation = validateQuery.data ?? null;

  // W4-2 — a digital/instant method (`requiresAddress === false`) hides the address
  // step entirely; a method we have not resolved yet is treated as physical, so the
  // hard gate stays the backend's `400 delivery_address_required`.
  const selectedShipping = shippingMethods.find((m) => m.id === selectedShippingId) ?? null;
  const requiresAddress = selectedShipping?.requiresAddress !== false;
  const isCardToCard = selectedPaymentMethod === 'CardToCard';

  /**
   * v0.5.0 — the buyer phone is mandatory on **every** payment method (post, pay at
   * destination, card-to-card): a blank field is `phoneRequired`, a malformed one
   * `phoneInvalid`, and either way the CTA stays disabled. The canonical
   * `+989xxxxxxxxx` value is what travels to the API.
   */
  const phoneCanonical = normalizePhoneToE164(phone);
  const phoneValid = isValidIranianMobile(phone);
  const phoneError = phoneValid
    ? null
    : phoneTouched
      ? phone.trim()
        ? t('storefront.checkout.phoneInvalid')
        : t('storefront.checkout.phoneRequired')
      : null;

  // v0.3.0-b4 W3 — the coupon lifecycle (apply / re-price / clear) lives in one hook.
  const coupon = useCartCoupon({ shopSlug, items, shippingMethodId: selectedShippingId });

  /**
   * W4-2 — the order and its card-to-card receipt are one submit: `POST /orders`
   * then `POST /orders/{id}/receipt`. The order exists once the first call answers,
   * so a failed upload still navigates (the order page is the recovery path).
   */
  const checkoutReady =
    shippingQuery.isSuccess && !shippingQuery.isFetching &&
    (!requiresAddress || (addressesQuery.isSuccess && !addressesQuery.isFetching)) &&
    validateQuery.isSuccess && !validateQuery.isFetching && validation?.isValid === true &&
    !coupon.isApplying && !coupon.isRefreshing && !(coupon.couponCode && !coupon.preview);
  const checkoutLoading =
    shippingQuery.isFetching || validateQuery.isFetching ||
    (requiresAddress && addressesQuery.isFetching);
  const checkoutError =
    shippingQuery.isError || validateQuery.isError ||
    (requiresAddress && addressesQuery.isError);

  const placeOrderMutation = useMutation({
    mutationFn: async (attempt: {
      key: string;
      shopSlug: string;
      submittedItems: typeof items;
      receiptFile: File | null;
      cardToCard: boolean;
      body: {
        items: { productId: string; quantity: number; variantId?: string }[];
        note: string | null;
        phone: string | null;
        addressId: string | null;
        shippingMethodId: string | null;
        paymentMethod: 'CardToCard' | 'PayOnDelivery' | null;
        couponCode: string | null;
      };
    }) => {
      const { data, error } = await apiClient.POST('/api/v1/storefront/{shopSlug}/orders', {
        params: { path: { shopSlug: attempt.shopSlug }, header: { 'Idempotency-Key': attempt.key } },
        body: attempt.body,
      });
      if (error || !data) throw error ?? new Error('Order placement failed');
      let receiptUploadFailed = false;
      if (attempt.cardToCard && attempt.receiptFile) {
        try {
          const upload = await uploadOrderReceipt(attempt.shopSlug, data.id, attempt.receiptFile);
          receiptUploadFailed = Boolean(upload.error) || !upload.data;
        } catch {
          receiptUploadFailed = true;
        }
      }
      return { order: data, receiptUploadFailed };
    },
    onSuccess: ({ order, receiptUploadFailed }, attempt) => {
      triggerHaptic('success');
      removeSubmittedItems(attempt.submittedItems);
      void queryClient.invalidateQueries({ queryKey: ['storefront-orders', attempt.shopSlug] });
      void queryClient.invalidateQueries({ queryKey: ['storefront-products', attempt.shopSlug] });
      void queryClient.invalidateQueries({ queryKey: ['storefront-order-detail', attempt.shopSlug, order.id] });
      void navigate(`/s/${attempt.shopSlug}/orders/${order.id}?placed=1`, {
        replace: true,
        state: receiptUploadFailed ? { receiptUploadFailed: true } : null,
      });
    },
    onError: (err, attempt) => {
      triggerHaptic('error');
      const code = extractProblemCode(err);
      if (attempt.shopSlug === shopSlug && (code === 'insufficient_stock' || code === 'product_not_available' || code === 'product_not_found')) {
        void validateQuery.refetch();
      }
      setFormError(problemMessage(err, t));
    },
  });
  const canSubmit = checkoutReady && !placeOrderMutation.isPending;

  /**
   * The dropzone's preview. `URL.createObjectURL` is guarded because a WebView
   * that predates Blob URLs (and jsdom) simply has no preview — the file name and
   * the picker stay the source of truth. The ref keeps exactly one live URL.
   */
  const applyReceiptPreview = (file: File | null) => {
    if (receiptPreviewRef.current && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(receiptPreviewRef.current);
    }
    receiptPreviewRef.current =
      file && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null;
    setReceiptPreviewUrl(receiptPreviewRef.current);
  };

  useEffect(
    () => () => {
      if (receiptPreviewRef.current && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(receiptPreviewRef.current);
      }
      receiptPreviewRef.current = null;
    },
    [],
  );

  const handleReceiptFileChange = (file: File | null) => {
    setFormError(null);
    if (!file) {
      setReceiptFile(null);
      setReceiptError(null);
      applyReceiptPreview(null);
      return;
    }
    if (!isSupportedImageFile(file)) {
      triggerHaptic('error');
      setReceiptFile(null);
      setReceiptError(t('merchant.catalog.invalidFileType'));
      applyReceiptPreview(null);
      return;
    }
    if (file.size > MAX_RECEIPT_BYTES) {
      triggerHaptic('error');
      setReceiptFile(null);
      setReceiptError(t('errors.payload_too_large'));
      applyReceiptPreview(null);
      return;
    }
    setReceiptFile(file);
    setReceiptError(null);
    applyReceiptPreview(file);
  };

  const handleCheckout = (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setFormError(null);
    if (!phoneValid) {
      triggerHaptic('error');
      setPhoneTouched(true);
      phoneInputRef.current?.focus();
      return;
    }
    if (requiresAddress && !selectedAddressId) {
      triggerHaptic('error');
      return;
    }
    if (isCardToCard && !receiptFile) {
      triggerHaptic('error');
      setReceiptError(t('storefront.checkout.receiptRequired'));
      return;
    }
    const body = {
      items: items.map((item) => ({
        productId: item.productId,
        quantity: item.quantity,
        ...(item.variantId ? { variantId: item.variantId } : {}),
      })),
      note: note.trim() || null,
      phone: phoneCanonical || null,
      addressId: requiresAddress ? selectedAddressId : null,
      shippingMethodId: selectedShippingId,
      paymentMethod: selectedPaymentMethod,
      couponCode: coupon.couponCode ?? null,
    };
    const fingerprint = JSON.stringify(body);
    const key = attemptedRef.current
      ? attemptedRef.current.fingerprint === fingerprint
        ? attemptedRef.current.key
        : generateIdempotencyKey()
      : idempotencyKey;
    attemptedRef.current = { fingerprint, key };
    placeOrderMutation.mutate({
      key,
      shopSlug,
      submittedItems: items,
      receiptFile,
      cardToCard: isCardToCard,
      body,
    });
  };

  const handleSharePhone = async () => {
    setContactHint(null);
    const shared = await requestContact();
    if (!shared) {
      // No silent fallback: tell the shopper the number was not received and leave the
      // manual field as the only (visible) way forward. A denied request never enables
      // submit because the field is still empty.
      setContactHint(t('storefront.checkout.contactNotShared'));
      return;
    }
    // Telegram hands back whatever the account carries: normalise it, then run the same
    // strict Iranian-mobile gate as a hand-typed number so a shared foreign number can
    // never satisfy the CTA.
    const canonical = normalizePhoneToE164(shared);
    setPhone(canonical);
    setPhoneTouched(true);
    setFormError(null);
    if (!isValidIranianMobile(canonical)) {
      triggerHaptic('error');
      return;
    }
    triggerHaptic('success');
  };

  const handleCopyCard = async () => {
    if (!shop.cardNumber) {
      return;
    }
    const digits = shop.cardNumber.replace(/\D/g, '');
    const copied = await copyTextToClipboard(digits || shop.cardNumber);
    if (!copied) {
      return;
    }
    triggerHaptic('success');
    setCardCopied(true);
    window.setTimeout(() => setCardCopied(false), 2000);
  };

  if (items.length === 0) {
    return (
      <EmptyState
        title={t('storefront.cartTitle')}
        description={t('storefront.cartEmpty')}
        action={
          <Button asChild>
            <Link to={`/s/${shopSlug}`}>{t('storefront.continueShopping')}</Link>
          </Button>
        }
      />
    );
  }

  // §2.7 — the server echoes `variantId` per line, so the join key carries it too;
  // keying by product alone would collapse two options of one product into one line.
  const validationByProduct = new Map(
    validation?.items.map((line) => [cartLineKey(line), line]) ?? [],
  );

  // v0.3.0-b4 W3 — a server-validated coupon preview re-prices every total; without
  // one, the validated cart (or the client fallback) is the source of truth.
  const couponPreview = coupon.preview;
  const effectiveSubtotal = couponPreview
    ? toNumber(couponPreview.subtotalAmount)
    : validation
      ? toNumber(validation.subtotalAmount)
      : subtotal;
  const effectiveShipping = couponPreview
    ? toNumber(couponPreview.shippingAmount)
    : validation
      ? toNumber(validation.shippingAmount)
      : selectedShipping
        ? computeEffectiveShippingCost(selectedShipping, effectiveSubtotal)
        : 0;
  const isPayAtDest = validation
    ? validation.isShippingPayAtDestination
    : Boolean(selectedShipping?.isPayAtDestination);
  const effectiveTotal = couponPreview
    ? toNumber(couponPreview.totalAmount)
    : validation
      ? toNumber(validation.totalAmount)
      : effectiveSubtotal + effectiveShipping;

  /** The exact amount to transfer, as digits only, so a banking app can paste it. */
  const handleCopyAmount = async () => {
    const copied = await copyTextToClipboard(String(Math.round(effectiveTotal)));
    if (!copied) {
      return;
    }
    triggerHaptic('success');
    setAmountCopied(true);
    window.setTimeout(() => setAmountCopied(false), 2000);
  };

  const showPaymentSection = shop.enableCardToCard || shop.enablePayOnDelivery;
  // A hidden address step is never "incomplete", and the step maths skip it entirely.
  const addressDone = !requiresAddress || Boolean(selectedAddressId);
  const contactDone = phoneValid;
  const shippingDone = Boolean(selectedShippingId);
  const paymentDone = Boolean(selectedPaymentMethod);

  // The current step is the first incomplete *visible* one; when everything is filled
  // in, the last visible step stays highlighted until the order is placed. Exactly one
  // `aria-current="step"` survives because the list is built from rendered steps only.
  const visibleSteps: Array<{ key: CheckoutStepKey; done: boolean }> = [
    ...(requiresAddress ? [{ key: 'address' as const, done: addressDone }] : []),
    { key: 'contact' as const, done: contactDone },
    { key: 'shipping' as const, done: shippingDone },
    ...(showPaymentSection ? [{ key: 'payment' as const, done: paymentDone }] : []),
  ];
  // W5-5 — the ordinal is the position in the rendered list, and both the badge and
  // `data-step` carry it, so an instant method reads 1,2,3 instead of 2,3,4.
  const stepOrdinal = (key: CheckoutStepKey) =>
    visibleSteps.findIndex((step) => step.key === key) + 1;
  const currentStepKey =
    visibleSteps.find((step) => !step.done)?.key ??
    visibleSteps[visibleSteps.length - 1]?.key ??
    'contact';
  const shippingFallbackId = `${formId}-shipping-fallback`;

  return (
    <div className={cn('space-y-4', isAuthenticated && 'pb-24')}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-page-title text-foreground">{t('storefront.cartTitle')}</h1>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            triggerHaptic('warning');
            setConfirmingClear(true);
          }}
          className="text-destructive hover:bg-destructive/10"
        >
          <Trash2 className="size-4" aria-hidden="true" />
          <span>{t('storefront.clearCart')}</span>
        </Button>
      </header>

      {/* Line list — one surface with hairlines; per-line issue is derived, never an alert. */}
      <Card className="p-0">
        <ul className="divide-y divide-border">
          {items.map((item) => {
            const title = lang === 'en' && item.nameEn ? item.nameEn : item.name;
            const lineId = cartLineKey(item);
            const serverLine = validationByProduct.get(lineId);
            const availableStock = serverLine ? toNumber(serverLine.availableStock) : item.stock;
            const unitPrice = serverLine ? toNumber(serverLine.unitPrice) : item.unitPrice;
            const issue = serverLine && !serverLine.isAvailable ? serverLine.issue : null;
            // §2.7 — the option's own picture wins over the product's.
            const thumbUrl =
              item.variantImageUrl ?? item.imageUrl ?? shop.defaultProductImageUrl ?? null;
            // The snapshot the line carries is what the customer chose; a line restored
            // from an order keeps `variantLabel` and may have no option rows.
            const variantCaption =
              item.variantOptions && item.variantOptions.length > 0
                ? item.variantOptions.map((option) => option.value).join(' / ')
                : (item.variantLabel ?? null);
            const needsVariant = issue === 'variant_required';

            return (
              <li
                key={lineId}
                data-testid="cart-line"
                data-product-id={item.productId}
                data-variant-id={item.variantId ?? undefined}
                data-issue={issue ?? undefined}
                className="space-y-3 p-4"
              >
                <div className="flex items-start gap-3">
                  <Link
                    to={`/s/${shopSlug}/products/${item.productId}`}
                    className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-control bg-muted"
                  >
                    {thumbUrl ? (
                      <img
                        src={thumbUrl}
                        alt={title}
                        loading="lazy"
                        className="size-full object-cover"
                      />
                    ) : (
                      <Package className="size-6 text-muted-foreground" aria-hidden="true" />
                    )}
                  </Link>

                  <div className="min-w-0 flex-1 space-y-1">
                    <Link
                      to={`/s/${shopSlug}/products/${item.productId}`}
                      className="flex min-h-11 items-center text-card-title text-foreground hover:text-primary-text"
                    >
                      <span className="line-clamp-2">{title}</span>
                    </Link>
                    {variantCaption ? (
                      <p className="text-caption text-muted-foreground">
                        {t('storefront.variantLinePrefix', { label: variantCaption })}
                      </p>
                    ) : null}
                    <p className="tabular-nums text-caption text-muted-foreground">
                      {formatMoney(unitPrice, shop.currency, lang)} ×{' '}
                      {formatNumber(item.quantity, lang)}
                    </p>
                    <p className="tabular-nums text-body font-bold text-primary-text">
                      {formatMoney(unitPrice * item.quantity, shop.currency, lang)}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex h-11 flex-row items-center rounded-control border border-border">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="shrink-0"
                      aria-label={t('storefront.increaseQty')}
                      disabled={availableStock > 0 && item.quantity >= availableStock}
                      onClick={() => {
                        triggerHaptic('light');
                        setQuantity(item.productId, item.quantity + 1, item.variantId ?? null);
                      }}
                    >
                      <Plus className="size-4" aria-hidden="true" />
                    </Button>
                    <span className="tabular-nums min-w-8 text-center text-body font-bold text-foreground">
                      {formatNumber(item.quantity, lang)}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className={cn('shrink-0', item.quantity === 1 && 'text-destructive')}
                      aria-label={
                        item.quantity === 1
                          ? t('storefront.removeItem')
                          : t('storefront.decreaseQty')
                      }
                      onClick={() => {
                        triggerHaptic('light');
                        setQuantity(item.productId, item.quantity - 1, item.variantId ?? null);
                      }}
                    >
                      {item.quantity === 1 ? (
                        <Trash2 className="size-4" aria-hidden="true" />
                      ) : (
                        <Minus className="size-4" aria-hidden="true" />
                      )}
                    </Button>
                  </div>

                  {issue ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="flex items-center gap-1 text-caption text-destructive">
                        <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                        <span>
                          {issue === 'insufficient_stock'
                            ? t('storefront.issueOutOfStock', {
                                available: formatNumber(availableStock, lang),
                              })
                            : needsVariant
                              ? t('storefront.cartVariantRequired')
                              : issue === 'variant_unavailable' || issue === 'variant_not_applicable'
                                ? t('storefront.cartVariantUnavailable')
                                : t('errors.product_not_available')}
                        </span>
                      </span>
                      {issue === 'insufficient_stock' && availableStock > 0 ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-testid="cart-line-adjust"
                          onClick={() =>
                            setQuantity(item.productId, availableStock, item.variantId ?? null)
                          }
                        >
                          {t('storefront.adjustToAvailable', {
                            available: formatNumber(availableStock, lang),
                          })}
                        </Button>
                      ) : null}
                      {/* §2.7 — the only fix for `variant_required` is the product page,
                          so the line offers exactly that, plus a way to drop it. */}
                      {needsVariant ? (
                        <>
                          <Button asChild variant="outline" size="sm">
                            <Link to={`/s/${shopSlug}/products/${item.productId}`}>
                              {t('storefront.variantChooseAgain')}
                            </Link>
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            data-testid="cart-line-remove"
                            onClick={() =>
                              removeItem(item.productId, item.variantId ?? null)
                            }
                          >
                            {t('storefront.removeItem')}
                          </Button>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </Card>

      {isAuthenticated ? (
        <form id={formId} onSubmit={handleCheckout} className="space-y-3" noValidate>
          {checkoutError ? (
            <div role="alert" className="flex items-center justify-between gap-3 rounded-control border border-destructive/40 bg-destructive/5 p-3">
              <p className="text-caption text-destructive">{t('app.errorGeneric')}</p>
              <Button type="button" variant="outline" size="sm" onClick={() => { void shippingQuery.refetch(); void addressesQuery.refetch(); void validateQuery.refetch(); }}>
                {t('common.retry')}
              </Button>
            </div>
          ) : checkoutLoading ? (
            <p role="status" className="text-caption text-muted-foreground">{t('app.loading')}</p>
          ) : null}
          <ol aria-label={t('storefront.checkout.stepsLabel')} className="space-y-3">
            {/* 1 — delivery address. Hidden entirely for a digital/instant method (W4-2). */}
            {requiresAddress ? (
              <CheckoutStep
                ordinal={stepOrdinal('address')}
                title={t('storefront.addresses.sectionTitle')}
                done={addressDone}
                current={currentStepKey === 'address'}
              >
                <div className="space-y-2">
                  {!selectedAddressId ? (
                    <p className="text-caption text-destructive-soft-foreground">
                      {t('storefront.checkout.addressRequiredHint')}
                    </p>
                  ) : null}
                {addresses.map((addr) => (
                  <OptionRow
                    key={addr.id}
                    selected={selectedAddressId === addr.id}
                    onSelect={() => {
                      triggerHaptic('selection');
                      setSelectedAddressId(addr.id);
                    }}
                    actions={
                      <>
                        {!addr.isDefault ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={t('storefront.addresses.setDefault')}
                            onClick={() => setDefaultAddressMutation.mutate(addr.id)}
                          >
                            <Star className="size-4 text-muted-foreground" aria-hidden="true" />
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={t('common.edit')}
                          onClick={() => setAddressModal({ open: true, editing: addr })}
                        >
                          <Pencil className="size-4" aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={t('common.delete')}
                          onClick={() => setDeletingAddress(addr)}
                          className="text-destructive hover:bg-destructive/10"
                        >
                          <Trash2 className="size-4" aria-hidden="true" />
                        </Button>
                      </>
                    }
                  >
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="text-body font-semibold text-foreground">{addr.title}</span>
                      {addr.isDefault ? (
                        <Badge variant="success">
                          {t('storefront.addresses.defaultBadge')}
                        </Badge>
                      ) : null}
                    </span>
                    <span className="block text-caption text-foreground">
                      {addr.recipientName}
                      {addr.phone ? (
                        <>
                          {' · '}
                          <span dir="ltr" className="tabular-nums inline-block [unicode-bidi:isolate]">
                            {addr.phone}
                          </span>
                        </>
                      ) : null}
                    </span>
                    <span className="block text-caption text-muted-foreground">
                      {addr.province}، {addr.city}، {addr.addressLine}
                      {addr.plaque
                        ? `، ${t('storefront.addresses.plaqueShort', { value: addr.plaque })}`
                        : ''}
                      {addr.unit
                        ? `، ${t('storefront.addresses.unitShort', { value: addr.unit })}`
                        : ''}
                    </span>
                    {addr.postalCode ? (
                      <span className="tabular-nums block text-caption text-muted-foreground">
                        {t('orders.postalCodeLabel')}:{' '}
                        <span dir="ltr" className="inline-block [unicode-bidi:isolate]">
                          {addr.postalCode}
                        </span>
                      </span>
                    ) : null}
                  </OptionRow>
                ))}

                {addresses.length === 0 ? (
                  <p className="text-caption text-muted-foreground">
                    {t('storefront.addresses.empty')}
                  </p>
                ) : null}

                <Button
                  type="button"
                  variant={addresses.length === 0 ? 'default' : 'outline'}
                  size={addresses.length === 0 ? 'default' : 'sm'}
                  onClick={() => setAddressModal({ open: true, editing: null })}
                  className={addresses.length === 0 ? 'w-full' : undefined}
                >
                  <Plus className="size-4" aria-hidden="true" />
                  <span>{t('storefront.addresses.addNew')}</span>
                </Button>
              </div>
              </CheckoutStep>
            ) : null}

            {/* 2 — contact: requestContact stays the bold primary action. */}
            <CheckoutStep
              ordinal={stepOrdinal('contact')}
              title={t('storefront.checkout.stepContactTitle')}
              description={t('storefront.checkout.contactPrimaryHint')}
              done={contactDone}
              current={currentStepKey === 'contact'}
            >
              <div className="space-y-2">
                {canRequestContact() ? (
                  <Button type="button" onClick={() => void handleSharePhone()} className="w-full">
                    <span>{t('storefront.sharePhoneButton')}</span>
                  </Button>
                ) : null}

                <div className="space-y-1.5">
                  <Label htmlFor="checkout-phone">{t('storefront.checkout.phoneFieldLabel')}</Label>
                  <Input
                    id="checkout-phone"
                    ref={phoneInputRef}
                    dir="ltr"
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    aria-required="true"
                    value={phone}
                    onChange={(e) => {
                      setPhone(e.target.value);
                      setContactHint(null);
                      if (formError) {
                        setFormError(null);
                      }
                    }}
                    onBlur={() => setPhoneTouched(true)}
                    placeholder={t('storefront.phonePlaceholder')}
                    aria-invalid={phoneError !== null}
                    aria-describedby={phoneError ? 'checkout-phone-error' : undefined}
                  />
                  {phoneError ? (
                    <p
                      id="checkout-phone-error"
                      aria-live="polite"
                      className="text-caption text-destructive-soft-foreground"
                    >
                      {phoneError}
                    </p>
                  ) : null}
                </div>

                {contactHint ? (
                  <p role="status" className="text-caption text-muted-foreground">
                    {contactHint}
                  </p>
                ) : null}
              </div>
            </CheckoutStep>

            {/* 3 — shipping */}
            {shippingMethods.length > 0 ? (
              <CheckoutStep
                ordinal={stepOrdinal('shipping')}
                title={t('storefront.checkout.shippingSectionTitle')}
                done={shippingDone}
                current={currentStepKey === 'shipping'}
              >
                <div className="space-y-2">
                  {shippingMethods.map((method) => {
                    const cost = computeEffectiveShippingCost(method, effectiveSubtotal);
                    const unlockedFree =
                      !method.isPayAtDestination &&
                      method.freeAboveAmount != null &&
                      effectiveSubtotal >= toNumber(method.freeAboveAmount);

                    return (
                      <ChoiceRow
                        key={method.id}
                        selected={selectedShippingId === method.id}
                        onSelect={() => {
                          triggerHaptic('selection');
                          setSelectedShippingId(method.id);
                        }}
                        trailing={
                          method.isPayAtDestination
                            ? t('orders.payAtDestination')
                            : cost === 0
                              ? t('orders.shippingFree')
                              : formatMoney(cost, shop.currency, lang)
                        }
                      >
                        <span className="text-body font-semibold text-foreground">
                          {method.name}
                        </span>
                        {method.estimatedDaysText ? (
                          <span className="block text-caption text-muted-foreground">
                            {method.estimatedDaysText}
                          </span>
                        ) : null}
                        {method.description ? (
                          <span className="block text-caption text-muted-foreground">
                            {method.description}
                          </span>
                        ) : null}
                        {unlockedFree ? (
                          <span className="block text-caption font-medium text-success-foreground">
                            {t('storefront.checkout.freeUnlocked')}
                          </span>
                        ) : !method.isPayAtDestination && method.freeAboveAmount ? (
                          <span className="block text-caption text-muted-foreground">
                            {t('storefront.checkout.freeAboveHint', {
                              amount: formatMoney(method.freeAboveAmount, shop.currency, lang),
                            })}
                          </span>
                        ) : null}
                      </ChoiceRow>
                    );
                  })}
                </div>
              </CheckoutStep>
            ) : (
              // No shipping methods configured: the step stays in the sequence, numbered.
              <li data-step={stepOrdinal('shipping')} data-step-state="upcoming">
                <section
                  aria-labelledby={shippingFallbackId}
                  className="flex items-center gap-2 rounded-control border border-border bg-card p-4"
                >
                  <Truck className="size-4 text-muted-foreground" aria-hidden="true" />
                  <h2 id={shippingFallbackId} className="text-section-title text-start text-foreground">
                    {t('storefront.checkout.shippingSectionTitle')}
                  </h2>
                </section>
              </li>
            )}

            {/* 4 — payment */}
            {showPaymentSection ? (
              <CheckoutStep
                ordinal={stepOrdinal('payment')}
                title={t('storefront.checkout.paymentSectionTitle')}
                done={paymentDone}
                current={currentStepKey === 'payment'}
              >
                <div className="space-y-2">
                  {shop.enableCardToCard ? (
                    <ChoiceRow
                      selected={selectedPaymentMethod === 'CardToCard'}
                      onSelect={() => {
                        triggerHaptic('selection');
                        setSelectedPaymentMethod('CardToCard');
                      }}
                    >
                      <span className="text-body font-semibold text-foreground">
                        {t('orders.paymentMethods.CardToCard')}
                      </span>
                      <span className="block text-caption text-muted-foreground">
                        {t('storefront.checkout.cardToCardDesc')}
                      </span>
                    </ChoiceRow>
                  ) : null}

                  {shop.enablePayOnDelivery ? (
                    <ChoiceRow
                      selected={selectedPaymentMethod === 'PayOnDelivery'}
                      onSelect={() => {
                        triggerHaptic('selection');
                        setSelectedPaymentMethod('PayOnDelivery');
                      }}
                    >
                      <span className="text-body font-semibold text-foreground">
                        {t('orders.paymentMethods.PayOnDelivery')}
                      </span>
                      <span className="block text-caption text-muted-foreground">
                        {t('storefront.checkout.payOnDeliveryDesc')}
                      </span>
                    </ChoiceRow>
                  ) : null}

                  {selectedPaymentMethod === 'CardToCard' && shop.cardNumber ? (
                    <div className="space-y-2">
                      {/* Wave 10 B-2 — the destination reads as a real bank card:
                          `--primary` fill with `--primary-foreground` ink (the pair
                          the theme engine keeps at AA in every palette), the number
                          in 4×4 groups, LTR and tabular so it can be read aloud and
                          retyped, and one full-width copy control inside the card.
                          Bank and holder share the ink colour at the caption scale
                          instead of an alpha tint: 80 % white on the dark accent
                          measures 3.98:1, which would miss WCAG AA. */}
                      <div className="space-y-3 rounded-card bg-primary p-4 text-primary-foreground">
                        <div className="flex items-start justify-between gap-2">
                          <span className="min-w-0 truncate text-caption">
                            {shop.bankName ?? t('storefront.checkout.bankNameLabel')}
                          </span>
                          <span className="shrink-0 text-caption text-primary-foreground">
                            {t('storefront.checkout.cardNumberLabel')}
                          </span>
                        </div>

                        <bdi
                          dir="ltr"
                          className="block tabular-nums text-start text-base font-bold tracking-wider"
                        >
                          {formatCardNumberDisplay(shop.cardNumber)}
                        </bdi>

                        {shop.cardHolderName ? (
                          <p className="truncate text-caption">{shop.cardHolderName}</p>
                        ) : null}

                        <Button
                          type="button"
                          variant="secondary"
                          className="w-full"
                          onClick={() => void handleCopyCard()}
                        >
                          {cardCopied ? (
                            <Check className="size-4 text-success-foreground" aria-hidden="true" />
                          ) : (
                            <Copy className="size-4" aria-hidden="true" />
                          )}
                          <span>
                            {cardCopied
                              ? t('storefront.checkout.cardCopied')
                              : t('storefront.checkout.copyCardNumber')}
                          </span>
                        </Button>
                      </div>

                      <section aria-labelledby={`${receiptFieldId}-steps-title`} className="rounded-card border border-border bg-card p-3">
                        <h3 id={`${receiptFieldId}-steps-title`} className="text-label font-semibold text-foreground">
                          {t('storefront.checkout.cardStepsTitle')}
                        </h3>
                        <div className="mt-2 space-y-2">
                          {(['cardStep1', 'cardStep2', 'cardStep3'] as const).map((key, index) => (
                            <div key={key} className="flex min-w-0 items-start gap-2 text-caption text-muted-foreground">
                              <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center rounded-full bg-muted font-semibold tabular-nums text-foreground">
                                {formatNumber(index + 1, lang)}
                              </span>
                              <span className="min-w-0 break-words">{t(`storefront.checkout.${key}`)}</span>
                            </div>
                          ))}
                        </div>
                      </section>

                      {/* The verified total is exactly what must be transferred. */}
                      <div className="flex items-center justify-between gap-2 rounded-control border border-border bg-card px-3 py-2">
                        <span className="min-w-0 truncate text-caption text-muted-foreground">
                          {t('storefront.checkout.payableAmount')}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          <bdi className="tabular-nums text-body font-bold text-foreground">
                            {formatMoney(effectiveTotal, shop.currency, lang)}
                          </bdi>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={
                              amountCopied
                                ? t('storefront.checkout.amountCopied')
                                : t('storefront.checkout.copyAmount')
                            }
                            onClick={() => void handleCopyAmount()}
                          >
                            {amountCopied ? (
                              <Check
                                className="size-4 text-success-foreground"
                                aria-hidden="true"
                              />
                            ) : (
                              <Copy className="size-4" aria-hidden="true" />
                            )}
                          </Button>
                        </div>
                      </div>
                      {amountCopied ? (
                        <p role="status" aria-live="polite" className="text-caption text-success-foreground">
                          {t('storefront.checkout.amountCopied')}
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  {isCardToCard ? (
                    <div className="space-y-1.5">
                      <Label htmlFor={`${receiptFieldId}-input`}>
                        {t('storefront.checkout.uploadReceiptTitle')}
                      </Label>
                      {/* Wave 10 B-2 — the picker is a dashed Dropzone: the native
                          input stays the real control (sr-only, focusable,
                          label-linked and `aria-describedby`-wired), the dashed
                          surface is its label, and a chosen file previews in place
                          with its name. Validation is unchanged (type + size). */}
                      <label
                        htmlFor={`${receiptFieldId}-input`}
                        className="flex min-h-24 w-full cursor-pointer flex-col items-center justify-center gap-1 rounded-control border border-dashed border-border bg-card px-3 py-3 text-center transition-colors duration-150 hover:bg-muted active:scale-[0.98] focus-within:ring-2 focus-within:ring-ring motion-reduce:transition-none"
                      >
                        {receiptPreviewUrl ? (
                          <img
                            src={receiptPreviewUrl}
                            alt={receiptFile?.name ?? ''}
                            className="max-h-32 w-auto rounded-control object-contain"
                          />
                        ) : (
                          <Upload
                            className="size-5 text-muted-foreground"
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                        )}
                        <span className="text-label font-medium text-foreground">
                          {receiptFile
                            ? t('storefront.checkout.receiptReplace')
                            : t('storefront.checkout.receiptDropTitle')}
                        </span>
                        <span className="text-caption text-muted-foreground">
                          {t('storefront.checkout.receiptDropHint')}
                        </span>
                        {receiptFile ? (
                          <span className="max-w-full truncate text-caption text-muted-foreground">
                            <span dir="ltr" className="inline-block [unicode-bidi:isolate]">
                              {receiptFile.name}
                            </span>
                          </span>
                        ) : null}
                        <input
                          id={`${receiptFieldId}-input`}
                          type="file"
                          accept={RECEIPT_ACCEPT}
                          aria-invalid={Boolean(receiptError)}
                          aria-describedby={`${receiptFieldId}-hint${receiptError ? ` ${receiptFieldId}-error` : ''}`}
                          onClick={(event) => {
                            // Reset on open, never in `onChange` (an invalidated
                            // content:// URI is the Android upload defect).
                            event.currentTarget.value = '';
                          }}
                          onChange={(event) =>
                            handleReceiptFileChange(event.target.files?.[0] ?? null)
                          }
                          className="sr-only"
                        />
                      </label>
                      <p id={`${receiptFieldId}-hint`} className="text-caption text-muted-foreground">
                        {t('storefront.checkout.receiptHint')}
                      </p>
                      {receiptError ? (
                        <p
                          id={`${receiptFieldId}-error`}
                          role="alert"
                          className="text-caption text-destructive-soft-foreground"
                        >
                          {receiptError}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </CheckoutStep>
            ) : null}
          </ol>

          {/* Advanced — the order note stays collapsed and is never blocked. */}
          <div className="rounded-card border border-border bg-card">
            <button
              type="button"
              id={noteToggleId}
              aria-expanded={noteOpen}
              aria-controls={noteRegionId}
              onClick={() => setNoteOpen((open) => !open)}
              className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 px-4 text-start text-caption text-foreground"
            >
              <span>{t('storefront.addresses.advancedToggle')}</span>
              <ChevronDown
                className={cn('size-4 shrink-0 transition-transform', noteOpen && 'rotate-180')}
                aria-hidden="true"
              />
            </button>

            <div
              id={noteRegionId}
              role="region"
              aria-labelledby={noteToggleId}
              hidden={!noteOpen}
              className="space-y-1.5 border-t border-border px-4 py-3"
            >
              <Label htmlFor="checkout-note">{t('storefront.noteLabel')}</Label>
              <Textarea
                id="checkout-note"
                inputMode="text"
                autoComplete="off"
                maxLength={2000}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={t('storefront.notePlaceholder')}
              />
            </div>
          </div>

          {formError ? (
            <p
              role="alert"
              className="rounded-control border border-destructive/40 bg-destructive/10 px-3 py-2 text-caption text-destructive"
            >
              {formError}
            </p>
          ) : null}
        </form>
      ) : (
        <Card className="space-y-3 border-warning-foreground/40">
          <div className="space-y-1">
            <h2 className="text-section-title text-foreground">
              {t('storefront.loginToCheckoutTitle')}
            </h2>
            <p className="text-caption text-muted-foreground">
              {t('storefront.loginToCheckoutDesc')}
            </p>
          </div>
          <Button asChild className="w-full">
            <Link to="/auth">{t('storefront.goToSignIn')}</Link>
          </Button>
        </Card>
      )}

      {/* v0.3.0-b4 W3 — the coupon box above the totals; validation is customer-scoped. */}
      {isAuthenticated ? <CartCouponBox coupon={coupon} currency={shop.currency} /> : null}

      {/* Amounts — always `formatMoney` with the shop currency, always tabular. */}
      <Card className="space-y-3">
        <h2 className="text-section-title text-start text-foreground">
          {t('storefront.checkout.summaryTitle')}
        </h2>

        <dl className="space-y-2 text-body">
          <div className="flex items-center justify-between gap-3">
            <dt className="text-muted-foreground">{t('orders.subtotal')}</dt>
            <dd className="tabular-nums font-medium text-foreground">
              {formatMoney(effectiveSubtotal, shop.currency, lang)}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3">
            <dt className="text-muted-foreground">{t('orders.shippingCost')}</dt>
            <dd className="tabular-nums font-medium text-foreground">
              {isPayAtDest
                ? t('orders.payAtDestination')
                : effectiveShipping === 0
                  ? t('orders.shippingFree')
                  : formatMoney(effectiveShipping, shop.currency, lang)}
            </dd>
          </div>
          {coupon.couponCode && coupon.preview ? (
            <div className="flex items-center justify-between gap-3">
              <dt className="text-muted-foreground">{t('orders.coupon')}</dt>
              <dd className="tabular-nums font-medium text-success-foreground">
                <bdi dir="ltr" className="[unicode-bidi:isolate]">
                  {coupon.couponCode}
                </bdi>{' '}
                <bdi>
                  −{formatMoney(toNumber(coupon.preview.discountAmount), shop.currency, lang)}
                </bdi>
              </dd>
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-3 border-t border-border pt-2">
            <dt className="text-muted-foreground">
              {validation ? t('storefront.verifiedTotal') : t('orders.total')}
            </dt>
            <dd className="tabular-nums text-section-title font-bold text-primary-text">
              {formatMoney(effectiveTotal, shop.currency, lang)}
            </dd>
          </div>
        </dl>

        {isAuthenticated ? (
          <div className="space-y-2">
            {validation ? (
              <p
                role="status"
                className={
                  validation.isValid
                    ? 'text-caption text-success-foreground'
                    : 'text-caption text-destructive'
                }
              >
                {validation.isValid ? t('storefront.cartValid') : t('storefront.cartHasIssues')}
              </p>
            ) : null}

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={validateQuery.isFetching}
              onClick={() => void validateQuery.refetch()}
              className="w-full"
            >
              <RefreshCw
                className={validateQuery.isFetching ? 'size-4 animate-spin' : 'size-4'}
                aria-hidden="true"
              />
              <span>
                {validateQuery.isFetching
                  ? t('storefront.validatingCart')
                  : t('storefront.validateCart')}
              </span>
            </Button>
          </div>
        ) : null}
      </Card>

      {isAuthenticated ? (
        <StickyActionBar
          hidden={overlayCount > 0}
          label={t('storefront.checkoutTitle')}
          className="bottom-[calc(3.5rem+var(--app-safe-bottom))] pb-2 lg:bottom-0 lg:pb-[max(0.5rem,var(--app-safe-bottom))]"
          summary={
            <div>
              <p className="text-caption text-muted-foreground">{t('orders.total')}</p>
              <p className="tabular-nums text-body font-bold text-foreground">
                {formatMoney(effectiveTotal, shop.currency, lang)}
              </p>
            </div>
          }
        >
          <Button
            type="submit"
            form={formId}
            disabled={!canSubmit || (requiresAddress && !selectedAddressId) || !phoneValid}
            className="shrink-0"
          >
            <span>
              {placeOrderMutation.isPending
                ? t('storefront.placingOrder')
                : t('storefront.placeOrderCta')}
            </span>
          </Button>
        </StickyActionBar>
      ) : null}

      {addressModal.open ? (
        <CustomerAddressModal
          shopSlug={shopSlug}
          editing={addressModal.editing}
          onSaved={(saved) => {
            setSelectedAddressId(saved.id);
            setAddressModal({ open: false, editing: null });
          }}
          onClose={() => setAddressModal({ open: false, editing: null })}
        />
      ) : null}

      <ConfirmDialog
        open={confirmingClear}
        variant="destructive"
        title={t('storefront.clearCartTitle')}
        description={t('storefront.clearCartBody')}
        confirmLabel={t('storefront.clearCartConfirm')}
        onCancel={() => setConfirmingClear(false)}
        onConfirm={() => {
          setConfirmingClear(false);
          clearCart();
        }}
      />

      <ConfirmDialog
        open={deletingAddress !== null}
        title={t('storefront.addresses.deleteTitle')}
        description={
          deletingAddress
            ? t('storefront.addresses.confirmDelete', { title: deletingAddress.title })
            : ''
        }
        confirmLabel={t('common.delete')}
        busy={deleteAddressMutation.isPending}
        onCancel={() => setDeletingAddress(null)}
        onConfirm={() => {
          if (deletingAddress) {
            deleteAddressMutation.mutate(deletingAddress.id);
          }
        }}
      />
    </div>
  );
}
