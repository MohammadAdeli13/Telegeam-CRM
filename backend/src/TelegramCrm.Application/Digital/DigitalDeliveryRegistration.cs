using Microsoft.Extensions.DependencyInjection;

namespace TelegramCrm.Application.Digital;

/// <summary>
/// Service registration for the v0.6.0 digital-delivery slice (LANE B2).
/// </summary>
/// <remarks>
/// Kept beside the feature instead of in <c>Infrastructure/DependencyInjection.cs</c> so the lane owns its own wiring.
/// The orchestrator only has to add one line to the API's composition root:
/// <code>builder.Services.AddV060DigitalDelivery();</code>
/// after the infrastructure registrations (it needs <c>IAppDbContext</c>, <c>ITenantContext</c>, <c>IClock</c>,
/// <c>IFileStorageService</c>, <c>ITelegramBotSender</c>, <c>MiniAppLinkBuilder</c> and <c>IStockLifecycleService</c>,
/// all of which already exist).
/// </remarks>
public static class DigitalDeliveryRegistration
{
    public static IServiceCollection AddV060DigitalDelivery(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        services.AddScoped<DigitalConfigService>();
        services.AddScoped<DigitalCodeService>();
        services.AddScoped<DigitalDeliveryService>();
        services.AddScoped<DigitalDeliveryNotifier>();

        // The order pipeline only sees the small trigger seam; it resolves to the same scoped engine instance.
        services.AddScoped<IDigitalDeliveryTrigger>(sp => sp.GetRequiredService<DigitalDeliveryService>());

        // Both are process-local state (token cache, resend throttle) and must outlive a request.
        services.AddSingleton<IDigitalDownloadTokenStore, DigitalDownloadTokenStore>();
        services.AddSingleton<DigitalResendLimiter>();

        return services;
    }
}
