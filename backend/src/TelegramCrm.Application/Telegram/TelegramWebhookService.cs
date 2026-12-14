using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Application.Telegram;

/// <summary>
/// Handles Telegram Bot webhook updates fast by queueing outbound replies into
/// <c>OutboxMessages</c> (contract v1.2 §4.5).
/// </summary>
/// <remarks>
/// Entry points are Mini App deep links (ADR-0003 §3.7): <c>shop_{slug}</c> opens the storefront and
/// <c>shop_{slug}__p_{token}</c> opens one product. Anything unknown degrades to the shop link, then
/// to the configured base URL — the bot must never stop answering.
/// </remarks>
public sealed partial class TelegramWebhookService
{
    public const string ShopDeepLinkPrefix = "shop_";

    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly IAppDbContext _db;
    private readonly IClock _clock;
    private readonly MiniAppLinkBuilder _miniAppLinks;
    private readonly ChannelIngestionService _channelIngestion;
    private readonly IServiceProvider _services;
    private readonly ILogger<TelegramWebhookService> _logger;

    public TelegramWebhookService(
        IAppDbContext db,
        IClock clock,
        MiniAppLinkBuilder miniAppLinks,
        ChannelIngestionService channelIngestion,
        IServiceProvider services,
        ILogger<TelegramWebhookService> logger)
    {
        _db = db;
        _clock = clock;
        _miniAppLinks = miniAppLinks;
        _channelIngestion = channelIngestion;
        _services = services;
        _logger = logger;
    }

    public async Task HandleUpdateAsync(
        TelegramWebhookUpdate update,
        string miniAppBaseUrl,
        CancellationToken cancellationToken = default)
    {
        // Inline-button presses (campaign opt-out, v0.6.0-contract §5.5) never carry a message or a channel post, so they
        // are answered before any of the ingestion and deep-link paths look at the update.
        if (update.CallbackQuery is { } callback)
        {
            // Resolved per update rather than injected: the campaign lane registers its own services, and a constructor
            // dependency here would make the whole host fail validation whenever that lane is not wired in.
            var callbacks = _services.GetRequiredService<CallbackQueryHandler>();
            await callbacks.HandleAsync(callback, cancellationToken).ConfigureAwait(false);
            return;
        }
        // Channel posts and forwarded channel content are attributed by ChannelLinks only; when the update
        // is unrelated this returns false and the /start deep-link path below stays exactly as before.
        if (await _channelIngestion.TryIngestAsync(update, cancellationToken).ConfigureAwait(false))
        {
            return;
        }

        var message = update.Message;
        if (message?.Chat is null || string.IsNullOrWhiteSpace(message.Text))
        {
            return;
        }

        var trimmed = message.Text.Trim();
        if (!trimmed.StartsWith("/start", StringComparison.OrdinalIgnoreCase))
        {
            return;
        }

        var baseUrl = miniAppBaseUrl.TrimEnd('/');
        var parts = trimmed.Split(' ', 2, StringSplitOptions.RemoveEmptyEntries);
        var startParam = parts.Length > 1 ? parts[1].Trim() : null;

        Guid? tenantId = null;
        string text;
        string buttonText;
        string webAppUrl;

        if (!string.IsNullOrEmpty(startParam) &&
            startParam.StartsWith(ShopDeepLinkPrefix, StringComparison.OrdinalIgnoreCase))
        {
            var remainder = startParam[ShopDeepLinkPrefix.Length..].Trim();
            var separatorIndex = remainder.IndexOf(MiniAppLinkBuilder.ProductStartParamSeparator, StringComparison.Ordinal);
            var slugPart = separatorIndex >= 0 ? remainder[..separatorIndex] : remainder;
            var token = separatorIndex >= 0
                ? remainder[(separatorIndex + MiniAppLinkBuilder.ProductStartParamSeparator.Length)..]
                : null;

            var slug = slugPart.Trim().ToLowerInvariant();
            var shop = await _db.Tenants
                .AsNoTracking()
                .FirstOrDefaultAsync(t => t.Slug == slug && t.IsActive, cancellationToken)
                .ConfigureAwait(false);

            if (shop is not null)
            {
                tenantId = shop.Id;
                var isPersian = string.Equals(shop.DefaultLanguage, "fa", StringComparison.OrdinalIgnoreCase);
                var shopLink = ResolveShopLink(shop.Slug, baseUrl);

                var product = await FindProductAsync(shop.Id, slug, token, cancellationToken).ConfigureAwait(false);
                var productLink = product is null
                    ? null
                    : _miniAppLinks.BuildProductLink(shop.Slug, product.Id);

                if (product is not null && productLink is not null)
                {
                    text = isPersian
                        ? $"محصول «{product.Name}» در فروشگاه {shop.Name}. برای مشاهده و ثبت سفارش دکمه زیر را بزنید."
                        : $"\"{product.Name}\" at {shop.Name}. Tap below to view it and place an order.";
                    buttonText = isPersian ? "مشاهده محصول" : "View Product";
                    webAppUrl = productLink;
                }
                else
                {
                    text = isPersian
                        ? $"به فروشگاه {shop.Name} خوش آمدید! برای مشاهده محصولات و ثبت سفارش دکمه زیر را بزنید."
                        : $"Welcome to {shop.Name}! Tap below to browse products and place an order.";
                    buttonText = isPersian ? "ورود به فروشگاه" : "Open Shop";
                    webAppUrl = shopLink;
                }
            }
            else
            {
                text = "فروشگاه مورد نظر یافت نشد. / Requested shop was not found.";
                buttonText = "Open App";
                webAppUrl = baseUrl;
            }
        }
        else
        {
            var isPersian = string.Equals(message.From?.LanguageCode, "fa", StringComparison.OrdinalIgnoreCase);
            text = isPersian
                ? "به سامانه CRM تلگرامی خوش آمدید! برای مدیریت فروشگاه یا مشاهده سفارش‌ها وارد وب‌اپ شوید."
                : "Welcome to Telegram CRM! Open the Mini App to manage your shop or view your orders.";
            buttonText = isPersian ? "باز کردن وب‌اپ" : "Open Mini App";
            webAppUrl = baseUrl;
        }

        var now = _clock.UtcNow;
        var payload = new BotReplyOutboxPayload(message.Chat.Id, text, buttonText, webAppUrl);

        _db.OutboxMessages.Add(new OutboxMessage
        {
            Type = OutboxEventTypes.BotReply,
            Payload = JsonSerializer.Serialize(payload, _json),
            OccurredAt = now,
            TenantId = tenantId,
            CreatedAt = now,
            UpdatedAt = now,
        });

        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Resolves the product half of a <c>shop_{slug}__p_{token}</c> start parameter. A missing,
    /// malformed, or cross-tenant token simply yields <c>null</c> and the caller falls back to the
    /// shop link.
    /// </summary>
    private async Task<Product?> FindProductAsync(
        Guid tenantId,
        string slug,
        string? token,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrEmpty(token) || slug.Length > MiniAppLinkBuilder.MaxProductLinkSlugLength)
        {
            return null;
        }

        if (!ProductShortId.TryDecode(token, out var productId))
        {
            LogMalformedProductToken();
            return null;
        }

        // The webhook runs without a resolved tenant, so the global filter would hide every row:
        // the tenant is filtered explicitly instead.
        return await _db.Products
            .IgnoreQueryFilters()
            .AsNoTracking()
            .FirstOrDefaultAsync(
                p => p.Id == productId && p.TenantId == tenantId && p.IsActive,
                cancellationToken)
            .ConfigureAwait(false);
    }

    private string ResolveShopLink(string slug, string baseUrl)
    {
        var link = _miniAppLinks.BuildShopLink(slug);
        if (link is not null)
        {
            return link;
        }

        LogMissingMiniAppConfig(slug);

        return $"{baseUrl}/s/{slug}";
    }

    [LoggerMessage(
        EventId = 2100,
        Level = LogLevel.Information,
        Message = "Ignoring malformed Mini App product token in a bot start parameter.")]
    private partial void LogMalformedProductToken();

    [LoggerMessage(
        EventId = 2101,
        Level = LogLevel.Warning,
        Message = "Telegram Mini App link config is missing; falling back to the web URL for shop '{Slug}'.")]
    private partial void LogMissingMiniAppConfig(string slug);
}
