using Microsoft.AspNetCore.Http.HttpResults;
using TelegramCrm.Api.Infrastructure;
using TelegramCrm.Application.Campaigns;

namespace TelegramCrm.Api.Endpoints;

/// <summary>
/// The buyer's promotional-message switch for one shop (v0.6.0-contract §8.3, routes 28–29).
/// </summary>
/// <remarks>
/// Grouped like every other storefront route: the slug resolves the tenant, the filter rejects an unknown or inactive
/// shop, and the bearer identity (validated <c>initData</c>) selects the customer. There is deliberately no merchant-side
/// equivalent: only the buyer may change the buyer's preference, which is why the opt-out can also be pressed in chat.
/// </remarks>
public static class NotificationPreferenceEndpoints
{
    public static IEndpointRouteBuilder MapNotificationPreferenceEndpoints(this IEndpointRouteBuilder app)
    {
        var shop = app.MapGroup("/api/v1/storefront/{shopSlug}")
            .WithTags("Storefront")
            .AddEndpointFilter<StorefrontTenantFilter>();

        shop.MapGet("/notification-preferences", GetAsync)
            .WithName("Storefront_NotificationPreferences_Get")
            .WithSummary("Whether this shop may send the signed-in customer promotional messages.")
            .RequireAuthorization()
            .Produces<NotificationPreferenceDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status404NotFound);

        shop.MapPatch("/notification-preferences", PatchAsync)
            .WithName("Storefront_NotificationPreferences_Patch")
            .WithSummary("Turn this shop's promotional messages on or off for the signed-in customer.")
            .RequireAuthorization()
            .Produces<NotificationPreferenceDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status404NotFound);

        return app;
    }

    private static async Task<Ok<NotificationPreferenceDto>> GetAsync(
        string shopSlug,
        NotificationPreferenceService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var preference = await service.GetAsync(cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(preference);
    }

    private static async Task<Ok<NotificationPreferenceDto>> PatchAsync(
        string shopSlug,
        NotificationPreferencePatchRequest request,
        NotificationPreferenceService service,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var preference = await service.PatchAsync(request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(preference);
    }
}
