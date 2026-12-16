using System.Globalization;
using System.Text;

namespace TelegramCrm.Application.Orders;

/// <summary>
/// The single source of every string a print document shows (v0.4.1-contract §C.4, ADR-0022 §2).
/// </summary>
/// <remarks>
/// <para>
/// The HTML renderer (<see cref="OrderPrintDocumentRenderer"/>) and the PDF renderer
/// (<see cref="OrderPrintDocumentPdfRenderer"/>) both consume this helper, so "identical wording and order"
/// between the two formats is guaranteed by construction instead of by two copies of the label table that
/// drift apart on the first edit.
/// </para>
/// <para>
/// Everything here is a pure function of its arguments: no clock, no request state, no culture dependency
/// (the Persian calendar and the digit mapping are explicit), which is what makes both documents
/// byte-deterministic.
/// </para>
/// </remarks>
internal static class PrintDocumentText
{
    /// <summary>Tehran is a fixed +03:30 offset since 2022 (Iran abolished DST); dates are printed in it.</summary>
    internal static readonly TimeSpan IranOffset = TimeSpan.FromMinutes(210);

    /// <summary>
    /// The printed name of one order line (v0.7.0 §3.4): the product title with the frozen variant label
    /// appended («Title — Label») when the line was bought as a variant. Both renderers (invoice table and
    /// shipping-label contents) consume this one helper, and a variant-less line returns the bare title, so
    /// pre-variant documents are byte-identical.
    /// </summary>
    internal static string ItemTitle(PrintOrderItemDto item) =>
        string.IsNullOrWhiteSpace(item.VariantLabel)
            ? item.ProductTitle
            : $"{item.ProductTitle} — {item.VariantLabel}";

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
    /// Money as it reads on paper: <c>۱٬۲۵۰٬۰۰۰ IRR</c> / <c>1,250,000 IRR</c>. Plain text — the HTML
    /// renderer wraps the result in its own <c>bdi</c> isolation, the PDF writer relies on bidi shaping.
    /// </summary>
    internal static string Money(decimal amount, string? currency, bool isPersian)
    {
        var code = string.IsNullOrWhiteSpace(currency) ? "IRR" : currency;
        return $"{Number(amount, isPersian)} {code}";
    }

    /// <summary>
    /// <see cref="Money"/> for an amount that can be waived: zero renders «رایگان» / «Free» in **both**
    /// document formats (v0.4.1-contract ambiguity A2), which is the wording the requirement asks for and
    /// the reason the two renderers must share one helper.
    /// </summary>
    internal static string MoneyOrFree(decimal amount, string? currency, bool isPersian) =>
        amount == 0m
            ? (isPersian ? PrintDocumentLabels.Persian.Free : PrintDocumentLabels.English.Free)
            : Money(amount, currency, isPersian);

    /// <summary>Up to two decimals, no trailing zeros, Persian digits and separators when <paramref name="isPersian"/>.</summary>
    internal static string Number(decimal value, bool isPersian)
    {
        var text = decimal.Round(value, 2, MidpointRounding.AwayFromZero)
            .ToString("#,##0.##", CultureInfo.InvariantCulture);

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

    /// <summary>Whole number in the document's digits — quantities, counts, order numbers.</summary>
    internal static string Number(long value, bool isPersian) =>
        Number((decimal)value, isPersian);

    /// <summary><c>#۱۰۰۹</c> / <c>#1009</c>: the order number as the document header shows it.</summary>
    internal static string OrderNumber(int orderNumber, bool isPersian) =>
        $"#{Number(orderNumber, isPersian)}";

    /// <summary>Medium date in the shop's calendar: <c>۲۰ آذر ۱۴۰۵</c> / <c>11 Dec 2026</c>.</summary>
    internal static string Date(DateTimeOffset value, bool isPersian) =>
        isPersian ? JalaliDate(value) : GregorianDate(value);

    /// <summary>Solar Hijri date rendered in the Tehran offset, with Persian digits.</summary>
    internal static string JalaliDate(DateTimeOffset value)
    {
        var local = value.ToOffset(IranOffset);
        var persian = new PersianCalendar();
        var date = local.DateTime;
        var day = persian.GetDayOfMonth(date).ToString(CultureInfo.InvariantCulture);
        var year = persian.GetYear(date).ToString(CultureInfo.InvariantCulture);

        return ToPersianDigits($"{day} {_persianMonths[persian.GetMonth(date) - 1]} {year}");
    }

    /// <summary>Gregorian date rendered in the Tehran offset, Latin digits (the English document).</summary>
    internal static string GregorianDate(DateTimeOffset value)
    {
        var local = value.ToOffset(IranOffset);

        return $"{local.Day.ToString(CultureInfo.InvariantCulture)} {_englishMonths[local.Month - 1]} {local.Year.ToString(CultureInfo.InvariantCulture)}";
    }

    /// <summary>Maps ASCII digits to their Persian counterparts, leaving every other character untouched.</summary>
    internal static string ToPersianDigits(string text)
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
    internal static string HtmlEscape(string? value)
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
    string ShippingMethod,
    string Free)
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
        ShippingMethod: "روش ارسال",
        Free: "رایگان");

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
        ShippingMethod: "Shipping method",
        Free: "Free");
}
