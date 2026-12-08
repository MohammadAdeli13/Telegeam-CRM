using System.Globalization;
using System.Net;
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

    /// <summary>The anchor text of the caption's deep link (product-facing Persian copy, as specified).</summary>
    public const string DeepLinkLabel = "لینک ورود مستقیم";

    /// <summary>English twin of <see cref="DeepLinkLabel"/> for shops whose default language is not Persian.</summary>
    public const string OpenLinkLabel = "Open in the app";

    private readonly IFileStorageService _storage;
    private readonly MiniAppLinkBuilder _miniAppLinks;
    private readonly ITelegramPreparedMessageSender _sender;
    private readonly ICurrentUser _currentUser;
    private readonly ILogger<MerchantShareService> _logger;

    public MerchantShareService(
        IAppDbContext db,
        ITenantContext tenantContext,
        IClock clock,
        IFileStorageService storage,
        MiniAppLinkBuilder miniAppLinks,
        ITelegramPreparedMessageSender sender,
        ICurrentUser currentUser,
        ILogger<MerchantShareService> logger)
        : base(db, tenantContext, clock)
    {
        _storage = storage;
        _miniAppLinks = miniAppLinks;
        _sender = sender;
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
        var tenantId = TenantId;

        var shop = await Db.Tenants
            .AsNoTracking()
            .Where(t => t.Id == tenantId)
            .Select(t => new { t.Slug, t.Currency, t.DefaultLanguage, t.DefaultProductImageStoragePath })
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        var product = await Db.Products
            .AsNoTracking()
            .Where(p => p.Id == productId && p.IsActive)
            .Select(p => new
            {
                p.Id,
                p.Name,
                p.Price,
                PrimaryImagePath = p.Images
                    .OrderByDescending(i => i.IsPrimary)
                    .ThenBy(i => i.SortOrder)
                    .Select(i => i.StoragePath)
                    .FirstOrDefault(),
            })
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false)
            ?? throw ProductNotFound(productId);

        var deepLink = _miniAppLinks.BuildProductLink(shop?.Slug, product.Id)
            ?? throw new DomainException("share_unavailable", "The Mini App product link is not configured.");

        var isPersian = string.Equals(shop?.DefaultLanguage, "fa", StringComparison.OrdinalIgnoreCase);
        var priceLabel = CurrencyDisplay.FormatAmount(product.Price, shop?.Currency ?? "IRT", isPersian);
        // The anchor label follows the shop language: a fixed Persian label inside an English caption is the
        // one piece of the post the merchant cannot edit around.
        var linkLabel = isPersian ? DeepLinkLabel : OpenLinkLabel;

        // Relative on purpose: this deployment has no absolute public media base, and the value is only ever used for
        // the in-panel preview and the download control — it never reaches the Bot API (ADR-0008 §5).
        var imagePath = product.PrimaryImagePath ?? shop?.DefaultProductImageStoragePath;
        var imageUrl = string.IsNullOrWhiteSpace(imagePath) ? null : _storage.GetPublicUrl(imagePath);

        // Every interpolated value goes through HtmlEncode: the title is merchant-controlled free text and the href is
        // derived from a slug whose character set this method does not own, so encoding is what keeps the attribute
        // and the <b> element closed. For real t.me links HtmlEncode is a no-op.
        var captionHtml = string.Create(
            CultureInfo.InvariantCulture,
            $"<b>{WebUtility.HtmlEncode(product.Name)}</b>\n{WebUtility.HtmlEncode(priceLabel)}\n<a href=\"{WebUtility.HtmlEncode(deepLink)}\">{WebUtility.HtmlEncode(linkLabel)}</a>");

        // Plain-text twin for «کپی متن پست»: without anchors the URL itself has to carry the link.
        var captionText = string.Create(
            CultureInfo.InvariantCulture,
            $"{product.Name}\n{priceLabel}\n{deepLink}");

        var (prepared, preparedMessageId, expiresAt) = await PrepareAsync(
                productId,
                product.Name,
                captionHtml,
                cancellationToken)
            .ConfigureAwait(false);

        return new ChannelPostDto(
            product.Name,
            priceLabel,
            imageUrl,
            deepLink,
            captionHtml,
            captionText,
            prepared,
            preparedMessageId,
            expiresAt);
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
}

/// <summary>One rendered QR code: the payload that was encoded and the SVG that encodes it.</summary>
/// <param name="Payload">The Mini App deep link the QR encodes (assertable without decoding the matrix).</param>
/// <param name="Svg">The complete SVG document.</param>
public sealed record QrDocument(string Payload, string Svg);
