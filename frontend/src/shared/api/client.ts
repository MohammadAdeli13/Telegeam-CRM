import createClient, { type Middleware } from 'openapi-fetch';
import type { paths } from '@/types/api';
import { clearSession, getAccessToken, setSession, type StoredSession } from './session';

type ReauthenticateHandler = () => Promise<StoredSession | null>;
type SessionExpiredHandler = () => void;
type TmaAuthRequiredHandler = () => void;

let reauthenticateHandler: ReauthenticateHandler | null = null;
let sessionExpiredHandler: SessionExpiredHandler | null = null;
let tmaAuthRequiredHandler: TmaAuthRequiredHandler | null = null;
let inflightReauth: Promise<StoredSession | null> | null = null;

export function registerAuthHandlers(handlers: {
  reauthenticate: ReauthenticateHandler | null;
  onSessionExpired: SessionExpiredHandler | null;
  onTmaAuthRequired?: TmaAuthRequiredHandler | null;
}): void {
  reauthenticateHandler = handlers.reauthenticate;
  sessionExpiredHandler = handlers.onSessionExpired;
  tmaAuthRequiredHandler = handlers.onTmaAuthRequired ?? null;
}

const RETRIED_HEADER = 'X-Crm-Auth-Retried';

/**
 * ADR-0003 §3.1: the TMA-only gate answers `401 telegram_auth_required` when the
 * caller has no Telegram-issued identity. Retrying or clearing the local session
 * cannot fix that, so it must not enter the refresh loop.
 */
async function readProblemCode(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.clone().json();
    if (body && typeof body === 'object') {
      const code = (body as Record<string, unknown>).code;
      return typeof code === 'string' ? code : null;
    }
  } catch {
    // Empty or non-JSON 401 (e.g. the framework bearer challenge).
  }
  return null;
}

const requestClones = new WeakMap<Request, Request>();

export async function refreshAuth(): Promise<StoredSession | null> {
  if (!reauthenticateHandler) return null;
  clearSession();
  inflightReauth ??= reauthenticateHandler().finally(() => { inflightReauth = null; });
  const refreshed = await inflightReauth;
  if (refreshed) setSession(refreshed);
  return refreshed;
}
export function expireAuth(): void { clearSession(); sessionExpiredHandler?.(); }
export function notifyTma(): void { tmaAuthRequiredHandler?.(); }

async function retryAfter401(request: Request, response: Response): Promise<Response> {
  if (response.status !== 401 || request.url.includes('/api/v1/auth/telegram')) return response;
  if ((await readProblemCode(response)) === 'telegram_auth_required') {
    notifyTma();
    return response;
  }
  if (request.headers.get(RETRIED_HEADER) === '1' || !reauthenticateHandler) {
    expireAuth();
    return response;
  }
  const refreshed = await refreshAuth();
  if (!refreshed) { sessionExpiredHandler?.(); return response; }
  const headers = new Headers(request.headers);
  headers.set('Authorization', `Bearer ${refreshed.accessToken}`);
  headers.set(RETRIED_HEADER, '1');
  const retried = await fetch(new Request(request, { headers }));
  if (retried.status === 401) expireAuth();
  return retried;
}

const authMiddleware: Middleware = {
  async onRequest({ request }) {
    const token = getAccessToken();
    if (token && !request.headers.has('Authorization')) {
      request.headers.set('Authorization', `Bearer ${token}`);
    }
    requestClones.set(request, request.clone());
    return request;
  },
  async onResponse({ request, response }) {
    return retryAfter401(requestClones.get(request) ?? request, response);
  },
};

export const apiClient = createClient<paths>({
  baseUrl: '',
});

apiClient.use(authMiddleware);

export function extractProblemMessage(error: unknown, fallback: string): string {
  if (!error || typeof error !== 'object') {
    return fallback;
  }
  const record = error as Record<string, unknown>;
  if (typeof record.detail === 'string' && record.detail.trim().length > 0) {
    return record.detail;
  }
  if (typeof record.title === 'string' && record.title.trim().length > 0) {
    return record.title;
  }
  return fallback;
}

export function extractProblemCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') {
    return null;
  }
  const record = error as Record<string, unknown>;
  return typeof record.code === 'string' ? record.code : null;
}

/** The minimal translate signature `problemMessage` needs (react-i18next's `t` fits). */
export type ProblemTranslator = (key: string) => string;

/**
 * D-C5-8 — the only allow-list of problem codes the UI may translate. Anything
 * else falls back to a localized generic string; a raw server `detail`/`title`
 * must never reach visible text (it is English, unlocalized and can leak
 * internals). `extractProblemMessage` stays for `data-error-detail` diagnostics.
 */
const PROBLEM_CODE_KEYS = {
  slug_taken: 'errors.slug_taken',
  // Wave-11 — backend caps a Telegram account at 10 owned shops and answers
  // `shop_limit_reached`; it must reach the user as copy, not as a generic fallback.
  shop_limit_reached: 'errors.shop_limit_reached',
  concurrency_conflict: 'errors.concurrency_conflict',
  insufficient_stock: 'errors.insufficient_stock',
  product_not_available: 'errors.product_not_available',
  product_not_found: 'errors.product_not_found',
  invalid_status_transition: 'errors.invalid_status_transition',
  forbidden: 'errors.forbidden',
  forbidden_role: 'errors.forbidden_role',
  tenant_isolation_violation: 'errors.tenant_isolation_violation',
  payload_too_large: 'errors.payload_too_large',
  upload_failed: 'errors.upload_failed',
  file_read_failed: 'errors.file_read_failed',
  file_too_large: 'errors.file_too_large',
  empty_file: 'errors.empty_file',
  invalid_alt_text: 'errors.invalid_alt_text',
  unsupported_media_type: 'errors.unsupported_media_type',
  delivery_address_required: 'errors.delivery_address_required',
  // v0.3.0-a2 §4 — validation + catalog family. The shipped field-level wiring
  // (sale/original field, template editor) still wins where it exists; these
  // entries cover every other surface and the all-code audit.
  validation_failed: 'errors.validation_failed',
  invalid_compare_at_price: 'errors.invalid_compare_at_price',
  invalid_price_range: 'errors.invalid_price_range',
  sku_taken: 'errors.sku_taken',
  category_not_found: 'errors.category_not_found',
  category_in_use: 'errors.category_in_use',
  category_has_children: 'errors.category_has_children',
  category_parent_invalid: 'errors.category_parent_invalid',
  category_cycle_detected: 'errors.category_cycle_detected',
  category_depth_exceeded: 'errors.category_depth_exceeded',
  invalid_specification_template: 'errors.invalid_specification_template',
  // Cart/checkout/settings domain answers.
  card_number_required: 'errors.card_number_required',
  shipping_method_not_found: 'errors.shipping_method_not_found',
  payment_method_not_enabled: 'errors.payment_method_not_enabled',
  // ADR-0002 currency-change family.
  unsupported_currency: 'errors.unsupported_currency',
  currency_unchanged: 'errors.currency_unchanged',
  invalid_exchange_rate: 'errors.invalid_exchange_rate',
  exchange_rate_required: 'errors.exchange_rate_required',
  exchange_rate_not_allowed: 'errors.exchange_rate_not_allowed',
  currency_change_stale_preview: 'errors.currency_change_stale_preview',
  conversion_overflow: 'errors.conversion_overflow',
  invalid_conversion_mode: 'errors.invalid_conversion_mode',
  mode_not_supported_for_currency_pair: 'errors.mode_not_supported_for_currency_pair',
  invalid_rounding_step: 'errors.invalid_rounding_step',
  acknowledge_no_conversion_required: 'errors.acknowledge_no_conversion_required',
  currency_change_requires_conversion_endpoint:
    'errors.currency_change_requires_conversion_endpoint',
  currency_change_failed: 'merchant.currencyWizard.serverFailed',
  channel_not_configured: 'errors.channel_not_configured',
  channel_invalid: 'errors.channel_invalid',
  channel_permission_denied: 'errors.channel_permission_denied',
  channel_send_failed: 'errors.channel_send_failed',
  channel_partial_send_failed: 'errors.channel_partial_send_failed',
  invalid_specification_definition: 'errors.invalid_specification_definition',
  spec_option_invalid: 'errors.spec_option_invalid',
  // v0.3.0-b — bulk discount + QR surface.
  discount_mode_invalid: 'errors.discount_mode_invalid',
  discount_value_invalid: 'errors.discount_value_invalid',
  coupon_not_found: 'errors.coupon_not_found',
  coupon_inactive: 'errors.coupon_inactive',
  coupon_not_started: 'errors.coupon_not_started',
  coupon_expired: 'errors.coupon_expired',
  coupon_usage_limit_reached: 'errors.coupon_usage_limit_reached',
  coupon_min_order_not_met: 'errors.coupon_min_order_not_met',
  coupon_code_taken: 'errors.coupon_code_taken',
  // v0.3.0-b5 §1.2 — whitespace in a coupon code is a structured 422 problem.
  coupon_code_whitespace: 'errors.coupon_code_whitespace',
  coupon_invalid_value: 'errors.coupon_invalid_value',
  coupon_invalid_window: 'errors.coupon_invalid_window',
  coupon_usage_limit_invalid: 'errors.coupon_usage_limit_invalid',
  // v0.3.0-c — advanced coupon conditions, bulk order status and order filters.
  coupon_tag_not_found: 'errors.coupon_tag_not_found',
  coupon_customer_tag_required: 'errors.coupon_customer_tag_required',
  coupon_not_allowed_on_discounted: 'errors.coupon_not_allowed_on_discounted',
  order_not_found: 'errors.order_not_found',
  invalid_date_range: 'errors.invalid_date_range',
  qr_unavailable: 'errors.qr_unavailable',
  // v0.3.5-a F1-6 — the print-document endpoint answers with these structured codes;
  // their copy already ships in both base bundles (`errors.*`), so allow-listing them
  // turns a 422/410 on the download ladder into a sentence instead of the generic
  // fallback. `print_download_not_found` is the expired/unknown signed link (410).
  print_document_orders_required: 'errors.print_document_orders_required',
  print_document_too_many_orders: 'errors.print_document_too_many_orders',
  print_document_doc_type_invalid: 'errors.print_document_doc_type_invalid',
  print_document_paper_size_invalid: 'errors.print_document_paper_size_invalid',
  print_document_lang_invalid: 'errors.print_document_lang_invalid',
  print_document_too_large: 'errors.print_document_too_large',
  print_document_nothing_to_render: 'errors.print_document_nothing_to_render',
  print_download_not_found: 'errors.print_download_not_found',
  // v0.4.1 — the two new 422s of the `?format=` renderer: PDF could not be produced
  // (no text layer / renderer unavailable) and an unknown format token.
  print_pdf_unavailable: 'errors.print_pdf_unavailable',
  print_document_invalid_format: 'errors.print_document_invalid_format',
  // v0.7.0 product variants — the codes a merchant or shopper can actually hit:
  // product-level stock adjust on a variant product (422), deleting/deactivating a
  // variant that orders or the ledger still reference (409), the last active variant
  // (422), and cart validation for a legacy line whose product now has variants (422).
  // The rest of the variant codes are lazy-chunk-owned: they only surface inside the
  // variants panel / cart / PDP, whose copy ships in `i18n-v070-variants`.
  variant_required: 'errors.variant_required',
  variant_stock_managed: 'errors.variant_stock_managed',
  variant_in_use: 'errors.variant_in_use',
  last_active_variant: 'errors.last_active_variant',
  variant_limit_exceeded: 'errors.variant_limit_exceeded',
  // v0.8.0 RBAC — the four codes a staff member or an owner can hit from the new
  // surfaces: a revoked/absent permission (403 `permission_denied`, also what the
  // removed member's next request answers together with `not_a_tenant_member`), the
  // 409s of the staff sheet (deleting/editing the owner, the 20-open-invitation cap).
  // The invitation-token codes stay out of this table on purpose: `/invite/:token`
  // owns its copy in the lazy `staff.invite.*` namespace.
  permission_denied: 'errors.permission_denied',
  not_a_tenant_member: 'errors.not_a_tenant_member',
  cannot_modify_owner: 'errors.cannot_modify_owner',
  invitation_limit_reached: 'errors.invitation_limit_reached',
  // v0.9.0 staff membership expiry is rendered by AuthPage and RequirePermission
  // before any lazy staff overlay is loaded, so its localized copy stays eager.
  staff_access_expired: 'errors.staff_access_expired',
  taxonomy_not_found: 'errors.taxonomy_not_found',
  taxonomy_not_leaf: 'errors.taxonomy_not_leaf',
  taxonomy_cross_leaf_attribute: 'errors.taxonomy_cross_leaf_attribute',
  taxonomy_invalid_option_code: 'errors.taxonomy_invalid_option_code',
  taxonomy_wrong_data_type: 'errors.taxonomy_wrong_data_type',
  taxonomy_attribute_required: 'errors.taxonomy_attribute_required',
  taxonomy_unit_missing: 'errors.taxonomy_unit_missing',
  product_attribute_value_conflict: 'errors.product_attribute_value_conflict',
  variant_axis_duplicate: 'errors.variant_axis_duplicate',

  // §6.3 — global-taxonomy structured values and custom-specification codes (§6.1
  // single `errors.<code>` lookup; unknown codes still fall back to generic copy).
  global_category_not_found: 'errors.global_category_not_found',
  global_category_not_selectable: 'errors.global_category_not_selectable',
  invalid_global_category_id: 'errors.invalid_global_category_id',
  custom_value_not_allowed: 'errors.custom_value_not_allowed',
  custom_value_too_long: 'errors.custom_value_too_long',
  custom_value_empty: 'errors.custom_value_empty',
  custom_value_on_non_select: 'errors.custom_value_on_non_select',
  structured_value_ambiguous: 'errors.structured_value_ambiguous',
  structured_value_missing: 'errors.structured_value_missing',
  custom_specs_not_allowed: 'errors.custom_specs_not_allowed',
  custom_specs_too_many: 'errors.custom_specs_too_many',
  custom_spec_title_invalid: 'errors.custom_spec_title_invalid',
  custom_spec_value_invalid: 'errors.custom_spec_value_invalid',
  duplicate_custom_spec_title: 'errors.duplicate_custom_spec_title',
  discount_target_conflict: 'errors.discount_target_conflict',
  discount_target_required: 'errors.discount_target_required',
  discount_category_empty: 'errors.discount_category_empty',
  global_category_required: 'errors.global_category_required',
} as const satisfies Record<string, string>;

/** The sole allow-list; exported only so the all-code audit can iterate it. */
export { PROBLEM_CODE_KEYS };

type AllowedProblemCode = keyof typeof PROBLEM_CODE_KEYS;

function isAllowedProblemCode(code: string): code is AllowedProblemCode {
  return Object.hasOwn(PROBLEM_CODE_KEYS, code);
}

/**
 * Maps an allow-listed problem `code` to `errors.<code>`, and every unmapped
 * error to the localized `fallbackKey`. Never reads `detail` or `title`.
 */
export function problemMessage(
  error: unknown,
  t: ProblemTranslator,
  fallbackKey = 'app.errorGeneric',
): string {
  const code = extractProblemCode(error);
  if (code && isAllowedProblemCode(code)) {
    return t(PROBLEM_CODE_KEYS[code]);
  }
  return t(fallbackKey);
}
