using System.Globalization;
using System.Net;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Storefront;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// Merchant shop sharing (v0.3.0-b7 §1.3): a prepared inline message carrying the shop logo, name and bio
/// plus a «ورود به فروشگاه» button, and the public share URL used as the always-available fallback.
/// </summary>
/// <remarks>
/// The prepared id is best-effort: a missing bot token or any Bot API failure degrades to
/// <c>preparedMessageId = null</c> with a valid <see cref="ShopPreparedShareDto.ShareUrl"/>, because the
/// merchant still has a complete, useful action (share the Open Graph link). Logging never contains the
/// token or the Bot API URL.
/// </remarks>
public sealed partial class MerchantShopShareService : MerchantServiceBase
{
    public const int MaxBioLength = 500;
    public const int MaxArticleIdLength = 64;

    private const string _buttonTextFa = "ورود به فروشگاه";
    private const string _buttonTextEn = "Open the shop";

    private readonly IPublicMediaUrlBuilder _mediaUrls;
    private readonly MiniAppLinkBuilder _miniAppLinks;
    private readonly ITelegramPreparedMessageSender _sender;
    private readonly ICurrentUser _currentUser;
    private readonly ILogger<MerchantShopShareService> _logger;

    public MerchantShopShareService(
        IAppDbContext db,
        ITenantContext tenantContext,
        IClock clock,
        IPublicMediaUrlBuilder mediaUrls,
        MiniAppLinkBuilder miniAppLinks,
        ITelegramPreparedMessageSender sender,
        ICurrentUser currentUser,
        ILogger<MerchantShopShareService> logger)
        : base(db, tenantContext, clock)
    {
        _mediaUrls = mediaUrls;
        _miniAppLinks = miniAppLinks;
        _sender = sender;
        _currentUser = currentUser;
        _logger = logger;
    }

    public async Task<ShopPreparedShareDto> PrepareAsync(
        string publicBaseUrl,
        CancellationToken cancellationToken = default)
    {
        var tenantId = TenantId;
        var shop = await Db.Tenants
            .AsNoTracking()
            .Where(t => t.Id == tenantId && t.IsActive)
            .Select(t => new { t.Id, t.Slug, t.Name, t.DefaultLanguage, t.LogoStoragePath, t.AllowPublicWebCatalog })
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("shop_not_found", "Shop was not found.");

        var origin = publicBaseUrl.TrimEnd('/');
        var shareUrl = $"{origin}/share/s/{shop.Slug}";

        // ADR-0015 §3.5: only an opted-in shop gets a second link; otherwise the dialog keeps today's
        // single-link layout and the field is null.
        var webCatalogUrl = shop.AllowPublicWebCatalog ? $"{origin}/s/{shop.Slug}" : null;

        var deepLink = _miniAppLinks.BuildShopLink(shop.Slug);
        if (deepLink is null)
        {
            // Without a Mini App link the card would lead nowhere; the share URL still previews correctly.
            LogPreparedUnavailable("miniapp_link_unconfigured");
            return new ShopPreparedShareDto(null, shareUrl, WebCatalogUrl: webCatalogUrl);
        }

        var bio = await Db.ShopSettings
            .AsNoTracking()
            .Where(s => s.Key == StorefrontAboutProjection.StoreBioKey)
            .Select(s => s.Value)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        var language = string.Equals(shop.DefaultLanguage, "en", StringComparison.OrdinalIgnoreCase) ? "en" : "fa";
        var buttonText = language == "en" ? _buttonTextEn : _buttonTextFa;
        var description = SummarizeBio(bio, language);

        // A null logo (blank, stale-key, or missing file) keeps the article-without-photo card.
        var logoUrl = await _mediaUrls
            .BuildAbsoluteAsync(tenantId, shop.LogoStoragePath, publicBaseUrl, cancellationToken)
            .ConfigureAwait(false);

        var text = description is null
            ? $"<b>{WebUtility.HtmlEncode(shop.Name)}</b>"
            : $"<b>{WebUtility.HtmlEncode(shop.Name)}</b>\n{WebUtility.HtmlEncode(description)}";

        var articleId = string.Create(
            CultureInfo.InvariantCulture,
            $"ps_shop_{shop.Id:N}_{Clock.UtcNow:yyyyMMdd}");

        var telegramUserId = _currentUser.TelegramUserId;
        if (telegramUserId is not { } userId)
        {
            LogPreparedUnavailable("no_telegram_identity");
            return new ShopPreparedShareDto(null, shareUrl, WebCatalogUrl: webCatalogUrl);
        }

        try
        {
            var prepared = await _sender.SaveAsync(
                    new PreparedInlineMessageCommand(
                        userId,
                        articleId[..Math.Min(articleId.Length, MaxArticleIdLength)],
                        shop.Name,
                        text,
                        PhotoUrl: logoUrl,
                        ButtonText: buttonText,
                        ButtonUrl: deepLink),
                    cancellationToken)
                .ConfigureAwait(false);

            return new ShopPreparedShareDto(prepared.PreparedMessageId, shareUrl, prepared.ExpiresAt, webCatalogUrl);
        }
        catch (DomainException ex) when (ex.Code == PreparedShareService.ShareUnavailableCode)
        {
            // Best-effort by contract: the merchant still gets a working share URL.
            LogPreparedUnavailable("bot_api_unavailable");
            return new ShopPreparedShareDto(null, shareUrl, WebCatalogUrl: webCatalogUrl);
        }
    }

    private static string? SummarizeBio(string? raw, string language)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return null;
        }

        var value = raw.Trim();
        if (value.Length >= 2 && value[0] == '"' && value[^1] == '"')
        {
            try
            {
                value = System.Text.Json.JsonSerializer.Deserialize<string>(value) ?? string.Empty;
            }
            catch (System.Text.Json.JsonException)
            {
                value = value.Trim('"');
            }
        }

        var collapsed = string.Join(' ', value.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        if (collapsed.Length == 0)
        {
            return null;
        }

        return collapsed.Length <= MaxBioLength ? collapsed : collapsed[..MaxBioLength].TrimEnd() + "…";
    }

    [LoggerMessage(
        EventId = 2110,
        Level = LogLevel.Information,
        Message = "Shop prepared-share degraded to the share URL ({Reason}); no prepared message was created.")]
    private partial void LogPreparedUnavailable(string reason);
}
