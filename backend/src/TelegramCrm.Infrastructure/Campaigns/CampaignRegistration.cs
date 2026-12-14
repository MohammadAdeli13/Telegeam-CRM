using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Campaigns;
using TelegramCrm.Application.Telegram;

namespace TelegramCrm.Infrastructure.Campaigns;

/// <summary>
/// Registers the v0.6.0 campaign lane (contract §10.3) in one call from the composition root.
/// </summary>
/// <remarks>
/// <para>
/// The file lives in Infrastructure rather than in <c>Application/Campaigns</c> because it must register the hosted worker
/// and the process-wide rate limiter, and <c>TelegramCrm.Application</c> does not reference
/// <c>TelegramCrm.Infrastructure</c> (and must not: the dependency runs the other way).
/// </para>
/// <para>
/// The worker is a hosted service of its own, never an <c>OutboxProcessor</c> consumer: the two transports must not share a
/// queue, a retry ladder or a shutdown.
/// </para>
/// </remarks>
public static class CampaignRegistration
{
    /// <summary>Call once: <c>builder.Services.AddV060Campaigns(builder.Configuration);</c></summary>
    public static IServiceCollection AddV060Campaigns(
        this IServiceCollection services,
        IConfiguration configuration)
    {
        services.Configure<CampaignOptions>(configuration.GetSection(CampaignOptions.SectionName));

        services.AddScoped<CampaignAudienceQuery>();
        services.AddScoped<CampaignMessageBuilder>();
        services.AddScoped<CampaignService>();
        services.AddScoped<NotificationPreferenceService>();
        services.AddScoped<CallbackQueryHandler>();

        // The budget is process-wide by definition: one bot, one 18 msg/s allowance, every tenant drawing from it.
        services.AddSingleton<CampaignRateLimiter>();

        // One instance, two faces: the host starts it as a hosted service, and tests resolve the same instance to drive a
        // single deterministic tick instead of sleeping through the timer.
        services.AddSingleton<CampaignDispatchWorker>();
        services.AddHostedService(provider => provider.GetRequiredService<CampaignDispatchWorker>());

        return services;
    }
}
