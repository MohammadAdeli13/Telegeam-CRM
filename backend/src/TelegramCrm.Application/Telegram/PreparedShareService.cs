using System.Globalization;
using System.Net;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Domain.Variants;

namespace TelegramCrm.Application.Telegram;

/// <summary>Request body of <c>POST /api/v1/telegram/prepared-share</c> (ADR D-W2-3).</summary>
/// <param name="Kind"><c>product</c> or <c>shop</c>; anything else is <c>422 invalid_share_kind</c>.</param>
/// <param name="ShopSlug">Storefront slug of the shared shop (unknown and inactive are masked identically).</param>
/// <param name="ProductId">Required for <c>kind = product</c>; the short-id form is deliberately not accepted.</param>
public sealed record PrepareShareRequest(string? Kind, string? ShopSlug, Guid? ProductId = null);

/// <summary>Response body of <c>POST /api/v1/telegram/prepared-share</c>.</summary>
/// <param name="PreparedMessageId">Single-use id to hand to <c>WebApp.shareMessage</c> immediately.</param>
/// <param name="ExpiresAt">Informational; Telegram expires the id and the client must never cache it.</param>
public sealed record PreparedShareDto(string PreparedMessageId, DateTimeOffset? ExpiresAt = null);

/// <summary>
/// Builds a Telegram prepared inline message for a storefront product or shop (ADR D-W2-3 / D-W2-4).
/// </summary>
/// <remarks>
/// <para>
/// The caller is always an authenticated Telegram user: <c>telegram_user_id</c> comes from the JWT only
/// (<see cref="ICurrentUser.TelegramUserId"/>), never from the request body, so the Bot API result cannot be
/// bound to a victim's account.
/// </para>
/// <para>
/// Escaping rule (D-W2-4): <c>InlineQueryResultArticle.title</c> is plain text and is sent raw;
/// <c>input_message_content.message_text</c> is HTML, so every interpolated value — including the href —
/// goes through <see cref="WebUtility.HtmlEncode(string)"/>. The link itself is never composed here, only taken
/// from <see cref="MiniAppLinkBuilder"/>.
/// </para>
/// </remarks>
public sealed class PreparedShareService
{
    /// <summary>Problem code shared by every server-side reason the share cannot be produced.</summary>
    public const string ShareUnavailableCode = "share_unavailable";

    public const string ProductKind = "product";
    public const string ShopKind = "shop";

    /// <summary>Bot API limit for <c>InlineQueryResultArticle.id</c>.</summary>
    public const int MaxArticleIdLength = 64;

    private readonly IAppDbContext _db;
    private readonly ICurrentUser _currentUser;
    private readonly IStorefrontTenantSetter _storefrontTenant;
    private readonly IClock _clock;
    private readonly MiniAppLinkBuilder _miniAppLinks;
    private readonly ITelegramPreparedMessageSender _sender;
    private readonly ILogger<PreparedShareService> _logger;

    public PreparedShareService(
        IAppDbContext db,
        ICurrentUser currentUser,
        IStorefrontTenantSetter storefrontTenant,
        IClock clock,
        MiniAppLinkBuilder miniAppLinks,
        ITelegramPreparedMessageSender sender,
        ILogger<PreparedShareService>? logger = null)
    {
        _db = db;
        _currentUser = currentUser;
        _storefrontTenant = storefrontTenant;
        _clock = clock;
        _miniAppLinks = miniAppLinks;
        _sender = sender;
        _logger = logger ?? NullLogger<PreparedShareService>.Instance;
    }

    public async Task<PreparedShareDto> PrepareAsync(
        PrepareShareRequest request,
        CancellationToken cancellationToken = default)
    {
        var telegramUserId = _currentUser.TelegramUserId
            ?? throw new UnauthorizedAccessException("The access token carries no telegram_user_id claim.");

        var kind = ParseKind(request.Kind);
        var productId = kind == ProductKind ? RequireProductId(request.ProductId) : (Guid?)null;

        var shop = await FindActiveShopAsync(request.ShopSlug, cancellationToken).ConfigureAwait(false);

        // Pin the server-resolved shop for the tenant-filtered reads below, exactly like
        // StorefrontTenantFilter does for /storefront/{shopSlug}. The caller's own tenant_id claim must
        // never widen the product lookup — a merchant of shop A may share a product of shop B, and a
        // customer token carries no tenant at all.
        _storefrontTenant.SetStorefrontTenant(shop.Id);

        var (targetId, title, messageText) = kind == ProductKind
            ? await BuildProductMessageAsync(shop, productId!.Value, cancellationToken).ConfigureAwait(false)
            : BuildShopMessage(shop);

        var command = new PreparedInlineMessageCommand(
            telegramUserId,
            BuildArticleId(kind, targetId),
            title,
            messageText);

        var saved = await _sender.SaveAsync(command, cancellationToken).ConfigureAwait(false);

        return new PreparedShareDto(saved.PreparedMessageId, saved.ExpiresAt);
    }

    private async Task<(Guid TargetId, string Title, string MessageText)> BuildProductMessageAsync(
        Tenant shop,
        Guid productId,
        CancellationToken cancellationToken)
    {
        var visibility = await StorefrontCategoryVisibility.LoadAsync(
            _db.Categories, shop.Id, _logger, cancellationToken).ConfigureAwait(false);
        var visibleIds = visibility.VisibleIds();
        var product = await _db.Products
            .AsNoTracking()
            // v0.7.0 §3.1: a shared variant product names its cheapest variant as «from X» and lists up to
            // ten display-only rows — labels and prices only, never a variant id or link.
            .Include(p => p.Variants)
            .FirstOrDefaultAsync(p => p.Id == productId && p.IsActive && visibleIds.Contains(p.CategoryId), cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("product_not_found", "Product was not found.");

        // A null link means the product link is unusable — a mis-configured bot username or Mini App short
        // name. The 512-character startapp budget cannot be exhausted by any legal shop slug (3..40), so
        // there is no "slug too long" outcome for real input. There is no fallback to a shop link either:
        // the request fails closed as 503 share_unavailable (ADR D-W2-4) and the client keeps its legacy
        // share path.
        var url = _miniAppLinks.BuildProductLink(shop.Slug, product.Id)
            ?? throw Unavailable("The Mini App product link is not configured.");

        var isPersian = string.Equals(shop.DefaultLanguage, "fa", StringComparison.OrdinalIgnoreCase);
        var labels = Merchant.ChannelCaptionLabels.For(isPersian);
        var orderedVariants = product.Variants
            .OrderBy(variant => variant.SortOrder)
            .ThenBy(variant => variant.Label, StringComparer.Ordinal)
            .ToList();
        var displayVariants = orderedVariants.Where(variant => variant.IsActive).ToList();
        if (displayVariants.Count == 0)
        {
            displayVariants = orderedVariants;
        }

        var cheapestVariant = displayVariants.Count > 0
            ? displayVariants
                .OrderBy(variant => VariantPricing.EffectivePrice(variant.Price, product.Price))
                .ThenBy(variant => variant.SortOrder)
                .First()
            : null;

        // v0.9.0 Axis 2 §2.3: «از X» only when the effective prices actually differ.
        var effectivePrices = displayVariants
            .Select(variant => VariantPricing.EffectivePrice(variant.Price, product.Price))
            .ToList();
        var hasPriceRange = effectivePrices.Count > 0 &&
            VariantPricing.HasPriceRange(effectivePrices.Min(), effectivePrices.Max());
        var priceLine = cheapestVariant is null || !hasPriceRange
            ? FormatPrice(
                cheapestVariant is null
                    ? product.Price
                    : VariantPricing.EffectivePrice(cheapestVariant.Price, product.Price),
                shop.Currency,
                isPersian)
            : $"{labels.FromPricePrefix} {FormatPrice(VariantPricing.EffectivePrice(cheapestVariant.Price, product.Price), shop.Currency, isPersian)}";

        var messageText = $"{Anchor(url, product.Name)}\n{WebUtility.HtmlEncode(priceLine)}";
        foreach (var variant in orderedVariants.Take(Merchant.ChannelPublishCaptionBuilder.MaxVariantRows))
        {
            var value = variant.Stock <= 0
                ? labels.SoldOutLabel
                : FormatPrice(
                    VariantPricing.EffectivePrice(variant.Price, product.Price), shop.Currency, isPersian);
            messageText += $"\n{WebUtility.HtmlEncode(variant.Label)}: {WebUtility.HtmlEncode(value)}";
        }

        return (product.Id, product.Name, messageText);
    }

    private (Guid TargetId, string Title, string MessageText) BuildShopMessage(Tenant shop)
    {
        var url = _miniAppLinks.BuildShopLink(shop.Slug)
            ?? throw Unavailable("The Mini App shop link is not configured.");

        return (shop.Id, shop.Name, Anchor(url, shop.Name));
    }

    /// <summary>
    /// <c>&lt;a href="{url}"&gt;{escapedName}&lt;/a&gt;</c>. The href is encoded too: it is derived from a
    /// slug whose character set this method does not own, so encoding is what actually keeps the attribute
    /// and the element closed. For real <c>t.me</c> links <see cref="WebUtility.HtmlEncode(string)"/> is a no-op.
    /// </summary>
    private static string Anchor(string url, string name) =>
        $"<a href=\"{WebUtility.HtmlEncode(url)}\">{WebUtility.HtmlEncode(name)}</a>";

    /// <summary>
    /// Mirrors the outbox's <c>FormatAmount</c> rendering so a shared product shows the same money string
    /// as every other customer-facing message («۱٬۰۰۰ تومان»/«1,000 Toman»).
    /// </summary>
    private static string FormatPrice(decimal amount, string currency, bool isPersian) =>
        CurrencyDisplay.FormatAmount(amount, currency, isPersian);

    /// <summary>
    /// Deterministic per (kind, target, UTC day): at most <see cref="MaxArticleIdLength"/> characters
    /// (11 + 32 + 1 + 8 for a product, 8 + 32 + 1 + 8 for a shop).
    /// </summary>
    private string BuildArticleId(string kind, Guid targetId)
    {
        var day = _clock.UtcNow.UtcDateTime.ToString("yyyyMMdd", CultureInfo.InvariantCulture);
        return $"ps_{kind}_{targetId:N}_{day}";
    }

    private async Task<Tenant> FindActiveShopAsync(string? rawSlug, CancellationToken cancellationToken)
    {
        var slug = rawSlug?.Trim().ToLowerInvariant();

        // A blank slug is treated exactly like an unknown one: the response must not distinguish
        // "malformed" from "does not exist" (ADR-0003 §3.1, no slug-existence oracle).
        if (string.IsNullOrEmpty(slug))
        {
            throw new NotFoundException("shop_not_found", "Shop was not found.");
        }

        return await _db.Tenants
            .AsNoTracking()
            .FirstOrDefaultAsync(t => t.Slug == slug && t.IsActive, cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("shop_not_found", "Shop was not found.");
    }

    private static string ParseKind(string? rawKind)
    {
        var kind = rawKind?.Trim().ToLowerInvariant();

        return kind switch
        {
            ProductKind => ProductKind,
            ShopKind => ShopKind,
            _ => throw new DomainException(
                "invalid_share_kind",
                $"kind must be '{ProductKind}' or '{ShopKind}'."),
        };
    }

    private static Guid RequireProductId(Guid? productId) =>
        productId is { } id && id != Guid.Empty
            ? id
            : throw new DomainException(
                "product_id_required",
                $"productId is required when kind is '{ProductKind}'.");

    private static DomainException Unavailable(string message) =>
        new(ShareUnavailableCode, message);
}
