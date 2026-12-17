using Microsoft.AspNetCore.Http.HttpResults;
using TelegramCrm.Api.Authorization;
using TelegramCrm.Application.Features;

namespace TelegramCrm.Api.Endpoints;

/// <summary>
/// Tenant feature-flag administration (v0.4.0-contract §2.1).
/// </summary>
/// <remarks>
/// The shop comes from the merchant token, never from the payload: a request can only ever read or write the
/// caller's own <c>Tenants.FeatureFlags</c> row. Writes are owner-only and are validated as a <em>resulting
/// map</em>, so both «turn the dependant on» and «turn its dependency off» are refused with
/// <c>feature_dependency_unmet</c>.
/// </remarks>
public static class MerchantFeatureEndpoints
{
    public static IEndpointRouteBuilder MapMerchantFeatureEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/v1/merchant/features")
            .WithTags("Merchant.Features");

        group.MapGet("/", GetAsync)
            .WithName("Merchant_Features_Get")
            .WithSummary("The shop's effective feature flags (every known key present).")
            .Produces<FeatureFlagsDto>(StatusCodes.Status200OK)
            .RequireAuthorization(PermissionPolicies.MerchantMember);

        group.MapPut("/", UpdateAsync)
            .WithName("Merchant_Features_Update")
            .WithSummary("Partially update the shop's feature flags; owner only.")
            .Produces<FeatureFlagsDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .RequireAuthorization(PermissionPolicies.OwnerOnly);

        return app;
    }

    private static async Task<Ok<FeatureFlagsDto>> GetAsync(
        FeatureFlagService features,
        CancellationToken cancellationToken)
    {
        var flags = await features.GetEffectiveAsync(cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(new FeatureFlagsDto(flags.ToDictionary()));
    }

    private static async Task<Ok<FeatureFlagsDto>> UpdateAsync(
        UpdateFeatureFlagsRequest request,
        FeatureFlagService features,
        CancellationToken cancellationToken)
    {
        // A body without «flags» is a no-op, not an error: it lets a client PATCH-by-PUT without resending the
        // whole map, and an empty update can never break a dependency.
        var changes = request.Flags ?? new Dictionary<string, bool>(StringComparer.Ordinal);

        await features.UpdateAsync(changes, cancellationToken).ConfigureAwait(false);

        // The response is the effective view, exactly like GET: under the Features:Enabled=false kill switch the
        // stored intent is kept but every flag reads as off, and the two endpoints must not disagree about that.
        var effective = await features.GetEffectiveAsync(cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(new FeatureFlagsDto(effective.ToDictionary()));
    }
}
