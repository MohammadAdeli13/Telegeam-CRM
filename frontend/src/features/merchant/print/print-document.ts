import {
  formatDate,
  formatNumber,
  formatOrderCode,
  formatOrderMoney,
  toNumber,
} from '@/shared/lib/format';
import type { components } from '@/types/api';

export type PrintShop = components['schemas']['PrintShopDto'];
export type PrintOrder = components['schemas']['PrintOrderDto'];
export type PrintOrderItem = components['schemas']['PrintOrderItemDto'];

/** v0.3.0-c §3.3 — one of the three document sets the preview offers. */
export type PrintDocType = 'invoice' | 'label' | 'both';
/** `a4` = a full invoice sheet, `thermal` = the 80 mm shipping-label roll. */
export type PrintPaper = 'a4' | 'thermal';

/**
 * Resolved print colours. In the app these are read from the `--print-*` rows in
 * `styles/tokens.css` (the only place a colour literal may live); inside the
 * generated document they must be concrete values, because the standalone HTML
 * carries no stylesheet link and no script.
 */
export interface PrintPalette {
  paper: string;
  ink: string;
  muted: string;
  border: string;
}

/**
 * Every visible string of the document, already translated by the caller, so the
 * builder stays a pure function of data + labels (no i18n instance, no DOM) and a
 * test can assert the exact sections without booting a provider tree.
 */
export interface PrintLabels {
  invoice: string;
  label: string;
  sender: string;
  recipient: string;
  buyer: string;
  address: string;
  phone: string;
  postalCode: string;
  orderNumber: string;
  orderDate: string;
  items: string;
  itemCount: string;
  shippingMethod: string;
  trackingCode: string;
  subtotal: string;
  discount: string;
  couponCode: string;
  shipping: string;
  total: string;
  customerNote: string;
  quantity: string;
  unitPrice: string;
  lineTotal: string;
  product: string;
  empty: string;
  /**
   * §5.3 — additive optional overrides. When absent, the document keeps the exact
   * strings the existing callers/tests already assert (`subtotal`, and the shipping
   * amount as money), so nothing that builds a `PrintLabels` has to change.
   */
  subtotalGoods?: string;
  free?: string;
}

export interface PrintDocumentInput {
  shop: PrintShop;
  orders: PrintOrder[];
  docType: PrintDocType;
  paper: PrintPaper;
  language: string;
  /** The shop's currency: `formatOrderMoney` converts a legacy snapshot into it. */
  shopCurrency: string;
  labels: PrintLabels;
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/**
 * Every interpolated value is escaped. Product titles, addresses and merchant
 * notes are user text, and the result is injected into an iframe / written to a
 * downloaded file, so a stray `<` must never become markup.
 */
export function escapeHtml(value: string | null | undefined): string {
  return (value ?? '').replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

/** A palette value reaches a `<style>` block, so it may not close a declaration. */
function cssValue(value: string): string {
  return value.replace(/[;{}<>]/g, '').trim();
}

/** An LTR-isolated run: order numbers, phones, postal and tracking codes. */
const ltr = (value: string): string => `<bdi dir="ltr">${escapeHtml(value)}</bdi>`;

const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/**
 * §5.3 — on the `fa` sheet the phone (and any other numeric run on paper) prints with
 * Persian digits, matching the on-screen preview and what the rest of the product
 * shows. `format.ts` owns number formatting but is not ours to edit, so the
 * digit-shape step lives here, next to the document that needs it.
 */
function phoneDigits(value: string, language: string): string {
  if (!language.startsWith('fa')) {
    return value;
  }
  return value.replace(/[0-9]/g, (digit) => PERSIAN_DIGITS[Number(digit)] ?? digit);
}

/** A phone number: Persian digits in `fa`, always LTR-isolated so it never mirrors. */
const phone = (value: string, language: string): string => ltr(phoneDigits(value, language));

function money(amount: number | string, order: PrintOrder, input: PrintDocumentInput): string {
  return escapeHtml(
    formatOrderMoney(amount, order.currency, input.shopCurrency, input.language),
  );
}

function labelValue(labels: PrintLabels, key: keyof PrintLabels): string {
  return escapeHtml(labels[key] ?? '');
}

/**
 * §5.3 — «رایگان» for a zero shipping charge instead of «۰ تومان», but only when the
 * caller supplies the word: existing callers keep the money string they assert today.
 */
function shippingAmountLabel(order: PrintOrder, input: PrintDocumentInput): string {
  if (input.labels.free && toNumber(order.shippingAmount) === 0) {
    return escapeHtml(input.labels.free);
  }
  return money(order.shippingAmount, order, input);
}

function metaRow(label: string, value: string): string {
  return `<div class="meta-row"><span class="meta-label">${escapeHtml(label)}</span><span class="meta-value">${value}</span></div>`;
}

function invoiceDocument(order: PrintOrder, input: PrintDocumentInput): string {
  const { shop, labels } = input;
  const code = formatOrderCode(order.orderId, order.orderNumber, input.language);
  const buyer = order.customerName ?? order.recipientName ?? '';
  const address = [order.shippingProvince, order.shippingCity, order.shippingAddress]
    .filter((part): part is string => Boolean(part))
    .join(' · ');
  const discount = toNumber(order.discountAmount);
  const itemCount = order.items.reduce((sum, item) => sum + toNumber(item.quantity), 0);

  const itemRows = order.items
    .map(
      (item) => `<tr>
        <td class="col-title">${escapeHtml(item.productTitle)}</td>
        <td class="col-num">${escapeHtml(formatNumber(toNumber(item.quantity), input.language, { useGrouping: false }))}</td>
        <td class="col-num">${money(item.unitPrice, order, input)}</td>
        <td class="col-num">${money(item.lineTotal, order, input)}</td>
      </tr>`,
    )
    .join('');

  return `<section class="doc" aria-label="${labelValue(labels, 'invoice')}">
    <header class="doc-head">
      <div class="brand">
        ${shop.logoUrl ? `<img class="logo" src="${escapeHtml(shop.logoUrl)}" alt="" />` : ''}
        <div class="brand-text">
          <p class="shop-name">${escapeHtml(shop.name)}</p>
          ${shop.phone ? `<p class="shop-line">${labelValue(labels, 'phone')}: ${phone(shop.phone, input.language)}</p>` : ''}
          ${shop.address ? `<p class="shop-line">${escapeHtml(shop.address)}</p>` : ''}
        </div>
      </div>
      <div class="doc-meta">
        ${metaRow(labels.orderNumber, ltr(`#${code}`))}
        ${metaRow(labels.orderDate, `<span class="tabular">${escapeHtml(formatDate(order.placedAtUtc, input.language))}</span>`)}
        ${metaRow(labels.itemCount, `<span class="tabular">${escapeHtml(formatNumber(itemCount, input.language))}</span>`)}
      </div>
    </header>

    <section class="party" aria-label="${labelValue(labels, 'buyer')}">
      <p class="party-title">${labelValue(labels, 'buyer')}</p>
      <p class="party-name">${escapeHtml(buyer)}</p>
      ${order.recipientPhone ? `<p class="party-line">${labelValue(labels, 'phone')}: ${phone(order.recipientPhone, input.language)}</p>` : ''}
      ${address ? `<p class="party-line">${labelValue(labels, 'address')}: ${escapeHtml(address)}</p>` : ''}
      ${order.shippingPostalCode ? `<p class="party-line">${labelValue(labels, 'postalCode')}: ${ltr(order.shippingPostalCode)}</p>` : ''}
    </section>

    <table class="items">
      <thead>
        <tr>
          <th scope="col" class="col-title">${labelValue(labels, 'product')}</th>
          <th scope="col" class="col-num">${labelValue(labels, 'quantity')}</th>
          <th scope="col" class="col-num">${labelValue(labels, 'unitPrice')}</th>
          <th scope="col" class="col-num">${labelValue(labels, 'lineTotal')}</th>
        </tr>
      </thead>
      <tbody>${itemRows}</tbody>
    </table>

    <div class="totals">
      <div class="total-row"><span>${escapeHtml(labels.subtotalGoods ?? labels.subtotal)}</span><span class="tabular">${money(order.subtotalAmount, order, input)}</span></div>
      ${
        discount > 0
          ? `<div class="total-row"><span>${labelValue(labels, 'discount')}${
              order.couponCode ? ` · ${labelValue(labels, 'couponCode')}: ${ltr(order.couponCode)}` : ''
            }</span><span class="tabular">−${money(discount, order, input)}</span></div>`
          : ''
      }
      <div class="total-row"><span>${labelValue(labels, 'shipping')}</span><span class="tabular">${shippingAmountLabel(order, input)}</span></div>
      <div class="total-row total-row-final"><span>${labelValue(labels, 'total')}</span><span class="tabular">${money(order.totalAmount, order, input)}</span></div>
    </div>

    ${
      order.customerNote
        ? `<p class="note"><span class="note-title">${labelValue(labels, 'customerNote')}:</span> ${escapeHtml(order.customerNote)}</p>`
        : ''
    }
  </section>`;
}

function labelDocument(order: PrintOrder, input: PrintDocumentInput): string {
  const { shop, labels } = input;
  const code = formatOrderCode(order.orderId, order.orderNumber, input.language);
  const recipient = order.recipientName ?? order.customerName ?? '';
  const itemCount = order.items.reduce((sum, item) => sum + toNumber(item.quantity), 0);

  return `<section class="doc doc-label" aria-label="${labelValue(labels, 'label')}">
    <div class="box">
      <p class="box-title">${labelValue(labels, 'sender')}</p>
      <p class="box-name">${escapeHtml(shop.name)}</p>
      ${shop.address ? `<p class="box-line">${escapeHtml(shop.address)}</p>` : ''}
      ${shop.phone ? `<p class="box-line">${labelValue(labels, 'phone')}: ${phone(shop.phone, input.language)}</p>` : ''}
    </div>

    <div class="box box-recipient">
      <p class="box-title">${labelValue(labels, 'recipient')}</p>
      <p class="box-name">${escapeHtml(recipient)}</p>
      ${
        order.shippingProvince || order.shippingCity
          ? `<p class="box-line">${escapeHtml(
              [order.shippingProvince, order.shippingCity].filter(Boolean).join(' · '),
            )}</p>`
          : ''
      }
      ${order.shippingAddress ? `<p class="box-line">${escapeHtml(order.shippingAddress)}</p>` : ''}
      ${
        order.shippingPostalCode
          ? `<p class="postal-title">${labelValue(labels, 'postalCode')}</p>
             <p class="postal">${ltr(order.shippingPostalCode)}</p>`
          : ''
      }
      ${order.recipientPhone ? `<p class="box-line">${labelValue(labels, 'phone')}: ${phone(order.recipientPhone, input.language)}</p>` : ''}
    </div>

    <dl class="label-meta">
      <div><dt>${labelValue(labels, 'orderNumber')}</dt><dd class="code">${ltr(`#${code}`)}</dd></div>
      ${
        order.shippingMethodName
          ? `<div><dt>${labelValue(labels, 'shippingMethod')}</dt><dd>${escapeHtml(order.shippingMethodName)}</dd></div>`
          : ''
      }
      <div><dt>${labelValue(labels, 'itemCount')}</dt><dd class="tabular">${escapeHtml(formatNumber(itemCount, input.language))}</dd></div>
      ${
        order.trackingCode
          ? `<div><dt>${labelValue(labels, 'trackingCode')}</dt><dd>${ltr(order.trackingCode)}</dd></div>`
          : ''
      }
    </dl>
  </section>`;
}

/**
 * The stylesheet of the printed sheet. Sizes are physical (`mm`), colour comes
 * only from the four `--paper*` rows injected below, and multi-order batches break
 * to a new page per document (`break-before`), which is also what a thermal roll
 * needs: one label per cut.
 */
function documentStyle(): string {
  return `
    *{box-sizing:border-box}
    html{color-scheme:light}
    body{margin:0;background:var(--paper);color:var(--ink);font-family:Vazirmatn,"Segoe UI",Tahoma,sans-serif;font-size:12px;line-height:1.55}
    .doc{padding:0 0 10mm}
    .doc + .doc{break-before:page}
    .tabular{font-variant-numeric:tabular-nums}
    .code{font-variant-numeric:tabular-nums;font-weight:700}
    .doc-head{display:flex;justify-content:space-between;gap:8mm;border-bottom:1px solid var(--border);padding-bottom:4mm}
    .brand{display:flex;gap:3mm;align-items:flex-start;min-width:0}
    .logo{width:14mm;height:14mm;object-fit:contain}
    .shop-name{margin:0;font-size:15px;font-weight:700}
    .shop-line{margin:1mm 0 0;color:var(--muted);font-size:10.5px}
    .doc-meta{min-width:44mm;text-align:end}
    .meta-row{display:flex;justify-content:space-between;gap:3mm;margin:0 0 1mm}
    .meta-label{color:var(--muted)}
    .meta-value{font-weight:600}
    .party{margin-top:4mm}
    .party-title,.box-title,.postal-title{margin:0;color:var(--muted);font-size:10px;letter-spacing:.04em;text-transform:uppercase}
    .party-name,.box-name{margin:1mm 0 0;font-size:13px;font-weight:700}
    .party-line,.box-line{margin:1mm 0 0}
    .items{width:100%;border-collapse:collapse;margin-top:5mm}
    .items th{background:transparent;border-bottom:1px solid var(--border);padding:2mm 1.5mm;color:var(--muted);font-size:10px;text-align:start;font-weight:600}
    .items td{border-bottom:1px solid var(--border);padding:2mm 1.5mm;text-align:start}
    .col-title{width:52%}
    .col-num{text-align:end;font-variant-numeric:tabular-nums;white-space:nowrap}
    .totals{margin-top:4mm;display:flex;flex-direction:column;gap:1.5mm}
    .total-row{display:flex;justify-content:space-between;gap:4mm}
    .total-row-final{border-top:1px solid var(--border);padding-top:2mm;font-size:14px;font-weight:700}
    .note{margin-top:4mm;padding:2mm 3mm;border:1px solid var(--border);border-radius:2mm}
    .note-title{color:var(--muted)}
    .doc-label{display:flex;flex-direction:column;gap:3mm}
    .box{border:1px solid var(--ink);border-radius:2mm;padding:3mm}
    .box-recipient{border-width:2px}
    .postal{display:block;margin:0;font-size:20px;font-weight:700;letter-spacing:.12em}
    .label-meta{display:grid;grid-template-columns:1fr 1fr;gap:2mm 4mm;margin:0}
    .label-meta dt{color:var(--muted);font-size:10px}
    .label-meta dd{margin:0;font-weight:600}
    @media print{
      body{background:var(--paper)}
      .doc{padding:0}
    }
  `.trim();
}

/** `@page` is the only place the paper size is declared; thermal gets a roll. */
function pageStyle(paper: PrintPaper): string {
  // §5.3 — the sheet is sized physically for paper, which is wider than a 375 px
  // phone viewport, so the on-screen preview used to clip at the left/right edge.
  // The `screen` block caps the sheet at the viewport and adds the missing inner
  // padding; `print` output keeps the exact physical geometry declared below.
  return paper === 'thermal'
    ? '@page{size:80mm auto;margin:3mm}body{width:74mm}@media screen{body{width:auto;max-width:74mm;margin:0 auto;padding:4mm;overflow-wrap:anywhere}}'
    : '@page{size:A4;margin:10mm}body{max-width:190mm;margin:0 auto}@media screen{body{max-width:none;padding:4mm;overflow-wrap:anywhere}}';
}

/**
 * One standalone HTML page holding every document of the batch.
 *
 * No external asset, no `<script>`: only the logo URL (absolute, served by the
 * API) and an inline `<style>`, so the same string is valid in an iframe, in a
 * hidden print frame and as a downloaded file inside the Telegram WebView.
 */
export function buildPrintDocument(input: PrintDocumentInput, palette: PrintPalette): string {
  const rtl = input.language.startsWith('fa');
  const documents = input.orders.flatMap((order) => {
    const invoice = input.docType === 'invoice' || input.docType === 'both';
    const label = input.docType === 'label' || input.docType === 'both';
    return [
      ...(invoice ? [invoiceDocument(order, input)] : []),
      ...(label ? [labelDocument(order, input)] : []),
    ];
  });

  const body =
    documents.length > 0
      ? documents.join('\n')
      : `<p class="note">${escapeHtml(input.labels.empty)}</p>`;

  // §5.3 — the sheet is titled for what it actually is: a label-only batch used to
  // carry the invoice title in the print header / browser chrome.
  const title = input.docType === 'label' ? input.labels.label : input.labels.invoice;

  return `<!doctype html>
<html lang="${rtl ? 'fa' : 'en'}" dir="${rtl ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
:root{--paper:${cssValue(palette.paper)};--ink:${cssValue(palette.ink)};--muted:${cssValue(palette.muted)};--border:${cssValue(palette.border)}}
${pageStyle(input.paper)}
${documentStyle()}
</style>
</head>
<body>
${body}
</body>
</html>`;
}

/** The downloadable file name: one stable name per document set + date. */
export function printFileName(docType: PrintDocType, language: string, stamp: Date): string {
  const isoDate = Number.isNaN(stamp.getTime())
    ? ''
    : `${stamp.getFullYear()}-${String(stamp.getMonth() + 1).padStart(2, '0')}-${String(
        stamp.getDate(),
      ).padStart(2, '0')}`;
  const locale = language.startsWith('fa') ? 'fa' : 'en';
  return `${docType}-print-${isoDate || 'draft'}-${locale}.html`;
}
