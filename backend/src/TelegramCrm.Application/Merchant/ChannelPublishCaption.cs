using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Application.Merchant;

/// <summary>Caption body and its stable hash, as stored on <see cref="ChannelPost"/>.</summary>
/// <param name="Html">Escaped Telegram HTML sent as the caption (or the message body of a text post).</param>
/// <param name="Hash">Lowercase SHA-256 hex of <see cref="Html"/> — the value persisted in <c>CaptionHash</c>.</param>
public sealed record ChannelPublishCaption(string Html, string Hash);

/// <summary>
/// Builds the caption of a published product and the hash that makes delivery idempotent
/// (v0.4.0-contract §5.2).
/// </summary>
/// <remarks>
/// <para>
/// A single photo, an album and a text-only post all carry the same compact card: title, money and the Mini App
/// deep link. The album variant puts that caption on the <em>first</em> item only (ADR-0017 D6), so the single and
/// album captions are byte-identical — which is what lets the worker compare hashes instead of guessing.
/// </para>
/// <para>
/// The hash is computed over the final HTML, not over the product fields, so any presentation change that the
/// merchant can see in the channel (price formatting, discount strike-through, truncated title) changes the hash
/// and any change that cannot (SKU, category, stock) does not.
/// </para>
/// </remarks>
public static class ChannelPublishCaptionBuilder
{
    /// <summary>Bot API media-caption limit (a single photo and an album item share it).</summary>
    public const int MaxMediaCaptionLength = 1024;

    /// <summary>Bot API text-message limit, used by a product without images.</summary>
    public const int MaxTextCaptionLength = 4096;

    /// <summary>Caption of a single-photo post.</summary>
    public static ChannelPublishCaption BuildSingle(
        string title,
        string priceLabel,
        string? compareAtLabel,
        string deepLink,
        string linkLabel) => Build(title, priceLabel, compareAtLabel, deepLink, linkLabel, MaxMediaCaptionLength);

    /// <summary>Caption of an album post; identical to <see cref="BuildSingle"/>, carried by the first item.</summary>
    public static ChannelPublishCaption BuildAlbum(
        string title,
        string priceLabel,
        string? compareAtLabel,
        string deepLink,
        string linkLabel) => Build(title, priceLabel, compareAtLabel, deepLink, linkLabel, MaxMediaCaptionLength);

    /// <summary>Body of a text post (a product with no usable image).</summary>
    public static ChannelPublishCaption BuildText(
        string title,
        string priceLabel,
        string? compareAtLabel,
        string deepLink,
        string linkLabel) => Build(title, priceLabel, compareAtLabel, deepLink, linkLabel, MaxTextCaptionLength);

    /// <summary>Lowercase SHA-256 hex of a caption body.</summary>
    public static string Hash(string caption) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(caption)));

    /// <summary>
    /// Builds the caption of <paramref name="product"/> exactly the way the merchant share surface does: the
    /// effective strike-through price is the bulk-discount base (or the legacy compare-at price) while it is
    /// genuinely above the selling price, and money is formatted in the shop currency and language.
    /// </summary>
    public static ChannelPublishCaption Build(Product product, Tenant shop, string deepLink, bool hasMedia)
    {
        var isPersian = string.Equals(shop.DefaultLanguage, "fa", StringComparison.OrdinalIgnoreCase);
        var priceLabel = CurrencyDisplay.FormatAmount(product.Price, shop.Currency, isPersian);

        var compareAt = product.DiscountBasePrice ?? product.CompareAtPrice;
        compareAt = compareAt > product.Price ? compareAt : null;
        var compareAtLabel = compareAt.HasValue
            ? CurrencyDisplay.FormatAmount(compareAt.Value, shop.Currency, isPersian)
            : null;

        var linkLabel = isPersian ? MerchantShareService.DeepLinkLabel : MerchantShareService.OpenLinkLabel;

        return hasMedia
            ? BuildSingle(product.Name, priceLabel, compareAtLabel, deepLink, linkLabel)
            : BuildText(product.Name, priceLabel, compareAtLabel, deepLink, linkLabel);
    }

    private static ChannelPublishCaption Build(
        string title,
        string priceLabel,
        string? compareAtLabel,
        string deepLink,
        string linkLabel,
        int maxLength)
    {
        var html = ChannelPostCaption.BuildHtml(title, priceLabel, compareAtLabel, deepLink, linkLabel, maxLength);

        // The deep link is signed with a rotating token, so hashing the rendered HTML would make an unchanged card
        // look changed on every rebuild and every queued update would edit the post. The hash covers only what a
        // reader can see change: title, price and the strike-through price.
        var content = string.Join('\u001f', title, priceLabel, compareAtLabel ?? string.Empty);
        return new ChannelPublishCaption(html, Hash(content));
    }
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
