using System.Globalization;
using System.Text;

namespace TelegramCrm.Application.Orders;

/// <summary>
/// Renders a standalone, self-contained HTML print document from <see cref="OrderPrintDataDto"/>
/// (ADR-0015 §2.1). The layout is a faithful port of the merchant app's
/// <c>frontend/src/features/merchant/print/print-document.ts</c>, but the markup is produced here, on
/// the server, from data the server already tenant-scoped — the client sends ids, never HTML.
/// </summary>
/// <remarks>
/// <para>
/// Every value is HTML-escaped before interpolation, so a product title or a customer note containing
/// <c>&lt;script&gt;</c> stays text. The document carries no external references except the shop logo, no
/// JavaScript beyond the inline <c>window.print()</c> button, and a strict CSP is attached when it is
/// served (see <c>PublicEndpoints</c>).
/// </para>
/// <para>
/// Output is deterministic for a given input: no timestamps, no random ids, invariant formatting — which
/// is what makes the committed golden fixture meaningful.
/// </para>
/// </remarks>
public static class OrderPrintDocumentRenderer
{
    /// <summary>Tehran is a fixed +03:30 offset since 2022 (Iran abolished DST); dates are printed in it.</summary>
    private static readonly TimeSpan _iranOffset = TimeSpan.FromMinutes(210);

    private static readonly string[] _persianMonths =
    [
        "فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور",
        "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند",
    ];

    private static readonly string[] _englishMonths =
    [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];

    /// <summary>
    /// Renders the document. <paramref name="docType"/>, <paramref name="paperSize"/> and
    /// <paramref name="lang"/> must already be validated and normalised by the caller
    /// (<see cref="PrintDocumentValidator"/>); unknown values fall back to the invoice / A4 / Persian layout.
    /// </summary>
    public static string Render(OrderPrintDataDto data, string docType, string paperSize, string lang)
    {
        var normalizedDocType = NormalizeDocType(docType);
        var normalizedPaper = NormalizePaper(paperSize);
        var isPersian = !string.Equals(lang, PrintDocumentOptions.LangEn, StringComparison.OrdinalIgnoreCase);
        var labels = isPersian ? PrintDocumentLabels.Persian : PrintDocumentLabels.English;
        var direction = isPersian ? "rtl" : "ltr";

        var html = new StringBuilder(1024 * 8);
        html.Append("<!doctype html>\n");
        html.Append("<html lang=\"").Append(isPersian ? "fa" : "en")
            .Append("\" dir=\"").Append(direction).Append("\">\n<head>\n");
        html.Append("<meta charset=\"utf-8\">\n");
        html.Append("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n");
        html.Append("<title>").Append(Escape(DocumentTitle(data, normalizedDocType, labels))).Append("</title>\n");
        html.Append("<style>\n").Append(Styles(normalizedPaper, isPersian)).Append("</style>\n</head>\n<body>\n");

        html.Append("<div class=\"print-bar\" dir=\"ltr\">")
            .Append("<button type=\"button\" onclick=\"window.print()\">")
            .Append(Escape(labels.Print))
            .Append("</button></div>\n");

        foreach (var order in data.Orders)
        {
            html.Append("<section class=\"doc\">\n");

            if (normalizedDocType is PrintDocumentOptions.DocTypeInvoice or PrintDocumentOptions.DocTypeBoth)
            {
                AppendInvoice(html, data.Shop, order, labels, isPersian);
            }

            if (normalizedDocType is PrintDocumentOptions.DocTypeLabel or PrintDocumentOptions.DocTypeBoth)
            {
                AppendLabel(html, data.Shop, order, labels, isPersian);
            }

            html.Append("</section>\n");
        }

        html.Append("</body>\n</html>\n");
        return html.ToString();
    }

    private static string DocumentTitle(OrderPrintDataDto data, string docType, PrintDocumentLabels labels)
    {
        var documentType = docType == PrintDocumentOptions.DocTypeLabel ? labels.ShippingLabel : labels.Invoice;
        var first = data.Orders.Count > 0 ? $" #{data.Orders[0].OrderNumber.ToString(CultureInfo.InvariantCulture)}" : string.Empty;
        return $"{data.Shop.Name} — {documentType}{first}";
    }

    private static void AppendInvoice(
        StringBuilder html,
        PrintShopDto shop,
        PrintOrderDto order,
        PrintDocumentLabels labels,
        bool isPersian)
    {
        html.Append("<article class=\"invoice\">\n");
        AppendInvoiceHeader(html, shop, order, labels, isPersian);

        html.Append("<div class=\"parties\">\n");
        AppendParty(html, labels.Seller, shop.Name, shop.Phone, shop.Address, null);
        AppendParty(html, labels.Buyer, order.CustomerName, null, null, null);
        AppendParty(
            html,
            labels.Recipient,
            order.RecipientName,
            order.RecipientPhone,
            string.Join("، ", new[] { order.ShippingProvince, order.ShippingCity, order.ShippingAddress }
                .Where(part => !string.IsNullOrWhiteSpace(part))),
            order.ShippingPostalCode is { Length: > 0 } postal ? $"{labels.PostalCode} {postal}" : null);
        html.Append("</div>\n");

        html.Append("<table class=\"items\">\n<thead><tr>")
            .Append("<th>#</th>")
            .Append("<th>").Append(Escape(labels.Product)).Append("</th>")
            .Append("<th class=\"num\">").Append(Escape(labels.Quantity)).Append("</th>")
            .Append("<th class=\"num\">").Append(Escape(labels.UnitPrice)).Append("</th>")
            .Append("<th class=\"num\">").Append(Escape(labels.LineTotal)).Append("</th>")
            .Append("</tr></thead>\n<tbody>\n");

        var index = 1;
        foreach (var item in order.Items)
        {
            html.Append("<tr><td>").Append(index.ToString(CultureInfo.InvariantCulture)).Append("</td>")
                .Append("<td>").Append(Escape(item.ProductTitle)).Append("</td>")
                .Append("<td class=\"num\">")
                .Append(FormatNumber(item.Quantity, isPersian)).Append("</td>")
                .Append("<td class=\"num\">").Append(FormatMoney(item.UnitPrice, order.Currency, isPersian)).Append("</td>")
                .Append("<td class=\"num\">").Append(FormatMoney(item.LineTotal, order.Currency, isPersian)).Append("</td>")
                .Append("</tr>\n");
            index++;
        }

        html.Append("</tbody>\n</table>\n");

        html.Append("<div class=\"totals\">\n");
        AppendTotalRow(html, labels.Subtotal, FormatMoney(order.SubtotalAmount, order.Currency, isPersian), false);

        if (order.DiscountAmount > 0)
        {
            var caption = order.CouponCode is { Length: > 0 } code
                ? $"{labels.Discount} ({code})"
                : labels.Discount;
            AppendTotalRow(html, caption, FormatMoney(order.DiscountAmount, order.Currency, isPersian), false);
        }

        AppendTotalRow(html, labels.Shipping, FormatMoney(order.ShippingAmount, order.Currency, isPersian), false);
        AppendTotalRow(html, labels.Total, FormatMoney(order.TotalAmount, order.Currency, isPersian), true);
        html.Append("</div>\n");

        if (order.CustomerNote is { Length: > 0 } note)
        {
            html.Append("<p class=\"note\"><b>").Append(Escape(labels.CustomerNote)).Append(":</b> ")
                .Append(Escape(note)).Append("</p>\n");
        }

        html.Append("</article>\n");
    }

    private static void AppendInvoiceHeader(
        StringBuilder html,
        PrintShopDto shop,
        PrintOrderDto order,
        PrintDocumentLabels labels,
        bool isPersian)
    {
        html.Append("<header class=\"inv-head\">\n<div class=\"brand\">\n");

        if (!string.IsNullOrWhiteSpace(shop.LogoUrl))
        {
            html.Append("<img class=\"logo\" src=\"").Append(Escape(shop.LogoUrl!)).Append("\" alt=\"\">\n");
        }

        html.Append("<div><div class=\"shop-name\">").Append(Escape(shop.Name)).Append("</div>\n");
        html.Append("<div class=\"doc-kind\">").Append(Escape(labels.Invoice)).Append("</div></div>\n</div>\n");

        html.Append("<div class=\"meta\">");
        html.Append("<div><b>").Append(Escape(labels.OrderNumber)).Append(":</b> <span class=\"mono\">#")
            .Append(FormatNumber(order.OrderNumber, isPersian)).Append("</span></div>");
        html.Append("<div><b>").Append(Escape(labels.OrderDate)).Append(":</b> ")
            .Append(Escape(FormatDate(order.PlacedAtUtc, isPersian))).Append("</div>");
        html.Append("<div><b>").Append(Escape(labels.PaymentMethod)).Append(":</b> ")
            .Append(Escape(order.PaymentMethod)).Append("</div>");
        html.Append("<div><b>").Append(Escape(labels.PaymentStatus)).Append(":</b> ")
            .Append(Escape(order.PaymentStatus)).Append("</div>");
        html.Append("</div>\n</header>\n");
    }

    private static void AppendParty(
        StringBuilder html,
        string title,
        string? name,
        string? phone,
        string? address,
        string? extra)
    {
        html.Append("<div class=\"party\"><h3>").Append(Escape(title)).Append("</h3>");

        if (!string.IsNullOrWhiteSpace(name))
        {
            html.Append("<div class=\"p-name\">").Append(Escape(name)).Append("</div>");
        }

        if (!string.IsNullOrWhiteSpace(phone))
        {
            html.Append("<div class=\"mono\"><bdi>").Append(Escape(phone)).Append("</bdi></div>");
        }

        if (!string.IsNullOrWhiteSpace(address))
        {
            html.Append("<div>").Append(Escape(address)).Append("</div>");
        }

        if (!string.IsNullOrWhiteSpace(extra))
        {
            html.Append("<div>").Append(Escape(extra)).Append("</div>");
        }

        html.Append("</div>\n");
    }

    private static void AppendTotalRow(StringBuilder html, string caption, string value, bool isGrand)
    {
        html.Append("<div class=\"row");
        if (isGrand)
        {
            html.Append(" grand");
        }

        html.Append("\"><span>").Append(Escape(caption)).Append("</span><span>").Append(value).Append("</span></div>\n");
    }

    private static void AppendLabel(
        StringBuilder html,
        PrintShopDto shop,
        PrintOrderDto order,
        PrintDocumentLabels labels,
        bool isPersian)
    {
        html.Append("<article class=\"label\">\n");
        html.Append("<header class=\"lbl-head\">")
            .Append("<span>").Append(Escape(labels.ShippingLabel)).Append("</span>")
            .Append("<span class=\"mono\">#").Append(FormatNumber(order.OrderNumber, isPersian)).Append("</span>")
            .Append("</header>\n");

        html.Append("<div class=\"lbl-body\">\n");
        AppendLabelBlock(html, labels.From, shop.Name, shop.Phone, shop.Address);
        AppendLabelBlock(
            html,
            labels.To,
            order.RecipientName ?? order.CustomerName,
            order.RecipientPhone,
            string.Join("، ", new[] { order.ShippingProvince, order.ShippingCity, order.ShippingAddress }
                .Where(part => !string.IsNullOrWhiteSpace(part))));
        html.Append("</div>\n");

        html.Append("<footer class=\"lbl-foot\">");
        if (order.ShippingPostalCode is { Length: > 0 } postal)
        {
            html.Append("<span><b>").Append(Escape(labels.PostalCode)).Append(":</b> <bdi>")
                .Append(Escape(postal)).Append("</bdi></span>");
        }

        if (order.TrackingCode is { Length: > 0 } tracking)
        {
            html.Append("<span><b>").Append(Escape(labels.TrackingCode)).Append(":</b> <bdi>")
                .Append(Escape(tracking)).Append("</bdi></span>");
        }

        if (order.ShippingMethodName is { Length: > 0 } method)
        {
            html.Append("<span><b>").Append(Escape(labels.ShippingMethod)).Append(":</b> ")
                .Append(Escape(method)).Append("</span>");
        }

        html.Append("</footer>\n</article>\n");
    }

    private static void AppendLabelBlock(StringBuilder html, string title, string? name, string? phone, string? address)
    {
        html.Append("<div class=\"lbl-block\"><h4>").Append(Escape(title)).Append("</h4>\n");
        html.Append("<div class=\"lbl-name\">").Append(Escape(name ?? "—")).Append("</div>\n");

        if (!string.IsNullOrWhiteSpace(phone))
        {
            html.Append("<div class=\"lbl-phone mono\"><bdi>").Append(Escape(phone)).Append("</bdi></div>\n");
        }

        if (!string.IsNullOrWhiteSpace(address))
        {
            html.Append("<div class=\"lbl-addr\">").Append(Escape(address)).Append("</div>\n");
        }

        html.Append("</div>\n");
    }

    private static string Styles(string paper, bool isPersian)
    {
        var fontStack = isPersian
            ? "Vazirmatn, 'Segoe UI', Tahoma, 'Noto Naskh Arabic', system-ui, sans-serif"
            : "'Segoe UI', Tahoma, Arial, system-ui, sans-serif";

        var paperCss = paper == PrintDocumentOptions.PaperThermal
            ? """
                .doc { width: 80mm; margin: 0 auto 8mm; }
                .label { width: 80mm; min-height: 120mm; padding: 4mm; }
                .invoice { padding: 4mm; }
                .invoice .items th, .invoice .items td { padding: 1.2mm 1mm; font-size: 10pt; }
                .lbl-name { font-size: 15pt; font-weight: 700; }
                .lbl-block + .lbl-block { margin-top: 6mm; padding-top: 4mm; border-top: 1px dashed #000; }
                @page { size: 80mm auto; margin: 0; }
              """
            : """
                .doc { width: 190mm; margin: 0 auto 10mm; }
                .label { width: 100mm; min-height: 150mm; padding: 8mm; }
                .invoice { padding: 8mm; }
                .invoice .items th, .invoice .items td { padding: 2mm 2.5mm; font-size: 11pt; }
                .lbl-name { font-size: 18pt; font-weight: 700; }
                .lbl-block + .lbl-block { margin-top: 10mm; padding-top: 6mm; border-top: 1px dashed #000; }
                @page { size: A4; margin: 0; }
              """;

        return $$"""
            *, *::before, *::after { box-sizing: border-box; }

            html, body { margin: 0; padding: 0; }

            body {
                font-family: {{fontStack}};
                color: #111;
                background: #f3f4f6;
                font-size: 11pt;
                line-height: 1.5;
                -webkit-print-color-adjust: exact;
                print-color-adjust: exact;
            }

            .print-bar {
                display: flex;
                justify-content: center;
                padding: 10px;
                background: #fff;
                border-bottom: 1px solid #d1d5db;
            }

            .print-bar button {
                font: inherit;
                font-weight: 600;
                padding: 8px 22px;
                border: 1px solid #111;
                border-radius: 6px;
                background: #111;
                color: #fff;
                cursor: pointer;
            }

            .doc { background: #fff; }

            .invoice, .label { border: 1px solid #d1d5db; }

            .inv-head { display: flex; justify-content: space-between; gap: 10mm; align-items: flex-start; }
            .brand { display: flex; gap: 4mm; align-items: center; }
            .logo { width: 18mm; height: 18mm; object-fit: contain; }
            .shop-name { font-size: 16pt; font-weight: 700; }
            .doc-kind { font-size: 12pt; font-weight: 600; }
            .meta div { margin-bottom: 1mm; }

            .parties { display: flex; gap: 6mm; margin: 6mm 0; flex-wrap: wrap; }
            .party { flex: 1 1 45%; border: 1px solid #e5e7eb; border-radius: 4px; padding: 3mm 4mm; }
            .party h3 { margin: 0 0 1.5mm; font-size: 11pt; }
            .p-name { font-weight: 600; }

            .items { width: 100%; border-collapse: collapse; margin: 3mm 0; }
            .items th { background: #f3f4f6; text-align: start; }
            .items th, .items td { border-bottom: 1px solid #e5e7eb; }
            .items .num { text-align: end; white-space: nowrap; }

            .totals { display: flex; flex-direction: column; gap: 1.5mm; align-items: flex-end; }
            .totals .row { display: flex; gap: 8mm; justify-content: space-between; min-width: 60mm; }
            .totals .grand { border-top: 1px solid #111; padding-top: 1.5mm; font-weight: 700; font-size: 12pt; }

            .note { margin-top: 4mm; border: 1px solid #e5e7eb; border-radius: 4px; padding: 2mm 3mm; }

            .lbl-head { display: flex; justify-content: space-between; font-weight: 700; border-bottom: 1px solid #111; padding-bottom: 2mm; }
            .lbl-name { margin-top: 1mm; }
            .lbl-addr { margin-top: 1mm; }

            .mono { font-family: ui-monospace, 'Courier New', monospace; direction: ltr; unicode-bidi: isolate; }
            bdi { unicode-bidi: isolate; }

            {{paperCss}}

            @media print {
                body { background: #fff; }
                .print-bar { display: none; }
                .invoice, .label { border: 0; }
                .doc { margin: 0; break-after: page; }
                .doc:last-child { break-after: auto; }
            }
            """;
    }

    private static string NormalizeDocType(string? docType) => docType?.ToLowerInvariant() switch
    {
        PrintDocumentOptions.DocTypeLabel => PrintDocumentOptions.DocTypeLabel,
        PrintDocumentOptions.DocTypeBoth => PrintDocumentOptions.DocTypeBoth,
        _ => PrintDocumentOptions.DocTypeInvoice,
    };

    private static string NormalizePaper(string? paperSize) =>
        string.Equals(paperSize, PrintDocumentOptions.PaperThermal, StringComparison.OrdinalIgnoreCase)
            ? PrintDocumentOptions.PaperThermal
            : PrintDocumentOptions.PaperA4;

    /// <summary>Money is always bidi-isolated and carries its currency, e.g. <c>‎1,250,000 IRR</c>.</summary>
    private static string FormatMoney(decimal amount, string? currency, bool isPersian)
    {
        var direction = isPersian ? '\u200f' : '\u200e';
        var code = string.IsNullOrWhiteSpace(currency) ? "IRR" : currency!;
        return $"{direction}<bdi>{FormatNumber(amount, isPersian)} {Escape(code)}</bdi>";
    }

    /// <summary>Up to two decimals, no trailing zeros, Persian digits and separators when <paramref name="isPersian"/>.</summary>
    private static string FormatNumber(decimal value, bool isPersian)
    {
        var text = decimal.Round(value, 2, MidpointRounding.AwayFromZero).ToString("#,##0.##", CultureInfo.InvariantCulture);

        if (!isPersian)
        {
            return text;
        }

        var builder = new StringBuilder(text.Length);
        foreach (var c in text)
        {
            builder.Append(c switch
            {
                >= '0' and <= '9' => (char)('\u06f0' + (c - '0')),
                ',' => '\u066c',
                '.' => '\u066b',
                _ => c,
            });
        }

        return builder.ToString();
    }

    /// <summary>Medium date in the shop's calendar: <c>11 Dec 2026</c> / <c>۲۰ آذر ۱۴۰۵</c>.</summary>
    private static string FormatDate(DateTimeOffset value, bool isPersian)
    {
        var local = value.ToOffset(_iranOffset);

        if (!isPersian)
        {
            return $"{local.Day.ToString(CultureInfo.InvariantCulture)} {_englishMonths[local.Month - 1]} {local.Year.ToString(CultureInfo.InvariantCulture)}";
        }

        var persian = new PersianCalendar();
        var date = local.DateTime;
        var day = persian.GetDayOfMonth(date).ToString(CultureInfo.InvariantCulture);
        var year = persian.GetYear(date).ToString(CultureInfo.InvariantCulture);
        return ToPersianDigits($"{day} {_persianMonths[persian.GetMonth(date) - 1]} {year}");
    }

    private static string ToPersianDigits(string text)
    {
        var builder = new StringBuilder(text.Length);
        foreach (var c in text)
        {
            builder.Append(c is >= '0' and <= '9' ? (char)('\u06f0' + (c - '0')) : c);
        }

        return builder.ToString();
    }

    /// <summary>
    /// Minimal, UTF-8 preserving escape set: <c>&amp; &lt; &gt; " '</c>. Deliberately not
    /// <c>HtmlEncoder.Default</c>, which would turn every Persian character into a numeric entity.
    /// </summary>
    private static string Escape(string? value)
    {
        if (string.IsNullOrEmpty(value))
        {
            return string.Empty;
        }

        var builder = new StringBuilder(value.Length + 8);
        foreach (var c in value)
        {
            switch (c)
            {
                case '&':
                    builder.Append("&amp;");
                    break;
                case '<':
                    builder.Append("&lt;");
                    break;
                case '>':
                    builder.Append("&gt;");
                    break;
                case '"':
                    builder.Append("&quot;");
                    break;
                case '\'':
                    builder.Append("&#39;");
                    break;
                default:
                    builder.Append(c);
                    break;
            }
        }

        return builder.ToString();
    }
}

/// <summary>The two label sets a print document can be rendered in (mirrors the app's <c>v030c</c> locale keys).</summary>
internal sealed record PrintDocumentLabels(
    string Print,
    string Invoice,
    string ShippingLabel,
    string Seller,
    string Buyer,
    string Recipient,
    string From,
    string To,
    string OrderNumber,
    string OrderDate,
    string PaymentMethod,
    string PaymentStatus,
    string Product,
    string Quantity,
    string UnitPrice,
    string LineTotal,
    string Subtotal,
    string Discount,
    string Shipping,
    string Total,
    string CustomerNote,
    string PostalCode,
    string TrackingCode,
    string ShippingMethod)
{
    public static readonly PrintDocumentLabels Persian = new(
        Print: "چاپ",
        Invoice: "فاکتور فروش",
        ShippingLabel: "برچسب ارسال",
        Seller: "فروشنده",
        Buyer: "خریدار",
        Recipient: "گیرنده",
        From: "فرستنده",
        To: "گیرنده",
        OrderNumber: "شماره سفارش",
        OrderDate: "تاریخ سفارش",
        PaymentMethod: "روش پرداخت",
        PaymentStatus: "وضعیت پرداخت",
        Product: "کالا",
        Quantity: "تعداد",
        UnitPrice: "قیمت واحد",
        LineTotal: "جمع",
        Subtotal: "جمع کل کالاها",
        Discount: "تخفیف",
        Shipping: "هزینه ارسال",
        Total: "مبلغ قابل پرداخت",
        CustomerNote: "یادداشت مشتری",
        PostalCode: "کد پستی",
        TrackingCode: "کد رهگیری",
        ShippingMethod: "روش ارسال");

    public static readonly PrintDocumentLabels English = new(
        Print: "Print",
        Invoice: "Sales invoice",
        ShippingLabel: "Shipping label",
        Seller: "Seller",
        Buyer: "Buyer",
        Recipient: "Recipient",
        From: "From",
        To: "To",
        OrderNumber: "Order number",
        OrderDate: "Order date",
        PaymentMethod: "Payment method",
        PaymentStatus: "Payment status",
        Product: "Product",
        Quantity: "Qty",
        UnitPrice: "Unit price",
        LineTotal: "Line total",
        Subtotal: "Subtotal",
        Discount: "Discount",
        Shipping: "Shipping",
        Total: "Total",
        CustomerNote: "Customer note",
        PostalCode: "Postal code",
        TrackingCode: "Tracking code",
        ShippingMethod: "Shipping method");
}
