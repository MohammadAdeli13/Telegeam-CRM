using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// Merchant-side share artefacts (W5, ADR-0008 §5): the shop and product QR codes, and the «پست آماده برای کانال»
/// payload built from a prepared inline message.
/// </summary>
/// <remarks>
/// <para>
/// Every read goes through the caller's tenant-filtered sets, so a product of another shop is simply absent and
/// resolves to the same masked <c>404 product_not_found</c> as a deleted one — no 403, no existence oracle.
/// </para>
/// <para>
/// A mis-configured deployment (no bot username / Mini App short name) cannot produce a link, and a QR of nothing —
/// or a channel post pointing nowhere — is worse than a truthful failure, so that case is
/// <c>503 qr_unavailable</c> / <c>503 share_unavailable</c>. Everything upstream of the Bot API call is fatal; the
/// call itself is not, because «کپی متن پست» is a complete fallback.
/// </para>
/// </remarks>
public sealed partial class MerchantShareService : MerchantServiceBase
{
    /// <summary>Bot API limit for <c>InlineQueryResultArticle.title</c>.</summary>
    public const int MaxPreparedTitleLength = 64;

    /// <summary>Bot API limit of a media caption (albums and single photos).</summary>
    public const int MaxMediaCaptionLength = 1024;

    /// <summary>Bot API limit of a text message.</summary>
    public const int MaxTextCaptionLength = 4096;

    /// <summary>The anchor text of the caption's deep link (product-facing Persian copy, as specified).</summary>
    public const string DeepLinkLabel = "مشاهده و خرید محصول";

    /// <summary>English twin of <see cref="DeepLinkLabel"/> for shops whose default language is not Persian.</summary>
    public const string OpenLinkLabel = "View & buy product";

    private readonly IFileStorageService _storage;
    private readonly MiniAppLinkBuilder _miniAppLinks;
    private readonly ITelegramPreparedMessageSender _sender;
    private readonly ITelegramBotSender _channelSender;
    private readonly CategoryService _categories;
    private readonly ICurrentUser _currentUser;
    private readonly ILogger<MerchantShareService> _logger;

    public MerchantShareService(
        IAppDbContext db,
        ITenantContext tenantContext,
        IClock clock,
        IFileStorageService storage,
        MiniAppLinkBuilder miniAppLinks,
        ITelegramPreparedMessageSender sender,
        ITelegramBotSender channelSender,
        CategoryService categories,
        ICurrentUser currentUser,
        ILogger<MerchantShareService> logger)
        : base(db, tenantContext, clock)
    {
        _storage = storage;
        _miniAppLinks = miniAppLinks;
        _sender = sender;
        _channelSender = channelSender;
        _categories = categories;
        _currentUser = currentUser;
        _logger = logger;
    }

    /// <summary>The shop QR, encoded from <see cref="MiniAppLinkBuilder.BuildShopLink"/>.</summary>
    /// <exception cref="DomainException"><c>503 qr_unavailable</c> when the Mini App link cannot be built.</exception>
    public async Task<QrDocument> BuildShopQrAsync(int size, CancellationToken cancellationToken = default)
    {
        var slug = await GetShopSlugAsync(cancellationToken).ConfigureAwait(false);
        var payload = _miniAppLinks.BuildShopLink(slug)
            ?? throw QrUnavailable("The shop Mini App link is not configured.");

        return new QrDocument(payload, QrCodeSvg.BuildSvg(payload, size));
    }

    /// <summary>The QR of one product's Mini App deep link.</summary>
    /// <exception cref="NotFoundException"><c>404 product_not_found</c> — missing, other tenant, or inactive.</exception>
    /// <exception cref="DomainException"><c>503 qr_unavailable</c> when the product link cannot be built.</exception>
    public async Task<QrDocument> BuildProductQrAsync(
        Guid productId,
        int size,
        CancellationToken cancellationToken = default)
    {
        // Inactive products are treated exactly like missing ones: a printed QR must not keep selling a product the
        // merchant has withdrawn from the storefront.
        var product = await Db.Products
            .AsNoTracking()
            .Where(p => p.Id == productId && p.IsActive)
            .Select(p => new { p.Id })
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false)
            ?? throw ProductNotFound(productId);

        var slug = await GetShopSlugAsync(cancellationToken).ConfigureAwait(false);
        var payload = _miniAppLinks.BuildProductLink(slug, product.Id)
            ?? throw QrUnavailable("The product Mini App link is not configured.");

        return new QrDocument(payload, QrCodeSvg.BuildSvg(payload, size));
    }

    /// <summary>
    /// Builds the caption for one product and, when the Bot API answers, its single-use prepared message id.
    /// </summary>
    /// <exception cref="NotFoundException"><c>404 product_not_found</c> for a missing or cross-tenant product.</exception>
    /// <exception cref="DomainException"><c>503 share_unavailable</c> when the product link cannot be built.</exception>
    public async Task<ChannelPostDto> BuildChannelPostAsync(
        Guid productId,
        CancellationToken cancellationToken = default)
    {
        var post = await BuildPostAsync(productId, cancellationToken).ConfigureAwait(false);

        var (prepared, preparedMessageId, expiresAt) = await PrepareAsync(
                productId,
                post.Title,
                post.CaptionHtml,
                cancellationToken)
            .ConfigureAwait(false);

        return ChannelPostMapper.ToDto(post, prepared, preparedMessageId, expiresAt);
    }

    /// <summary>
    /// Publishes the product post to the shop's configured Telegram channel (ADR-0009 §2.6).
    /// </summary>
    /// <exception cref="NotFoundException"><c>404 product_not_found</c> for a missing or cross-tenant product.</exception>
    /// <exception cref="DomainException"><c>400 channel_not_configured</c> when the shop has no channel.</exception>
    /// <exception cref="DomainException">
    /// <c>403 channel_permission_denied</c> / <c>400 channel_invalid</c> / <c>502 channel_send_failed</c> —
    /// the Bot API's own verdict, mapped to a stable code.
    /// </exception>
    public async Task<ChannelSendResultDto> SendToChannelAsync(
        Guid productId,
        CancellationToken cancellationToken = default)
    {
        var tenantId = TenantId;
        var channel = await Db.Tenants
            .AsNoTracking()
            .Where(t => t.Id == tenantId)
            .Select(t => t.TelegramChannel)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        var post = await BuildPostAsync(productId, cancellationToken).ConfigureAwait(false);

        if (string.IsNullOrWhiteSpace(channel))
        {
            throw new DomainException(
                "channel_not_configured",
                "The shop has no Telegram channel configured.");
        }

        var photos = new List<ChannelPhoto>();
        try
        {
            foreach (var image in post.Images.Take(10))
            {
                var stream = await _storage
                    .OpenReadAsync(tenantId, image.StoragePath, cancellationToken)
                    .ConfigureAwait(false);
                if (stream is null)
                {
                    // A missing file degrades the post to fewer photos; the result's mediaCount says what was sent.
                    LogChannelImageMissing(productId, image.StoragePath);
                    continue;
                }

                photos.Add(new ChannelPhoto(Path.GetFileName(image.StoragePath), stream));
            }

            // The body is composed once, in ChannelPostCaption, so the post published from here and the post the
            // worker publishes are the same string. A photo post carries the caption; when the complete body does not
            // fit the media limit, it carries the caption that fits and the overflow follows as ONE message with the
            // same HTML grammar (v0.4.1 §A.6). A text post has no media, so the caption becomes the message body.
            var result = await _channelSender
                .SendChannelPostAsync(channel, post.CaptionHtml, post.FollowUpHtml, photos, cancellationToken)
                .ConfigureAwait(false);

            LogChannelSent(productId, result.MediaCount);

            return new ChannelSendResultDto(result.MessageId, result.ChatTitle, result.MediaCount);
        }
        finally
        {
            foreach (var photo in photos)
            {
                await photo.Content.DisposeAsync().ConfigureAwait(false);
            }
        }
    }

    /// <summary>
    /// The full channel-post payload: title, money, effective specifications, description, images and the deep link.
    /// </summary>
    private async Task<PreparedProductPost> BuildPostAsync(Guid productId, CancellationToken cancellationToken)
    {
        var tenantId = TenantId;

        var shop = await Db.Tenants
            .AsNoTracking()
            .Where(t => t.Id == tenantId)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        var product = await Db.Products
            .AsNoTracking()
            .Include(p => p.Images)
            // v0.7.0 §3.1: the share caption is variant-aware («from X» + display rows), same as the worker post.
            .Include(p => p.Variants)
            .Where(p => p.Id == productId && p.IsActive)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false)
            ?? throw ProductNotFound(productId);

        var deepLink = _miniAppLinks.BuildProductLink(shop?.Slug, product.Id)
            ?? throw new DomainException("share_unavailable", "The Mini App product link is not configured.");

        var isPersian = string.Equals(shop?.DefaultLanguage, "fa", StringComparison.OrdinalIgnoreCase);
        var currency = shop?.Currency ?? "IRT";
        var priceLabel = CurrencyDisplay.FormatAmount(product.Price, currency, isPersian);

        // The strike-through price is the bulk-discount base when one is active, otherwise the legacy compare-at
        // price — and only while it is genuinely above the selling price.
        var compareAt = product.DiscountBasePrice ?? product.CompareAtPrice;
        compareAt = compareAt > product.Price ? compareAt : null;
        var compareAtLabel = compareAt.HasValue
            ? CurrencyDisplay.FormatAmount(compareAt.Value, currency, isPersian)
            : null;
        var discountPercent = compareAt.HasValue
            ? decimal.Round((1 - (product.Price / compareAt.Value)) * 100, 2, MidpointRounding.AwayFromZero)
            : (decimal?)null;

        var specifications = await BuildSpecificationsAsync(product, cancellationToken).ConfigureAwait(false);

        // The storefront shows the primary image first, then the remaining ones by sort order; the same order is
        // what the channel album uses.
        var images = product.Images
            .OrderByDescending(i => i.IsPrimary)
            .ThenBy(i => i.SortOrder)
            .ThenBy(i => i.Id)
            .Select(i => new PostImage(i.StoragePath, _storage.GetPublicUrl(i.StoragePath)))
            .ToArray();

        var description = product.Description?.Trim();
        var linkLabel = isPersian ? DeepLinkLabel : OpenLinkLabel;

        // The caption renders the sheet in the merchant's stored order — the order the storefront and the product
        // page use — so the prepared preview and the published post cannot disagree (triage 7.2.a). The DTO's own
        // `specifications` array keeps the category-template order that the share dialog lists; the two orders only
        // differ when the category template disagrees with the sheet the merchant authored.
        //
        // v0.4.1 §A: the content goes through the one block composer, so the post prepared here and the post the
        // worker publishes are the same string — header, quoted specifications, quoted description, CTA outside the
        // quotes, and the same follow-up when the body overflows the media caption ceiling.
        var caption = ChannelPostCaption.Compose(
            shop is null
                ? new ProductCaptionInput(
                    product.Name,
                    priceLabel,
                    compareAtLabel,
                    ChannelPublishCaptionBuilder.IsSoldOut(product),
                    ProductSpecifications.Deserialize(product.SpecificationsJson),
                    description,
                    deepLink,
                    ChannelCaptionLabels.For(isPersian))
                : ChannelPublishCaptionBuilder.Describe(product, shop, deepLink),
            MaxMediaCaptionLength);

        var imageUrl = images.FirstOrDefault()?.Url
            ?? (string.IsNullOrWhiteSpace(shop?.DefaultProductImageStoragePath)
                ? null
                : _storage.GetPublicUrl(shop.DefaultProductImageStoragePath));

        return new PreparedProductPost(
            product.Name,
            priceLabel,
            imageUrl,
            deepLink,
            caption.Html,
            caption.Text,
            caption.FollowUpHtml,
            caption.FollowUpText,
            description,
            images,
            specifications,
            compareAtLabel,
            discountPercent,
            deepLink,
            linkLabel);
    }

    /// <summary>
    /// The product's specification rows, ordered by the effective category template (root → own), with any
    /// free-form row the template does not define appended after the defined ones.
    /// </summary>
    private async Task<IReadOnlyList<ProductSpecificationDto>> BuildSpecificationsAsync(
        Domain.Entities.Product product,
        CancellationToken cancellationToken)
    {
        var rows = ProductSpecifications.Deserialize(product.SpecificationsJson);
        if (rows.Count == 0)
        {
            return [];
        }

        var category = await _categories.GetAsync(product.CategoryId, cancellationToken).ConfigureAwait(false);
        var template = category.EffectiveSpecificationTemplate;

        return template
            .SelectMany(definition => rows.Where(row =>
                string.Equals(row.Key.Trim(), definition.Key.Trim(), StringComparison.OrdinalIgnoreCase)))
            .Concat(rows.Where(row => !template.Any(definition =>
                string.Equals(row.Key.Trim(), definition.Key.Trim(), StringComparison.OrdinalIgnoreCase))))
            .ToArray();
    }

    /// <summary>
    /// Saves the prepared inline message, degrading to "caption only" on any Bot API problem.
    /// </summary>
    /// <remarks>
    /// The payload stays <c>type: "article"</c> with <c>input_message_content.message_text</c> = the escaped caption
    /// and <c>parse_mode: "HTML"</c> — the existing <see cref="ITelegramPreparedMessageSender"/> wire shape, unchanged
    /// by this wave. The user-visible cost is a channel post without the product photo; embedding one needs an
    /// absolute https media base <em>and</em> JPEG-normalised uploads, a separate change.
    /// </remarks>
    private async Task<(bool Prepared, string? Id, DateTimeOffset? ExpiresAt)> PrepareAsync(
        Guid productId,
        string title,
        string captionHtml,
        CancellationToken cancellationToken)
    {
        var telegramUserId = _currentUser.TelegramUserId;
        if (telegramUserId is null or <= 0)
        {
            // savePreparedInlineMessage is bound to a user; without the claim the caption is still returned.
            LogPreparedUnavailable(productId, "token carries no telegram_user_id claim");
            return (false, null, null);
        }

        var command = new PreparedInlineMessageCommand(
            telegramUserId.Value,
            BuildArticleId(productId),
            Truncate(title, MaxPreparedTitleLength),
            captionHtml);

        try
        {
            var saved = await _sender.SaveAsync(command, cancellationToken).ConfigureAwait(false);
            return (true, saved.PreparedMessageId, saved.ExpiresAt);
        }
        catch (DomainException exception)
        {
            LogPreparedUnavailable(productId, exception.Code);
            return (false, null, null);
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            // Any other transport failure is the same outcome for the caller: fall back to copy-text, never a 5xx.
            LogPreparedUnavailable(productId, exception.GetType().Name);
            return (false, null, null);
        }
    }

    private async Task<string?> GetShopSlugAsync(CancellationToken cancellationToken)
    {
        var tenantId = TenantId;

        return await Db.Tenants
            .AsNoTracking()
            .Where(t => t.Id == tenantId)
            .Select(t => t.Slug)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    /// <summary>
    /// Deterministic per (product, UTC day), well below the Bot API's 64-character id limit:
    /// <c>cp_{32 hex}_{8}</c> = 44.
    /// </summary>
    private string BuildArticleId(Guid productId)
    {
        var day = Clock.UtcNow.UtcDateTime.ToString("yyyyMMdd", CultureInfo.InvariantCulture);
        return $"cp_{productId:N}_{day}";
    }

    private static string Truncate(string value, int maxLength) =>
        value.Length <= maxLength ? value : value[..maxLength];

    private static NotFoundException ProductNotFound(Guid id) =>
        new("product_not_found", $"Product '{id}' was not found.");

    private static DomainException QrUnavailable(string message) => new("qr_unavailable", message);

    [LoggerMessage(
        EventId = 2300,
        Level = LogLevel.Warning,
        Message = "Prepared channel post for product {ProductId} degraded to caption-only ({Cause}).")]
    private partial void LogPreparedUnavailable(Guid productId, string cause);

    [LoggerMessage(
        EventId = 2301,
        Level = LogLevel.Information,
        Message = "Published the channel post of product {ProductId} with {MediaCount} photos.")]
    private partial void LogChannelSent(Guid productId, int mediaCount);

    [LoggerMessage(
        EventId = 2302,
        Level = LogLevel.Warning,
        Message = "A product image of {ProductId} is missing from storage ({StoragePath}); the post continues with fewer photos.")]
    private partial void LogChannelImageMissing(Guid productId, string storagePath);
}

/// <summary>One rendered QR code: the payload that was encoded and the SVG that encodes it.</summary>
/// <param name="Payload">The Mini App deep link the QR encodes (assertable without decoding the matrix).</param>
/// <param name="Svg">The complete SVG document.</param>
public sealed record QrDocument(string Payload, string Svg);

/// <summary>One product image of the channel post: the storage key and its relative public URL.</summary>
public sealed record PostImage(string StoragePath, string Url);

/// <summary>The rendered channel-post payload, shared by the preview and the publish paths.</summary>
internal sealed record PreparedProductPost(
    string Title,
    string PriceLabel,
    string? ImageUrl,
    string DeepLink,
    string CaptionHtml,
    string CaptionText,
    string? FollowUpHtml,
    string? FollowUpText,
    string? Description,
    IReadOnlyList<PostImage> Images,
    IReadOnlyList<ProductSpecificationDto> Specifications,
    string? CompareAtPriceLabel,
    decimal? DiscountPercent,
    string MiniAppProductUrl,
    string LinkLabel);
