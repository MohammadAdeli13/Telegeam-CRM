using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Common;

namespace TelegramCrm.Application.Telegram;

/// <summary>
/// Composes Telegram Mini App deep links (ADR-0003 §3.5): <c>https://t.me/{bot}/{short}</c> with an
/// optional <c>?startapp=</c> payload. Telegram caps that payload at <see cref="MaxStartAppLength"/>
/// characters (<c>[A-Za-z0-9_-]</c>), which fits every legal shop slug (3..40) with room to spare.
/// </summary>
/// <remarks>
/// Returns <c>null</c> instead of throwing when the bot username or the Mini App short name is
/// missing/invalid: a mis-configured deployment degrades to "no link", never to a half-built URL.
/// </remarks>
public sealed partial class MiniAppLinkBuilder
{
    /// <summary>
    /// Telegram's limit for the Mini App <c>startapp</c> query parameter: 512 characters from the
    /// <c>[A-Za-z0-9_-]</c> alphabet. (The 64-character limit belongs to the legacy <c>start</c>
    /// referral payload, which this builder does not produce.)
    /// </summary>
    public const int MaxStartAppLength = 512;

    public const string ShopStartParamPrefix = "shop_";
    public const string ProductStartParamSeparator = "__p_";

    /// <summary>
    /// Longest slug that still fits a product deep link:
    /// <c>len("shop_") + slug + len("__p_") + 22 &lt;= 512</c>, i.e. 481. Derived from the payload
    /// constants so the arithmetic lives in one place. Every legal slug (3..40) is far below that
    /// bound, so the product-slug guard is unreachable for legal input and is kept only as a
    /// defensive ceiling.
    /// </summary>
    public static readonly int MaxProductLinkSlugLength =
        MaxStartAppLength - ShopStartParamPrefix.Length - ProductStartParamSeparator.Length - ProductShortId.Length;

    private readonly string? _botUsername;
    private readonly string? _miniAppShortName;
    private readonly ILogger<MiniAppLinkBuilder> _logger;

    public MiniAppLinkBuilder(
        string? botUsername,
        string? miniAppShortName,
        ILogger<MiniAppLinkBuilder> logger)
    {
        _botUsername = IsValidBotUsername(botUsername) ? botUsername : null;
        _miniAppShortName = IsValidShortName(miniAppShortName) ? miniAppShortName : null;
        _logger = logger;
    }

    /// <summary><c>https://t.me/{bot}/{short}</c>, or <c>null</c> when the bot config is unusable.</summary>
    public string? BaseLink =>
        _botUsername is not null && _miniAppShortName is not null
            ? $"https://t.me/{_botUsername}/{_miniAppShortName}"
            : null;

    /// <summary>Configured bot username, or <c>null</c> when it is missing/invalid.</summary>
    public string? BotUsername => _botUsername;

    /// <summary>Configured Mini App short name, or <c>null</c> when it is missing/invalid.</summary>
    public string? MiniAppShortName => _miniAppShortName;

    /// <summary><c>https://t.me/{bot}/{short}?startapp=shop_{slug}</c>.</summary>
    public string? BuildShopLink(string? slug)
    {
        var baseLink = BaseLink;
        if (baseLink is null || !IsValidSlug(slug))
        {
            return null;
        }

        var normalizedSlug = slug!.Trim().ToLowerInvariant();
        var startApp = ShopStartParamPrefix + normalizedSlug;
        if (startApp.Length > MaxStartAppLength)
        {
            LogShopPayloadTooLong(MaxStartAppLength, normalizedSlug.Length);
            return baseLink;
        }

        return $"{baseLink}?startapp={startApp}";
    }

    /// <summary>
    /// <c>https://t.me/{bot}/{short}?startapp=shop_{slug}__p_{shortId}</c>, or <c>null</c> when the slug
    /// is not a legal shop slug or the bot configuration is unusable. The
    /// <see cref="MaxStartAppLength"/> budget never limits a legal slug (worst case: 40 characters →
    /// a 71-character payload).
    /// </summary>
    public string? BuildProductLink(string? slug, Guid productId)
    {
        var baseLink = BaseLink;
        if (baseLink is null || !IsValidSlug(slug))
        {
            return null;
        }

        var normalizedSlug = slug!.Trim().ToLowerInvariant();

        // Defensive ceiling only: every legal slug (3..40) is far below MaxProductLinkSlugLength.
        if (normalizedSlug.Length > MaxProductLinkSlugLength)
        {
            LogProductLinkSlugTooLong(normalizedSlug.Length, MaxProductLinkSlugLength);
            return null;
        }

        var startApp = ShopStartParamPrefix + normalizedSlug + ProductStartParamSeparator + ProductShortId.Encode(productId);
        if (startApp.Length > MaxStartAppLength)
        {
            LogProductPayloadTooLong(MaxStartAppLength, startApp.Length);
            return BuildShopLink(normalizedSlug);
        }

        return $"{baseLink}?startapp={startApp}";
    }

    /// <summary>Encodes a product id for a <c>startapp</c> payload (delegates to <see cref="ProductShortId"/>).</summary>
    public static string EncodeProductId(Guid productId) => ProductShortId.Encode(productId);

    /// <summary>Decodes the <c>{token}</c> half of a product <c>startapp</c> payload.</summary>
    public static bool TryDecodeProductId(string? token, out Guid productId) =>
        ProductShortId.TryDecode(token, out productId);

    /// <summary>
    /// A slug is legal when its normalized form is 3..40 characters of <c>[a-z0-9_-]</c>.
    /// </summary>
    /// <remarks>
    /// The length rule mirrors the storefront route; the charset rule mirrors the DB check constraint
    /// <c>CK_Tenants_Slug</c> (<c>^[a-z0-9-]{3,40}$</c>). Checking it here as well is deliberate defence in depth: the
    /// <c>startapp</c> value travels inside a URL query, so a slug carrying <c>?</c>, <c>&amp;</c>, <c>#</c>, a space or a
    /// slash would silently produce a mangled deep link — and a mangled link is exactly the class of bug that shipped a
    /// <c>web_app</c> button the Bot API refused. No link is better than a broken one.
    /// </remarks>
    internal static bool IsValidSlug(string? slug)
    {
        if (string.IsNullOrWhiteSpace(slug))
        {
            return false;
        }

        var normalized = slug.Trim().ToLowerInvariant();
        if (normalized.Length is < 3 or > 40)
        {
            return false;
        }

        foreach (var c in normalized)
        {
            if (!char.IsAsciiLetterOrDigit(c) && c != '-' && c != '_')
            {
                return false;
            }
        }

        return true;
    }

    private static bool IsValidBotUsername(string? value)
    {
        if (string.IsNullOrEmpty(value) || value.Length is < 4 or > 32 || !char.IsAsciiLetter(value[0]))
        {
            return false;
        }

        for (var i = 1; i < value.Length; i++)
        {
            if (!char.IsAsciiLetterOrDigit(value[i]) && value[i] != '_')
            {
                return false;
            }
        }

        return true;
    }

    private static bool IsValidShortName(string? value)
    {
        if (string.IsNullOrEmpty(value) || value.Length > 64)
        {
            return false;
        }

        foreach (var c in value)
        {
            if (!char.IsAsciiLetterOrDigit(c) && c != '_' && c != '-')
            {
                return false;
            }
        }

        return true;
    }

    [LoggerMessage(
        EventId = 2000,
        Level = LogLevel.Warning,
        Message = "Mini App shop payload exceeds {MaxLength} characters (slug length {SlugLength}); returning the base link.")]
    private partial void LogShopPayloadTooLong(int maxLength, int slugLength);

    [LoggerMessage(
        EventId = 2001,
        Level = LogLevel.Warning,
        Message = "Mini App product link skipped: slug length {SlugLength} exceeds {MaxSlugLength}.")]
    private partial void LogProductLinkSlugTooLong(int slugLength, int maxSlugLength);

    [LoggerMessage(
        EventId = 2002,
        Level = LogLevel.Warning,
        Message = "Mini App product payload exceeds {MaxLength} characters ({ActualLength}); falling back to the shop link.")]
    private partial void LogProductPayloadTooLong(int maxLength, int actualLength);
}
