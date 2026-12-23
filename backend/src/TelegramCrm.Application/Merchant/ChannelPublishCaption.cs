using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Variants;

namespace TelegramCrm.Application.Merchant;

/// <summary>Caption body, its follow-up and the stable hash, as stored on <see cref="ChannelPost"/>.</summary>
/// <param name="Html">
/// Escaped Telegram HTML actually sent as the caption (or as the message body of a text post). When
/// <paramref name="FollowUpHtml"/> is not empty this is the caption that fits the ceiling, because the complete body
/// did not.
/// </param>
/// <param name="Text">
/// The complete plain-text twin of the post in reading order — header, every specification, the whole description and
/// the CTA line last — every line, never truncated, and the same string whether or not the post needed a follow-up.
/// </param>
/// <param name="FollowUpHtml">
/// Escaped Telegram HTML of the content the caption had to drop (the remaining specification bullets and/or the
/// description), sent as exactly one follow-up message with <c>parse_mode=HTML</c>; empty when the complete body fitted.
/// </param>
/// <param name="FollowUpText">Plain-text twin of <paramref name="FollowUpHtml"/>.</param>
/// <param name="VisibleLength">Post-parse length of <paramref name="Html"/> in UTF-16 code units, as Telegram counts it.</param>
/// <param name="Hash">Lowercase SHA-256 hex of the content model (§A.7) — persisted in <c>CaptionHash</c>.</param>
/// <param name="FormatVersion">Version of the content model the caption was rendered with.</param>
public sealed record ChannelPublishCaption(
    string Html,
    string Text,
    string FollowUpHtml,
    string FollowUpText,
    int VisibleLength,
    string Hash,
    int FormatVersion)
{
    /// <summary>True when the post needs a second message to carry everything the caption could not.</summary>
    public bool HasFollowUp => FollowUpHtml.Length > 0;
}

/// <summary>
/// Builds the caption of a published product and the hash that makes delivery idempotent
/// (v0.4.0-contract §5.2, v0.4.1-contract §A).
/// </summary>
/// <remarks>
/// <para>
/// A single photo, an album and a text-only post all carry the same composed body — see
/// <see cref="ChannelPostCaption.Compose"/>, which is the only place a post body is composed. The album variant puts
/// that caption on the <em>first</em> item only (ADR-0017 D6), so the single and album captions are byte-identical,
/// which is what lets the worker compare hashes instead of guessing.
/// </para>
/// <para>
/// The hash covers exactly the content model — format version, title, price, compare-at price, specification rows and
/// description, plus the deep link — and never the rendered HTML, so any presentation change the merchant can see in
/// the channel changes the hash while a change that cannot be seen (SKU, category) does not.
/// </para>
/// </remarks>
public static class ChannelPublishCaptionBuilder
{
    /// <summary>Bot API media-caption limit (a single photo and an album item share it).</summary>
    public const int MaxMediaCaptionLength = 1024;

    /// <summary>Bot API text-message limit, used by a product without images.</summary>
    public const int MaxTextCaptionLength = 4096;

    /// <summary>Display-only variant rows a caption may carry (v0.7.0 §3.1): the first ten in storefront
    /// order; the Mini App remains the place to see every variant.</summary>
    public const int MaxVariantRows = 10;

    /// <summary>Lowercase SHA-256 hex of a caption body.</summary>
    public static string Hash(string caption) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(caption)));

    /// <summary>True when the product cannot be bought right now, so the caption says «ناموجود» instead of a price.
    /// For a variant product (v0.7.0 §3.1) that is the active-variant aggregate: no active variant carries
    /// stock. A variant-less product keeps the exact pre-variant rule. An inactive product (v0.8.3) is not
    /// purchasable either, so hiding it also flips the live post to the sold-out line.</summary>
    public static bool IsSoldOut(Product product)
    {
        ArgumentNullException.ThrowIfNull(product);
        if (!product.IsActive)
        {
            return true;
        }

        return product.Variants.Count > 0
            ? product.Variants.Where(variant => variant.IsActive).Sum(variant => variant.Stock) <= 0
            : product.Stock <= 0;
    }

    /// <summary>
    /// The canonical content of <paramref name="product"/>'s post, exactly as the merchant share surface sees it: the
    /// effective strike-through price is the bulk-discount base (or the legacy compare-at price) while it is genuinely
    /// above the selling price, money is formatted in the shop currency and language, and the specification rows are
    /// the v0.11.0 §4.6 rows loaded from the global taxonomy tables (never the legacy JSON column).
    /// </summary>
    public static ProductCaptionInput Describe(
        Product product,
        Tenant shop,
        string deepLink,
        IReadOnlyList<CaptionSpecificationRow>? specifications = null)
    {
        ArgumentNullException.ThrowIfNull(product);
        ArgumentNullException.ThrowIfNull(shop);
        ArgumentNullException.ThrowIfNull(deepLink);

        var isPersian = string.Equals(shop.DefaultLanguage, "fa", StringComparison.OrdinalIgnoreCase);
        var labels = ChannelCaptionLabels.For(isPersian);

        // v0.7.0 §3.1: a variant product advertises the cheapest variant as «from X» and lists up to ten
        // display-only rows; the rows carry labels and prices only — never an id, never a variant link.
        // Callers must Include(p => p.Variants); a product whose variants were not loaded describes
        // exactly as it did pre-variant.
        var orderedVariants = product.Variants
            .OrderBy(variant => variant.SortOrder)
            .ThenBy(variant => variant.Label, StringComparer.Ordinal)
            .ToList();
        var displayVariants = orderedVariants.Count > 0
            ? (orderedVariants.Where(variant => variant.IsActive).ToList() is { Count: > 0 } activeVariants
                ? activeVariants
                : orderedVariants)
            : [];
        var cheapestVariant = displayVariants.Count > 0
            ? displayVariants
                .OrderBy(variant => VariantPricing.EffectivePrice(variant.Price, product.Price))
                .ThenBy(variant => variant.SortOrder)
                .First()
            : null;

        // v0.9.0 Axis 2 §2.3: «از X» only when the effective prices actually differ; a product whose
        // variants all inherit (or match) the base price renders a single price without the prefix.
        var effectivePrices = displayVariants
            .Select(variant => VariantPricing.EffectivePrice(variant.Price, product.Price))
            .ToList();
        var hasPriceRange = effectivePrices.Count > 0 &&
            VariantPricing.HasPriceRange(effectivePrices.Min(), effectivePrices.Max());

        var priceLabel = cheapestVariant is null || !hasPriceRange
            ? CurrencyDisplay.FormatAmount(
                cheapestVariant is null
                    ? product.Price
                    : VariantPricing.EffectivePrice(cheapestVariant.Price, product.Price),
                shop.Currency,
                isPersian)
            : $"{labels.FromPricePrefix} {CurrencyDisplay.FormatAmount(VariantPricing.EffectivePrice(cheapestVariant.Price, product.Price), shop.Currency, isPersian)}";

        decimal? compareAt = null;
        if (cheapestVariant is not null)
        {
            var variantCompareAt = cheapestVariant.DiscountBasePrice ?? cheapestVariant.CompareAtPrice;
            var cheapestEffective = VariantPricing.EffectivePrice(cheapestVariant.Price, product.Price);
            compareAt = variantCompareAt > cheapestEffective ? variantCompareAt : null;
        }
        else
        {
            compareAt = product.DiscountBasePrice ?? product.CompareAtPrice;
            compareAt = compareAt > product.Price ? compareAt : null;
        }

        var compareAtLabel = compareAt.HasValue
        ? CurrencyDisplay.FormatAmount(compareAt.Value, shop.Currency, isPersian)
        : null;

        var variantRows = orderedVariants.Count == 0
        ? null
        : orderedVariants
            .Take(MaxVariantRows)
            .Select(variant => new VariantCaptionRow(
                variant.Label,
                CurrencyDisplay.FormatAmount(
                    VariantPricing.EffectivePrice(variant.Price, product.Price), shop.Currency, isPersian),
                variant.Stock <= 0))
            .ToList();

        return new ProductCaptionInput(
            product.Name,
            priceLabel,
            compareAtLabel,
            IsSoldOut(product),
            specifications ?? [],
            product.Description,
            deepLink,
            labels,
            variantRows);
    }

    /// <summary>Builds the caption of <paramref name="product"/> for a media post or for a text post.</summary>
    public static ChannelPublishCaption Build(
        Product product,
        Tenant shop,
        string deepLink,
        bool hasMedia,
        IReadOnlyList<CaptionSpecificationRow>? specifications = null) =>
        ChannelPostCaption.Compose(
            Describe(product, shop, deepLink, specifications),
            hasMedia ? MaxMediaCaptionLength : MaxTextCaptionLength);
}

/// <summary>
/// Pure delivery rules of the publishing lane, kept free of EF and Telegram so they can be unit-tested and so the
/// merchant service and the outbox consumer cannot drift apart (v0.4.0-contract §5.2).
/// </summary>
public static class ChannelPublishRules
{
    /// <summary>Bot API album limit: an album is sent in chunks of ten.</summary>
    public const int MaxMediaPerGroup = 10;

    /// <summary>Total delivery attempts before the post is marked <c>failed</c> for good.</summary>
    public const int MaxAttempts = 6;

    /// <summary>
    /// Error code for «the Bot API refused this caption because the live message is a media message and the text is
    /// longer than the media limit». Never stored: the worker answers it by rebuilding the body inside the media budget,
    /// because the same content is perfectly legal as a compact card plus a follow-up message.
    /// </summary>
    public const string CaptionTooLongErrorCode = "channel_caption_too_long";

    private static readonly TimeSpan[] _backoff =
    [
        TimeSpan.FromSeconds(1),
        TimeSpan.FromSeconds(5),
        TimeSpan.FromSeconds(30),
        TimeSpan.FromMinutes(2),
        TimeSpan.FromMinutes(10),
    ];

    /// <summary>
    /// True when an incoming update must be applied: the revision is not older than the one already live and the
    /// caption is not already what the channel shows.
    /// </summary>
    public static bool ShouldEditCaption(long revision, long publishedRevision, string incomingHash, string storedHash) =>
        revision >= publishedRevision &&
        !string.Equals(incomingHash, storedHash, StringComparison.Ordinal);

    /// <summary>
    /// Coalescing predicate: a new event is queued only when it is strictly newer than the newest unprocessed one
    /// for the same product, so a burst of edits leaves at most one pending row per revision.
    /// </summary>
    public static bool ShouldEnqueue(long revision, long? newestPendingRevision) =>
        newestPendingRevision is null || revision > newestPendingRevision.Value;

    /// <summary>Splits media into Bot API albums of at most <paramref name="size"/> items, order preserved.</summary>
    public static IReadOnlyList<IReadOnlyList<T>> Chunk<T>(IReadOnlyList<T> items, int size)
    {
        ArgumentNullException.ThrowIfNull(items);
        ArgumentOutOfRangeException.ThrowIfLessThan(size, 1);

        if (items.Count == 0)
        {
            return [];
        }

        var chunks = new List<IReadOnlyList<T>>((items.Count + size - 1) / size);
        for (var offset = 0; offset < items.Count; offset += size)
        {
            var length = Math.Min(size, items.Count - offset);
            var chunk = new T[length];
            for (var index = 0; index < length; index++)
            {
                chunk[index] = items[offset + index];
            }

            chunks.Add(chunk);
        }

        return chunks;
    }

    /// <summary>
    /// Delay before the next attempt after <paramref name="attempts"/> failures, or <c>null</c> when the budget is
    /// exhausted (1 s / 5 s / 30 s / 2 min / 10 min, then stop).
    /// </summary>
    public static TimeSpan? RetryDelayAfter(int attempts)
    {
        if (attempts < 1 || attempts >= MaxAttempts)
        {
            return null;
        }

        return _backoff[attempts - 1];
    }

    /// <summary>Human-readable attempt counter for logs (never includes the payload or a token).</summary>
    public static string DescribeAttempt(int attempt) =>
        attempt.ToString(CultureInfo.InvariantCulture);
}
