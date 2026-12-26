import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { ShippingMethodModal } from '@/features/merchant/ShippingMethodModal';
import { PROBLEM_CODE_KEYS, problemMessage } from '@/shared/api/client';
import en from '@/locales/en.json';
import fa from '@/locales/fa.json';
// The wave's split copy is imported exactly where a surface would import it: this file
// renders the *merged* tree. Which bundle each code must live in is asserted below (base
// for every pre-existing code, the lazy v0.3.5-a bundle for the eight print-document
// codes, whose only renderer — the lazy `OrderPrintDialog` — imports it for side effect).
import '@/shared/lib/i18n-v035a';
import i18n, { setAppLanguage } from '@/shared/lib/i18n';

/**
 * D-C5-8 / v0.3.0-a2 §4 — safe error copy.
 *
 * The server's problem `detail`/`title` is English, unlocalized and can leak
 * internals, so it must never become visible text. `problemMessage` maps an
 * allow-listed `code` to `errors.<code>` and everything else to the localized
 * `app.errorGeneric`. The one remaining place the raw string may appear is the
 * `data-error-detail` diagnostics attribute.
 */
const RAW_DETAIL = 'The slug x is already in use.';

const { postMock } = vi.hoisted(() => ({ postMock: vi.fn() }));

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      ...actual.apiClient,
      POST: postMock,
    },
  };
});

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

const t = (key: string) => i18n.t(key);

/**
 * The wave's only lazy-loaded error copy. These eight codes are rendered by one lazy
 * surface (`OrderPrintDialog`), which is why `locales/v035a.*.json` owns them and the
 * base bundles do not — the entry ceiling is a hard 130,000 B.
 */
const LAZY_PRINT_CODES: readonly string[] = [
  'print_document_orders_required',
  'print_document_too_many_orders',
  'print_document_doc_type_invalid',
  'print_document_paper_size_invalid',
  'print_document_lang_invalid',
  'print_document_too_large',
  'print_document_nothing_to_render',
  'print_download_not_found',
  'print_pdf_unavailable',
  'print_document_invalid_format',
];

/**
 * Which bundle owns a code is a property of the shipped files, so it is read from disk.
 * `addResourceBundle(..., deep=true)` deep-extends the *live* base resource object in
 * place, which is the very object this file imports — by the time the test body runs the
 * import already contains the lazy leaves, so it cannot prove ownership any more.
 */
function shippedErrorCodes(file: 'en.json' | 'fa.json' | 'v035a.en.json' | 'v035a.fa.json'): string[] {
  const raw = fs.readFileSync(path.resolve(__dirname, '..', 'locales', file), 'utf8');
  const errors = (JSON.parse(raw) as { errors?: Record<string, string> }).errors ?? {};
  return Object.keys(errors).sort();
}

/** Every allow-listed code, with the exact locale copy the UI must show. */
const ALLOWED: Array<[string, string, string]> = [
  ['slug_taken', 'That address is already in use.', 'این نشانی قبلاً استفاده شده است.'],
  [
    'shop_limit_reached',
    'Each Telegram account can create up to 10 shops.',
    'هر حساب تلگرام حداکثر می‌تواند ۱۰ فروشگاه بسازد.',
  ],
  [
    'concurrency_conflict',
    'This item was changed by another session. The list was refreshed.',
    'این مورد هم‌زمان توسط کاربر دیگری تغییر کرد؛ فهرست به‌روزرسانی شد.',
  ],
  ['insufficient_stock', 'Not enough stock.', 'موجودی کافی نیست.'],
  ['product_not_available', 'This product is no longer available.', 'این محصول دیگر در دسترس نیست.'],
  ['product_not_found', 'This product was not found.', 'این محصول پیدا نشد.'],
  ['invalid_status_transition', 'That status change is not allowed.', 'این تغییر وضعیت مجاز نیست.'],
  ['forbidden', 'You do not have permission to do this.', 'اجازهٔ انجام این کار را ندارید.'],
  ['forbidden_role', 'Your role does not allow this action.', 'نقش شما اجازهٔ انجام این کار را ندارد.'],
  [
    'tenant_isolation_violation',
    'You do not have access to this shop.',
    'دسترسی به این فروشگاه مجاز نیست.',
  ],
  [
    'validation_failed',
    'Some fields need your attention. Check the highlighted fields and try again.',
    'برخی فیلدها نیاز به اصلاح دارند. موارد مشخص‌شده را بررسی کنید و دوباره تلاش کنید.',
  ],
  ['payload_too_large', 'Image is too large (5 MB maximum).', 'حجم تصویر بیش از حد مجاز است (حداکثر ۵ مگابایت).'],
  ['upload_failed', 'Upload failed. Please try again.', 'بارگذاری انجام نشد؛ یک بار دیگر تلاش کنید.'],
  [
    'file_read_failed',
    'The image could not be read on this device. Choose another image or save it again.',
    'خواندن فایل تصویر روی دستگاه ممکن نشد. تصویر دیگری انتخاب کنید یا آن را دوباره ذخیره کنید.',
  ],
  [
    'file_too_large',
    'The file is too large. Choose a smaller image.',
    'حجم فایل بیش از حد مجاز است؛ تصویر کوچک‌تری انتخاب کنید.',
  ],
  ['empty_file', 'The selected file is empty. Choose another file.', 'فایل انتخاب‌شده خالی است؛ فایل دیگری انتخاب کنید.'],
  ['invalid_alt_text', 'The image description is too long.', 'توضیح تصویر بیش از حد طولانی است.'],
  [
    'unsupported_media_type',
    'This image format is not supported. Use JPG, PNG, or WebP.',
    'فرمت تصویر پشتیبانی نمی‌شود. از JPG، PNG یا WebP استفاده کنید.',
  ],
  [
    'delivery_address_required',
    'This delivery method needs a shipping address; choose one to continue.',
    'این روش ارسال به نشانی تحویل نیاز دارد؛ یک نشانی انتخاب کنید.',
  ],
  [
    'invalid_compare_at_price',
    'Sale price must be lower than the original price.',
    'قیمت فروش باید کمتر از قیمت اصلی باشد.',
  ],
  [
    'invalid_price_range',
    'That price range is not valid; the minimum cannot exceed the maximum.',
    'بازهٔ قیمت معتبر نیست؛ کمترین قیمت نباید از بیشترین بیشتر باشد.',
  ],
  [
    'sku_taken',
    'This SKU is already used by another product.',
    'این شناسهٔ کالا قبلاً برای محصول دیگری ثبت شده است.',
  ],
  ['category_not_found', 'That category was not found.', 'این دسته‌بندی پیدا نشد.'],
  [
    'category_in_use',
    "Move or remove this category's products before deleting it.",
    'برای حذف این دسته‌بندی، ابتدا محصولات آن را جابه‌جا یا حذف کنید.',
  ],
  [
    'category_has_children',
    "Move or delete this category's subcategories first.",
    'برای حذف این دسته‌بندی، ابتدا زیردسته‌های آن را جابه‌جا یا حذف کنید.',
  ],
  [
    'category_parent_invalid',
    'A category cannot be its own parent.',
    'یک دسته‌بندی نمی‌تواند والد خودش باشد.',
  ],
  [
    'category_cycle_detected',
    'That move would create a category cycle.',
    'این جابه‌جایی در ساختار دسته‌بندی چرخه ایجاد می‌کند.',
  ],
  [
    'category_depth_exceeded',
    'Categories can be at most three levels deep.',
    'دسته‌بندی حداکثر می‌تواند سه سطح داشته باشد.',
  ],
  [
    'invalid_specification_template',
    'Specification names must be unique, non-empty and at most 64 characters (up to 30).',
    'ویژگی\u200cهای الگوی مشخصات باید یکتا، غیرخالی و حداکثر ۶۴ نویسه باشند (حداکثر ۳۰ ویژگی).',
  ],
  [
    'card_number_required',
    'A card number is required to enable card-to-card payment.',
    'برای فعال‌کردن پرداخت کارت‌به‌کارت، شمارهٔ کارت لازم است.',
  ],
  [
    'shipping_method_not_found',
    'That shipping method is no longer available.',
    'این روش ارسال دیگر در دسترس نیست.',
  ],
  [
    'payment_method_not_enabled',
    'That payment method is not enabled for this shop.',
    'این روش پرداخت برای این فروشگاه فعال نیست.',
  ],
  ['unsupported_currency', 'That currency is not supported.', 'این واحد پول پشتیبانی نمی‌شود.'],
  ['currency_unchanged', 'The shop already uses that currency.', 'فروشگاه از قبل از این واحد پول استفاده می‌کند.'],
  [
    'invalid_exchange_rate',
    'The exchange rate must be greater than zero and have at most six decimal places.',
    'نرخ تبدیل باید بزرگ‌تر از صفر باشد و حداکثر شش رقم اعشار داشته باشد.',
  ],
  [
    'exchange_rate_required',
    'Enter an exchange rate for the custom conversion.',
    'برای تبدیل با نرخ دلخواه، نرخ تبدیل را وارد کنید.',
  ],
  [
    'exchange_rate_not_allowed',
    'An exchange rate cannot be combined with this conversion mode.',
    'نرخ تبدیل با این روش تبدیل قابل ترکیب نیست.',
  ],
  [
    'currency_change_stale_preview',
    'The shop currency changed since the preview. Run the preview again.',
    'واحد پول فروشگاه از زمان پیش‌نمایش تغییر کرده است؛ دوباره پیش‌نمایش بگیرید.',
  ],
  [
    'conversion_overflow',
    'A converted amount is too large to save. Choose a different rate or rounding step.',
    'یک مبلغ تبدیل‌شده برای ذخیره بیش از حد بزرگ است؛ نرخ یا گام رند کردن دیگری انتخاب کنید.',
  ],
  ['invalid_conversion_mode', 'That conversion mode is not valid.', 'روش تبدیل انتخابی معتبر نیست.'],
  [
    'mode_not_supported_for_currency_pair',
    'That conversion mode is not available for this currency pair.',
    'این روش تبدیل برای این جفت واحد پول مجاز نیست.',
  ],
  [
    'invalid_rounding_step',
    'The rounding step is not valid for this currency.',
    'گام رند کردن برای این واحد پول معتبر نیست.',
  ],
  [
    'acknowledge_no_conversion_required',
    'To change the label without conversion, confirm the numbers are already in the new currency.',
    'برای تغییر برچسب بدون تبدیل، تأیید کنید که اعداد از قبل به واحد جدید هستند.',
  ],
  [
    'currency_change_requires_conversion_endpoint',
    'Change the shop currency from the currency change section.',
    'واحد پول فروشگاه را از بخش «تغییر واحد پول» عوض کنید.',
  ],
  ['coupon_not_found', 'This discount code is not valid.', 'کد تخفیف نامعتبر است.'],
  ['coupon_inactive', 'This discount code is inactive.', 'این کد تخفیف غیرفعال است.'],
  ['coupon_not_started', 'This discount code is not active yet.', 'این کد تخفیف هنوز فعال نشده است.'],
  ['coupon_expired', 'This discount code has expired.', 'این کد تخفیف منقضی شده است.'],
  ['coupon_usage_limit_reached', 'This discount code has reached its usage limit.', 'ظرفیت استفاده از این کد تخفیف تکمیل شده است.'],
  ['coupon_min_order_not_met', 'The order total is below the minimum required for this discount code.', 'مبلغ سفارش کمتر از حداقل لازم برای این کد تخفیف است.'],
  ['coupon_code_taken', 'This discount code is already in use.', 'این کد تخفیف قبلاً استفاده شده است.'],
  // v0.3.0-b5 — §1.2: whitespace is rejected at the application gate with a 422.
  ['coupon_code_whitespace', 'A discount code cannot contain spaces.', 'کد تخفیف نمی‌تواند فاصله داشته باشد.'],
  ['coupon_invalid_value', 'The discount value is not valid.', 'مقدار کد تخفیف نامعتبر است.'],
  ['coupon_invalid_window', 'The discount code time window is not valid.', 'بازهٔ زمانی کد تخفیف نامعتبر است.'],
  ['coupon_usage_limit_invalid', 'The usage limit for this discount code is not valid.', 'سقف استفادهٔ کد تخفیف نامعتبر است.'],
  // v0.3.0-c — advanced coupon conditions, bulk status and order filters.
  ['coupon_tag_not_found', 'The selected customer tag was not found.', 'برچسب مشتری انتخاب‌شده پیدا نشد.'],
  ['coupon_customer_tag_required', 'This discount code is limited to customers with a specific tag.', 'این کد تخفیف فقط برای مشتریان دارای برچسب مشخصی قابل استفاده است.'],
  ['coupon_not_allowed_on_discounted', 'This discount code cannot be used on a cart that contains discounted products.', 'این کد تخفیف روی سبدی که کالای تخفیف‌دار دارد قابل استفاده نیست.'],
  ['order_not_found', 'This order was not found.', 'این سفارش پیدا نشد.'],
  ['invalid_date_range', 'The start date must be before the end date.', 'تاریخ شروع باید پیش از تاریخ پایان باشد.'],
  [
    'currency_change_failed',
    'The currency change could not be saved. Review the preview and try again.',
    'ذخیره تغییر واحد پول انجام نشد؛ پیش‌نمایش را بررسی و دوباره تلاش کنید.',
  ],
  ['channel_not_configured', 'Set up the shop Telegram channel first.', 'ابتدا کانال تلگرام فروشگاه را تنظیم کنید.'],
  ['channel_invalid', 'Enter a valid Telegram channel.', 'یک کانال تلگرام معتبر وارد کنید.'],
  [
    'channel_permission_denied',
    'The bot cannot post to this channel. Make it an administrator and try again.',
    'ربات اجازهٔ ارسال در این کانال را ندارد؛ آن را مدیر کنید و دوباره تلاش کنید.',
  ],
  ['channel_send_failed', 'The post could not be sent to the channel. Try again.', 'ارسال پست به کانال انجام نشد؛ دوباره تلاش کنید.'],
  ['channel_partial_send_failed', 'Part of the post was published to the channel, but sending did not complete. To avoid duplicates, do not send it again.', 'بخشی از پست در کانال منتشر شد، اما ارسال کامل نشد. برای جلوگیری از تکرار، دوباره ارسال نکنید.'],
  ['invalid_specification_definition', 'Review the specification definitions and try again.', 'تعریف مشخصات را بررسی کنید و دوباره تلاش کنید.'],
  ['spec_option_invalid', 'Choose only options listed for this specification.', 'فقط گزینه‌های تعریف‌شده برای این مشخصه را انتخاب کنید.'],
  ['taxonomy_not_found', 'The selected taxonomy category was not found.', 'دسته‌بندی جهانی انتخاب‌شده یافت نشد.'],
  ['taxonomy_not_leaf', 'Choose a leaf taxonomy category.', 'یک دسته‌بندی نهایی جهانی انتخاب کنید.'],
  ['taxonomy_cross_leaf_attribute', 'Taxonomy attributes must belong to the selected category.', 'ویژگی‌ها باید متعلق به دسته‌بندی جهانی انتخاب‌شده باشند.'],
  ['taxonomy_invalid_option_code', 'One of the selected taxonomy options is no longer valid.', 'یکی از گزینه‌های ویژگی انتخاب‌شده دیگر معتبر نیست.'],
  ['taxonomy_wrong_data_type', 'A taxonomy value has an invalid format.', 'قالب یکی از مقادیر ویژگی معتبر نیست.'],
  ['taxonomy_attribute_required', 'Complete all required taxonomy attributes.', 'همه ویژگی‌های الزامی دسته‌بندی جهانی را تکمیل کنید.'],
  ['taxonomy_unit_missing', 'A required taxonomy unit is missing.', 'واحد الزامی ویژگی وارد نشده است.'],
  ['product_attribute_value_conflict', 'The product attribute values conflict with the selected category.', 'مقادیر ویژگی‌های محصول با دسته انتخاب‌شده سازگار نیستند.'],
  ['variant_axis_duplicate', 'Variant axes must be unique.', 'محورهای تنوع باید یکتا باشند.'],
  // v0.3.0-b — bulk discount + QR surface.
  [
    'discount_target_required',
    'Choose a category or at least one product.',
    'یک دسته‌بندی یا حداقل یک محصول را انتخاب کنید.',
  ],
  ['discount_mode_invalid', 'Choose a valid discount type.', 'نوع تخفیف را درست انتخاب کنید.'],
  [
    'discount_value_invalid',
    'The discount value is out of range.',
    'مقدار تخفیف خارج از محدوده مجاز است.',
  ],
  [
    'qr_unavailable',
    'The QR code could not be created for this link.',
    'ساخت کد QR برای این لینک ممکن نشد.',
  ],
  // v0.3.5-a F1-6 — print document/download ladder (copy already in both base bundles).
  [
    'print_document_orders_required',
    'Select at least one order to build a print file.',
    'برای ساخت فایل چاپی، حداقل یک سفارش انتخاب کنید.',
  ],
  [
    'print_document_too_many_orders',
    'You can print up to 50 orders at a time. Fewer orders are selected.',
    'در هر بار حداکثر ۵۰ سفارش را می‌توانید چاپ کنید؛ تعداد انتخاب‌شده بیشتر است.',
  ],
  [
    'print_document_doc_type_invalid',
    'Choose invoice, shipping label, or both.',
    'نوع سند انتخابی معتبر نیست؛ فاکتور، برچسب پستی یا هر دو را انتخاب کنید.',
  ],
  [
    'print_document_paper_size_invalid',
    'Choose A4 or thermal paper.',
    'قالب کاغذ انتخابی معتبر نیست؛ A4 یا حرارتی را انتخاب کنید.',
  ],
  [
    'print_document_lang_invalid',
    'The selected document language is not supported.',
    'زبان انتخاب‌شده برای سند پشتیبانی نمی‌شود.',
  ],
  [
    'print_document_too_large',
    'The print file is too large. Select fewer orders.',
    'حجم سند چاپی بیش از حد مجاز است؛ سفارش‌های کمتری انتخاب کنید.',
  ],
  [
    'print_document_nothing_to_render',
    'The selected document has nothing to print.',
    'برای نوع سند انتخابی، محتوایی برای چاپ وجود ندارد.',
  ],
  [
    'print_download_not_found',
    'That print file was not found or has expired. Build it again.',
    'این فایل چاپی پیدا نشد یا منقضی شده است؛ آن را دوباره بسازید.',
  ],
  [
    'print_pdf_unavailable',
    'The PDF could not be created right now. Download the HTML file instead.',
    'ساخت فایل PDF در این لحظه ممکن نیست؛ فایل HTML را دانلود کنید.',
  ],
  [
    'print_document_invalid_format',
    'Choose a valid file format: PDF or HTML.',
    'قالب فایل انتخاب‌شده معتبر نیست؛ PDF یا HTML را انتخاب کنید.',
  ],
  // v0.7.0 product variants — the five codes reachable outside the lazy panel,
  // so their copy lives in both base bundles (`errors.*`).
  [
    "variant_required",
    "This product has options - choose one first.",
    "این کالا گزینه دارد؛ ابتدا گزینه را انتخاب کنید.",
  ],
  [
    "variant_stock_managed",
    "This product's stock is managed per variant - set it in the variants section.",
    "موجودی این محصول از تنوع‌ها مدیریت می‌شود؛ آن را از بخش تنوع‌ها تنظیم کنید.",
  ],
  [
    "variant_in_use",
    "This variant is used in an order or a stock movement - you can only deactivate it.",
    "این تنوع در سفارش یا گردش انبار استفاده شده است؛ فقط می‌توانید غیرفعالش کنید.",
  ],
  [
    "last_active_variant",
    "The last active variant cannot be deactivated or deleted - deactivate the product instead.",
    "آخرین تنوع فعال را نمی‌توان غیرفعال یا حذف کرد؛ خود محصول را غیرفعال کنید.",
  ],
  [
    "variant_limit_exceeded",
    "This product has reached the limit of 100 variants.",
    "این محصول به سقف ۱۰۰ تنوع رسیده است.",
  ],
  // v0.8.0 RBAC — the four codes the new staff surfaces can render. The invitation
  // token ladder stays out on purpose: `/invite/:token` owns its copy in the lazy
  // `staff.invite.*` overlay, exactly like the print documents own theirs.
  [
    "permission_denied",
    "You do not have permission to view or change this section.",
    "شما اجازهٔ دیدن یا تغییر این بخش را ندارید.",
  ],
  [
    "not_a_tenant_member",
    "You are not a member of this shop, so this section is closed to you.",
    "شما عضو این فروشگاه نیستید؛ دسترسی شما به این بخش بسته است.",
  ],
  [
    "cannot_modify_owner",
    "The shop owner's access cannot be changed.",
    "دسترسی مالک فروشگاه قابل تغییر نیست.",
  ],
  [
    "invitation_limit_reached",
    "This shop has reached its open-invitation limit; revoke one of the invitations first.",
    "ظرفیت دعوت\u200cهای باز فروشگاه پر شده است؛ ابتدا یکی از دعوت\u200cها را لغو کنید.",
  ],
  [
    'staff_access_expired',
    'Your access to this shop has expired. Ask the shop owner to extend it or choose another shop.',
    'دسترسی شما به این فروشگاه منقضی شده است. از مالک فروشگاه بخواهید دسترسی را تمدید کند یا فروشگاه دیگری انتخاب کنید.',
  ],
  ['global_category_not_found', 'That category no longer exists.', 'این دسته‌بندی دیگر وجود ندارد.'],
  ['global_category_not_selectable', 'Choose a final category (a leaf) for this product.', 'برای این محصول یک دسته‌بندی نهایی (برگ) انتخاب کنید.'],
  ['invalid_global_category_id', 'That category reference is not valid.', 'شناسهٔ دسته‌بندی معتبر نیست.'],
  ['custom_value_not_allowed', 'This field only accepts one of the listed options.', 'این فیلد فقط یکی از گزینه‌های فهرست را می‌پذیرد.'],
  ['custom_value_too_long', 'The custom value is too long (200 characters max).', 'مقدار دلخواه بیش از حد بلند است (حداکثر ۲۰۰ نویسه).'],
  ['custom_value_empty', 'Enter a value for the custom option.', 'برای گزینهٔ دلخواه مقداری وارد کنید.'],
  ['custom_value_on_non_select', 'A custom value is only allowed for option fields.', 'مقدار دلخواه فقط برای فیلدهای گزینه‌ای مجاز است.'],
  ['structured_value_ambiguous', 'Choose either an option or a custom value, not both.', 'یا یکی از گزینه‌ها یا مقدار دلخواه را وارد کنید، نه هر دو.'],
  ['structured_value_missing', 'This attribute needs a value.', 'این ویژگی نیاز به مقدار دارد.'],
  ['custom_specs_not_allowed', 'This category does not accept additional specifications.', 'این دسته‌بندی مشخصات تکمیلی نمی‌پذیرد.'],
  ['custom_specs_too_many', 'At most 20 additional specifications are allowed.', 'حداکثر ۲۰ مشخصهٔ تکمیلی مجاز است.'],
  ['custom_spec_title_invalid', 'Each specification needs a title of up to 80 characters.', 'هر مشخصه باید عنوانی تا ۸۰ نویسه داشته باشد.'],
  ['custom_spec_value_invalid', 'Each specification needs a value of up to 500 characters.', 'هر مشخصه باید مقداری تا ۵۰۰ نویسه داشته باشد.'],
  ['duplicate_custom_spec_title', 'Two additional specifications share the same title.', 'دو مشخصهٔ تکمیلی عنوان یکسان دارند.'],
  ['discount_target_conflict', 'Choose either a category or products, not both.', 'یا دسته‌بندی یا محصولات را انتخاب کنید، نه هر دو.'],
  ['discount_category_empty', 'This category has no products, so discounts cannot be applied to it.', 'این دسته‌بندی محصولی ندارد؛ نمی‌توان به آن تخفیف داد.'],
  ['global_category_required', 'Choose a category for this product.', 'برای این محصول یک دسته‌بندی انتخاب کنید.'],
];

describe('problemMessage — allow-listed codes only', () => {
  it('covers every allow-listed code exactly once, and nothing else', () => {
    const tableCodes = ALLOWED.map(([code]) => code).sort();
    const allowListCodes = Object.keys(PROBLEM_CODE_KEYS).sort();
    expect(tableCodes).toEqual(allowListCodes);
    expect(new Set(tableCodes).size).toBe(tableCodes.length);
  });

  it('has an errors.<code> entry in both locales for every domain code and pins the currency-wizard exception', () => {
    // This existing wizard message is deliberately shared, not an errors.* alias.
    // Pin the sole exception so a new missing domain translation cannot hide here.
    const { currency_change_failed: wizardKey, ...domainCodes } = PROBLEM_CODE_KEYS;
    expect(wizardKey).toBe('merchant.currencyWizard.serverFailed');
    expect(en.merchant.currencyWizard.serverFailed).toBeTruthy();
    expect(fa.merchant.currencyWizard.serverFailed).toBeTruthy();
    for (const [code, key] of Object.entries(domainCodes)) {
      expect(key).toBe(`errors.${code}`);
    }
    const expectedErrors = Object.keys(domainCodes).sort();
    // Every code except the ten print-document ones resolves from the base bundle alone:
    // no pre-existing error copy is allowed to depend on a lazy chunk, or a surface that
    // never loads that chunk prints a raw key path.
    const baseOnly = expectedErrors.filter((code) => !LAZY_PRINT_CODES.includes(code));
    expect(shippedErrorCodes('en.json')).toEqual(baseOnly);
    expect(shippedErrorCodes('fa.json')).toEqual(baseOnly);
    // The eight print-document codes are the wave's one deliberate exception: their only
    // renderer is the lazy `OrderPrintDialog`, so they ship in `locales/v035a.*.json`
    // (the entry-ceiling fix) and resolve the moment that dialog loads.
    expect(LAZY_PRINT_CODES.slice().sort()).toEqual(expectedErrors.filter((code) => !baseOnly.includes(code)));
    expect(shippedErrorCodes('v035a.en.json')).toEqual(LAZY_PRINT_CODES.slice().sort());
    expect(shippedErrorCodes('v035a.fa.json')).toEqual(LAZY_PRINT_CODES.slice().sort());
  });

  it.each(ALLOWED)('%s renders its localized copy in both locales', async (code, enCopy, faCopy) => {
    await i18n.changeLanguage('en');
    expect(problemMessage({ code, detail: RAW_DETAIL }, t)).toBe(enCopy);
    await i18n.changeLanguage('fa');
    expect(problemMessage({ code, detail: RAW_DETAIL }, t)).toBe(faCopy);
    // A code never resolves to the generic sentence or to raw diagnostics.
    expect(problemMessage({ code, detail: RAW_DETAIL }, t)).not.toBe(t('app.errorGeneric'));
  });

  it('falls back to the localized generic string for an unmapped code', async () => {
    await i18n.changeLanguage('fa');
    expect(problemMessage({ code: 'some_unmapped_code', detail: RAW_DETAIL }, t)).toBe(
      t('app.errorGeneric'),
    );
    expect(problemMessage({ detail: RAW_DETAIL, title: 'Raw title' }, t)).toBe(t('app.errorGeneric'));
    expect(problemMessage(null, t)).toBe(t('app.errorGeneric'));
  });

  it('honours a caller-supplied fallback key', async () => {
    await i18n.changeLanguage('en');
    expect(problemMessage({ code: 'unmapped' }, t, 'app.errorTitle')).toBe('Something went wrong');
  });
});

describe('the rendered surface shows localized copy, never the raw detail', () => {
  beforeEach(async () => {
    postMock.mockReset();
    postMock.mockResolvedValue({ error: { code: 'slug_taken', detail: RAW_DETAIL } });
    await i18n.changeLanguage('en');
    setAppLanguage('en');
  });

  it('renders errors.slug_taken in the sheet and keeps the detail in data-error-detail', async () => {
    const user = userEvent.setup();
    render(
      <AppProviders telegram={browserTelegramEnv}>
        <ShippingMethodModal tenantKey="noor-gallery" currency="IRT" editing={null} onClose={() => {}} />
      </AppProviders>,
    );

    await user.type(await screen.findByLabelText('Method name'), 'Courier');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    const banner = await screen.findByText('That address is already in use.');
    expect(document.body.textContent ?? '').not.toContain(RAW_DETAIL);
    expect(document.body.textContent ?? '').not.toContain('slug x');
    // Diagnostics stay available, just not as visible text.
    expect(banner).toHaveAttribute('data-error-detail', RAW_DETAIL);
  });
});
