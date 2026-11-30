using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Common;

namespace TelegramCrm.Application.Telegram;

/// <summary>
/// Composes Telegram Mini App deep links (ADR-0003 §3.5): <c>https://t.me/{bot}/{short}</c> with an
/// optional <c>?startapp=</c> payload. Telegram caps that payload at 64 characters, so product
/// links are only produced for slugs of at most <see cref="MaxProductLinkSlugLength"/> characters.
/// </summary>
/// <remarks>
/// Returns <c>null</c> instead of throwing when the bot username or the Mini App short name is
/// missing/invalid: a mis-configured deployment degrades to "no link", never to a half-built URL.
/// </remarks>
public sealed partial class MiniAppLinkBuilder
{
    /// <summary>Telegram's hard limit for the <c>startapp</c> payload.</summary>
    public const int MaxStartAppLength = 64;

    /// <summary>
    /// Longest slug that still fits a product deep link: <c>5 + len + 4 + 22 &lt;= 64</c>, with one
    /// character of deliberate headroom (ADR-0003 §3.3).
    /// </summary>
    public const int MaxProductLinkSlugLength = 32;

    public const string ShopStartParamPrefix = "shop_";
    public const string ProductStartParamSeparator = "__p_";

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
    /// <c>https://t.me/{bot}/{short}?startapp=shop_{slug}__p_{shortId}</c>, or <c>null</c> when the
    /// slug is too long for the 64-character budget (the caller falls back to the shop link).
    /// </summary>
    public string? BuildProductLink(string? slug, Guid productId)
    {
        var baseLink = BaseLink;
        if (baseLink is null || !IsValidSlug(slug))
        {
            return null;
        }

        var normalizedSlug = slug!.Trim().ToLowerInvariant();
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

    internal static bool IsValidSlug(string? slug)
    {
        if (string.IsNullOrWhiteSpace(slug))
        {
            return false;
        }

        var length = slug.Length;
        return length is >= 3 and <= 40;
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
