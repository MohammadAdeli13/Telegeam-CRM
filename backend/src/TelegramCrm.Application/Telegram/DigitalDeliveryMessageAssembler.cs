using System.Net;
using System.Text;

namespace TelegramCrm.Application.Telegram;

/// <summary>One ready-to-send Telegram message: HTML text plus an optional single Mini App button.</summary>
public sealed record DigitalDeliveryMessage(string Text, string? ButtonText, string? ButtonUrl);

/// <summary>
/// Builds the buyer-facing delivery DM (v0.6.0 §3.6). Kept out of <c>OutboxProcessor</c> so the resend endpoint and the
/// worker render byte-identical messages.
/// </summary>
/// <remarks>
/// Everything substituted into the HTML is escaped with <c>WebUtility.HtmlEncode</c> <em>after</em> substitution, so
/// a merchant whose product name contains <c>&lt;b&gt;</c> gets a literal <c>&lt;b&gt;</c> and a code value can never
/// inject markup. Each secret is wrapped in <c>&lt;code&gt;</c> so Telegram renders it monospace and the client's
/// copy-on-tap works.
/// </remarks>
public static class DigitalDeliveryMessageAssembler
{
    private const int _maxCodesPerMessage = 20;

    /// <summary>Whether the shop's language is Persian (only <c>fa</c> is Persian; anything else is English).</summary>
    public static bool IsPersian(string? language) =>
        string.Equals(language, "fa", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// Renders the delivery message for one order item group.
    /// </summary>
    /// <param name="language">Shop language (<c>fa</c>/<c>en</c>).</param>
    /// <param name="shopName">Shop display name.</param>
    /// <param name="orderNumber">Human order number.</param>
    /// <param name="productName">Product name snapshot.</param>
    /// <param name="items">Delivered secrets, already ordered by index.</param>
    /// <param name="deliveryNote">The merchant's note («توضیح همراه تحویل»), if any.</param>
    /// <param name="isFileAsset">True when the secret is a file the buyer downloads from the Mini App.</param>
    /// <param name="shopLink">Mini App shop link; the only button target this lane is allowed to build.</param>
    public static DigitalDeliveryMessage Build(
        string? language,
        string shopName,
        int orderNumber,
        string productName,
        IReadOnlyList<string> items,
        string? deliveryNote,
        bool isFileAsset,
        string? shopLink)
    {
        ArgumentNullException.ThrowIfNull(items);

        var isPersian = IsPersian(language);
        var builder = new StringBuilder();

        if (isPersian)
        {
            builder.Append("<b>تحویل خودکار کالای دیجیتال</b>\n");
            builder.Append("فروشگاه: ").Append(shopName).Append('\n');
            builder.Append("سفارش #").Append(orderNumber).Append('\n');
            builder.Append("محصول: ").Append(productName).Append('\n');
        }
        else
        {
            builder.Append("<b>Automatic digital delivery</b>\n");
            builder.Append("Shop: ").Append(shopName).Append('\n');
            builder.Append("Order #").Append(orderNumber).Append('\n');
            builder.Append("Product: ").Append(productName).Append('\n');
        }

        if (isFileAsset)
        {
            builder.Append('\n')
                .Append(
                    isPersian
                        ? "فایل این محصول از دکمه زیر در مینی‌اپ قابل دانلود است. لینک دانلود پس از باز کردن سفارش ساخته می‌شود و فقط چند دقیقه معتبر است."
                        : "The file for this product is downloadable from the Mini App below. The download link is created when you open the order and stays valid for a few minutes only.")
                .Append('\n');
        }
        else if (items.Count > 0)
        {
            builder.Append('\n')
                .Append(isPersian ? "اقلام تحویل‌شده:" : "Delivered items:")
                .Append('\n');

            for (var index = 0; index < items.Count && index < _maxCodesPerMessage; index++)
            {
                var value = items[index];
                builder.Append(index + 1)
                    .Append(". <code>")
                    .Append(value)
                    .Append("</code>\n");
            }

            if (items.Count > _maxCodesPerMessage)
            {
                builder.Append(
                    isPersian
                        ? $"و {items.Count - _maxCodesPerMessage} قلم دیگر — همه اقلام در مینی‌اپ قابل مشاهده است.\n"
                        : $"and {items.Count - _maxCodesPerMessage} more — see the Mini App for every item.\n");
            }

            builder.Append(
                isPersian
                    ? "هر کد فقط یک بار تحویل داده می‌شود؛ آن را در جای امنی نگه دارید.\n"
                    : "Each code is delivered once — keep it somewhere safe.\n");
        }

        if (!string.IsNullOrWhiteSpace(deliveryNote))
        {
            builder.Append('\n').Append(deliveryNote).Append('\n');
        }

        // Escape last: the tags added above are ours, everything substituted is untrusted.
        return new DigitalDeliveryMessage(
            WebUtility.HtmlEncode(builder.ToString())
                .Replace("&lt;b&gt;", "<b>", StringComparison.Ordinal)
                .Replace("&lt;/b&gt;", "</b>", StringComparison.Ordinal)
                .Replace("&lt;code&gt;", "<code>", StringComparison.Ordinal)
                .Replace("&lt;/code&gt;", "</code>", StringComparison.Ordinal)
                .Replace("&#xA;", "\n", StringComparison.Ordinal),
            string.IsNullOrWhiteSpace(shopLink) ? null : (isPersian ? "مشاهده سفارش" : "View order"),
            string.IsNullOrWhiteSpace(shopLink) ? null : shopLink);
    }

    /// <summary>Seller notice for an unfulfillable claim: the shop has to add codes (or fix the product) and retry.</summary>
    public static DigitalDeliveryMessage BuildOutOfStockNotice(
        string? language,
        string shopName,
        int orderNumber,
        string productName,
        int quantity,
        int freeCodeCount,
        string? shopLink)
    {
        var isPersian = IsPersian(language);
        var text = isPersian
            ? $"<b>کد موجود نیست</b>\nفروشگاه: {shopName}\nسفارش #{orderNumber}\nمحصول: {productName}\n" +
              $"تعداد لازم: {quantity} — کد آزاد موجود: {freeCodeCount}\n" +
              "پرداخت تأیید شده اما کد کافی نبود، بنابراین هیچ کدی رزرو نشد. کد اضافه کنید و از پنل «تکمیل/ارسال مجدد تحویل» را بزنید."
            : $"<b>Not enough codes</b>\nShop: {shopName}\nOrder #{orderNumber}\nProduct: {productName}\n" +
              $"Needed: {quantity} — free codes available: {freeCodeCount}\n" +
              "The payment is verified but the pool ran short, so nothing was reserved. Add codes and use «Retry delivery» in the panel.";

        return new DigitalDeliveryMessage(
            WebUtility.HtmlEncode(text)
                .Replace("&lt;b&gt;", "<b>", StringComparison.Ordinal)
                .Replace("&lt;/b&gt;", "</b>", StringComparison.Ordinal),
            string.IsNullOrWhiteSpace(shopLink) ? null : (isPersian ? "پنل فروشگاه" : "Shop panel"),
            string.IsNullOrWhiteSpace(shopLink) ? null : shopLink);
    }

    /// <summary>Escapes one secret for HTML rendering (used by the file-asset caption and the tests).</summary>
    public static string Escape(string value) => WebUtility.HtmlEncode(value);
}
