using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Auth;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Coupons;
using TelegramCrm.Application.Features;
using TelegramCrm.Application.Idempotency;
using TelegramCrm.Application.Inventory;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Application.Merchants;
using TelegramCrm.Application.Orders;
using TelegramCrm.Application.Orders.TrackingImport;
using TelegramCrm.Application.Staff;
using TelegramCrm.Application.Storefront;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Infrastructure.Auth;
using TelegramCrm.Infrastructure.Orders;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.Infrastructure.Persistence.Seeding;
using TelegramCrm.Infrastructure.Storage;
using TelegramCrm.Infrastructure.Telegram;

namespace TelegramCrm.Infrastructure;

/// <summary>Composition root for the infrastructure module.</summary>
public static class DependencyInjection
{
    public static IServiceCollection AddInfrastructure(
        this IServiceCollection services,
        IConfiguration configuration)
    {
        services.Configure<JwtOptions>(configuration.GetSection(JwtOptions.SectionName));
        services.Configure<TelegramAuthOptions>(configuration.GetSection(TelegramAuthOptions.SectionName));
        services.Configure<FileStorageOptions>(configuration.GetSection(FileStorageOptions.SectionName));
        services.Configure<TelegramBotOptions>(options =>
        {
            configuration.GetSection(TelegramBotOptions.SectionName).Bind(options);

            // Deployment overrides (the names the infrastructure contract fixes).
            ApplyEnvironmentOverride(configuration, "TELEGRAM_BOT_USERNAME", value => options.BotUsername = value);
            ApplyEnvironmentOverride(configuration, "TELEGRAM_MINIAPP_SHORT_NAME", value => options.MiniAppShortName = value);
            ApplyEnvironmentOverride(configuration, "TELEGRAM_MINI_APP_BASE_URL", value => options.MiniAppBaseUrl = value);
            ApplyEnvironmentOverride(configuration, "TELEGRAM_API_BASE_URL", value => options.ApiBaseUrl = value);
        });
        services.Configure<OrderLifecycleOptions>(configuration.GetSection(OrderLifecycleOptions.SectionName));

        // v0.4.0-contract §2.1 — deployment-wide kill switch for tenant feature flags. Absent section means
        // «enabled», i.e. flags are honoured; a missing section must never switch features off by accident.
        // Resolved from the container (not snapshotted at registration time) so the value seen by the running host
        // is the final, fully-merged configuration — and so a test host can override it.
        services.AddSingleton<FeaturesOptions>(sp =>
            sp.GetRequiredService<IConfiguration>()
                .GetSection(FeaturesOptions.SectionName)
                .Get<FeaturesOptions>() ?? new FeaturesOptions());

        services.AddHttpContextAccessor();
        services.AddSingleton<IClock, SystemClock>();

        services.AddScoped<HttpTenantContext>();
        services.AddScoped<ITenantContext>(sp => sp.GetRequiredService<HttpTenantContext>());
        services.AddScoped<IStorefrontTenantSetter>(sp => sp.GetRequiredService<HttpTenantContext>());
        services.AddScoped<ISystemTenantSetter>(sp => sp.GetRequiredService<HttpTenantContext>());

        services.AddScoped<ICurrentUser, HttpCurrentUser>();
        services.AddScoped<TenantGuardInterceptor>();

        services.AddScoped<CrmDbContext>(sp =>
        {
            var options = new DbContextOptionsBuilder<CrmDbContext>()
                .UseNpgsql(configuration.GetConnectionString("DefaultConnection"))
                .AddInterceptors(sp.GetRequiredService<TenantGuardInterceptor>())
                .Options;

            return new CrmDbContext(options, sp.GetRequiredService<ITenantContext>());
        });

        services.AddScoped<IAppDbContext>(sp => sp.GetRequiredService<CrmDbContext>());
        services.AddScoped<IGlobalTaxonomySeeder, GlobalTaxonomySeeder>();
        services.AddScoped<TelegramCrm.Infrastructure.Taxonomy.GlobalTaxonomyService>();
        services.AddScoped<TelegramCrm.Infrastructure.Taxonomy.ITaxonomyBackfillPipeline, TelegramCrm.Infrastructure.Taxonomy.TaxonomyBackfillPipeline>();

        services.AddScoped<IJwtTokenService, JwtTokenService>();
        services.AddScoped<TelegramInitDataValidator>();
        services.AddScoped<AuthService>();
        services.AddScoped<MerchantService>();
        services.AddScoped<CreateMerchantRequestValidator>();

        // Merchant back-office.
        services.AddScoped<MerchantShopService>();
        services.AddScoped<IStaffService, StaffService>();
        services.AddScoped<CurrencyChangeService>();
        services.AddScoped<ShippingMethodService>();
        services.AddScoped<CategoryService>();
        services.AddScoped<ProductService>();
        services.AddScoped<ProductAttributeValueService>();
        services.AddScoped<ProductVariantService>();
        services.AddScoped<ProductImageService>();
        services.AddScoped<BulkDiscountService>();
        services.AddScoped<MerchantShareService>();
        services.AddScoped<MerchantShopShareService>();
        services.AddScoped<SharePageService>();
        services.AddScoped<IPublicMediaUrlBuilder, PublicMediaUrlBuilder>();
        services.AddScoped<CustomerService>();
        services.AddScoped<ShopSettingService>();

        services.AddScoped<UpdateMerchantShopRequestValidator>();
        services.AddScoped<CreateShippingMethodRequestValidator>();
        services.AddScoped<UpdateShippingMethodRequestValidator>();
        services.AddScoped<CreateCategoryRequestValidator>();
        services.AddScoped<UpdateCategoryRequestValidator>();
        services.AddScoped<CreateProductRequestValidator>();
        services.AddScoped<UpdateProductRequestValidator>();
        services.AddScoped<UpsertProductVariantRequestValidator>();
        services.AddScoped<ReorderProductVariantsRequestValidator>();
        services.AddScoped<StockAdjustRequestValidator>();
        services.AddScoped<BulkCreateVariantsRequestValidator>();
        services.AddScoped<CreateProductVariantRequestValidator>();
        services.AddScoped<BulkVariantOptionDtoValidator>();
        services.AddScoped<UpdateProductImageRequestValidator>();
        services.AddScoped<CreateCustomerRequestValidator>();
        services.AddScoped<UpdateCustomerRequestValidator>();
        services.AddScoped<CreateTagRequestValidator>();
        services.AddScoped<AttachTagRequestValidator>();
        services.AddScoped<UpdateSettingsRequestValidator>();

        // Orders, Storefront & Telegram Bot.
        services.AddScoped<OrderService>();
        services.AddScoped<IOrderTrackingWriter>(sp => sp.GetRequiredService<OrderService>());
        services.AddScoped<OrderBulkStatusService>();
        services.AddScoped<OrderPrintDataService>();
        services.AddSingleton<IOrderPrintDocumentPdfRenderer, OrderPrintDocumentPdfRenderer>();
        services.AddScoped<OrderPrintDocumentService>();
        services.AddScoped<TrackingImportService>();

        // v0.4.0-contract §2.1/§2.2 — tenant feature flags and persistent idempotency.
        services.AddScoped<FeatureFlagService>();
        services.AddScoped<IdempotencyService>();

        // v0.4.0-contract §4 — channel ingestion (B2).
        services.AddScoped<ChannelIngestionService>();
        services.AddScoped<ChannelDraftFinalizer>();
        services.AddScoped<ChannelDraftExpiryProcessor>();
        services.AddScoped<ChannelDraftService>();

        // v0.4.0-contract §5 — channel publishing and caption sync (B3).
        services.AddScoped<ChannelPublishService>();
        services.AddScoped<ChannelCaptionSyncService>();
        services.AddScoped<ChannelPostWorker>();
        services.AddScoped<CustomerAddressService>();
        services.AddScoped<StorefrontService>();

        // v0.6.0 §1/§4 — buyer wishlist, back-in-stock subscriptions and the shared stock-change hook.
        services.AddScoped<IStockLifecycleService, StockLifecycleService>();
        services.AddScoped<FavoritesService>();
        services.AddScoped<BackInStockService>();

        services.AddScoped<CouponService>();
        services.AddScoped<CouponPreviewService>();
        services.AddScoped<TmaRedirectService>();
        services.AddScoped<PublicQrService>();
        services.AddScoped<TelegramWebhookService>();
        services.AddScoped<PreparedShareService>();

        // Mini App link composition is configuration-only, so one instance serves the whole app.
        services.AddSingleton(sp =>
        {
            var options = sp.GetRequiredService<IOptions<TelegramBotOptions>>().Value;
            return new MiniAppLinkBuilder(
                options.BotUsername,
                options.MiniAppShortName,
                sp.GetRequiredService<ILogger<MiniAppLinkBuilder>>());
        });

        services.AddScoped<UpdateOrderStatusRequestValidator>();
        services.AddScoped<PaymentDecisionRequestValidator>();
        services.AddScoped<CancelOrderRequestValidator>();
        services.AddScoped<BulkOrderStatusRequestValidator>();
        services.AddScoped<BulkOrderStatusPreviewRequestValidator>();
        services.AddScoped<UpdateOrderTrackingRequestValidator>();
        services.AddScoped<OrderPrintDataRequestValidator>();
        services.AddScoped<ValidateCartRequestValidator>();
        services.AddScoped<PlaceOrderRequestValidator>();
        services.AddScoped<CreateCouponRequestValidator>();
        services.AddScoped<UpdateCouponRequestValidator>();
        services.AddScoped<CouponPreviewRequestValidator>();
        services.AddScoped<CreateCustomerAddressRequestValidator>();
        services.AddScoped<UpdateCustomerAddressRequestValidator>();

        // Bot API URLs contain the token. Keep the SDK-owned transport: DI must not resolve the
        // optional HttpClient argument from IHttpClientFactory, whose default handlers log URLs.
        services.AddSingleton<ITelegramBotSender>(sp => new TelegramBotSender(
            sp.GetRequiredService<IOptions<TelegramBotOptions>>(),
            sp.GetRequiredService<IConfiguration>(),
            httpClient: null,
            logger: sp.GetRequiredService<ILogger<TelegramBotSender>>()));

        // Prepared-share transport (ADR D-W2-3): raw HttpClient with a hard 5 s budget and no retry, so a
        // slow Bot API degrades to 503 share_unavailable instead of holding the request open.
        //
        // RemoveAllLoggers is a security requirement, not a tidiness choice (CWE-532): the request URI is
        // https://api.telegram.org/bot{token}/savePreparedInlineMessage, and the framework's HttpClient
        // logging handlers emit that URI at Information — the default level — so leaving them in place
        // writes the bot token into application logs on every share. The sender logs its own outcomes
        // (event ids 2100-2102) without the URI, so nothing operationally useful is lost.
        services.AddHttpClient<ITelegramPreparedMessageSender, HttpTelegramPreparedMessageSender>(
                client => client.Timeout = HttpTelegramPreparedMessageSender.RequestTimeout)
            .RemoveAllLoggers();

        // On-demand Telegram-handle refresh (W6-3): one getChat read per customer per 5-minute window, from a
        // user-facing tap that must never hang — hence the 2.5 s budget and the same no-retry shape.
        //
        // RemoveAllLoggers is the same security requirement (CWE-532): the request URI is
        // https://api.telegram.org/bot{token}/getChat?chat_id=…, which the framework's HttpClient logging
        // handlers emit at Information — the default level. Without it every «چت مستقیم» tap writes the bot
        // token to the application log. The lookup logs its own outcomes (event ids 2200-2203) without the URI.
        services.AddHttpClient<ITelegramChatLookup, HttpTelegramChatLookup>(
                client => client.Timeout = HttpTelegramChatLookup.RequestTimeout)
            .RemoveAllLoggers();

        // v0.4.0-contract §4.3 — channel media downloads. Production only; the test host swaps in a fake.
        services.AddHttpClient<ITelegramMediaFetcher, HttpTelegramMediaFetcher>(
                client => client.Timeout = HttpTelegramMediaFetcher.RequestTimeout)
            .RemoveAllLoggers();

        // Process-local by design: the cooldown only bounds Bot API traffic from double taps and retry loops.
        services.AddSingleton<TelegramChatRefreshCooldown>();

        services.AddSingleton<OutboxProcessor>();
        services.AddHostedService<OutboxWorker>();
        services.AddHostedService<ChannelDraftExpiryWorker>();

        services.AddSingleton<OrderExpiryProcessor>();
        services.AddHostedService<OrderExpiryWorker>();

        services.AddScoped<IFileStorageService, LocalFileStorageService>();
        services.AddSingleton<IPrintDocumentStore, PrintDocumentStore>();

        return services;
    }

    private static void ApplyEnvironmentOverride(
        IConfiguration configuration,
        string key,
        Action<string> apply)
    {
        var value = configuration[key];
        if (!string.IsNullOrWhiteSpace(value))
        {
            apply(value);
        }
    }
}
