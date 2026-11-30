using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using TelegramCrm.Application.Storefront;

namespace TelegramCrm.Api.Endpoints;

/// <summary>
/// Unauthenticated, non-leaking public endpoints (ADR-0003 §3.4). The whole
/// <c>/api/v1/public/**</c> prefix is exempt from the Mini App enforcement gate.
/// </summary>
public static class PublicEndpoints
{
    public static IEndpointRouteBuilder MapPublicEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/v1/public")
            .WithTags("Public")
            .AllowAnonymous();

        group.MapGet("/tma-redirect", GetTmaRedirectAsync)
            .WithName("Public_TmaRedirect")
            .WithSummary("Resolve a shop slug into a Telegram Mini App deep link.")
            .Produces<TmaRedirectDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status400BadRequest);

        return app;
    }

    private static async Task<Ok<TmaRedirectDto>> GetTmaRedirectAsync(
        TmaRedirectService service,
        HttpContext httpContext,
        CancellationToken cancellationToken,
        [FromQuery] string? shopSlug = null)
    {
        // Whether a shop is live is not a public cache key.
        httpContext.Response.Headers["Cache-Control"] = "no-store";

        var result = await service.ResolveAsync(shopSlug, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(result);
    }
}
