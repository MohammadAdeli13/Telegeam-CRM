using Microsoft.AspNetCore.Http.HttpResults;
using TelegramCrm.Application.Telegram;

namespace TelegramCrm.Api.Endpoints;

/// <summary>
/// Telegram prepared-share endpoint (ADR D-W2-3). Authenticated with the standard Bearer JWT and deliberately
/// absent from <c>TmaOnlyEnforcementMiddleware</c>'s exemption list: the handler resolves shop and product
/// slugs, and an unauthenticated path doing that would re-open the slug-existence oracle ADR-0003 §3.1 closes.
/// </summary>
public static class PreparedShareEndpoints
{
    /// <summary>Name of the per-Telegram-user fixed-window policy registered in <c>Program.cs</c>.</summary>
    public const string RateLimitPolicy = "prepared-share";

    public static IEndpointRouteBuilder MapPreparedShareEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/v1/telegram").WithTags("Telegram");

        group.MapPost("/prepared-share", PrepareShareAsync)
            .WithName("Telegram_PreparedShare_Create")
            .WithSummary("Build a single-use Telegram prepared inline message for a product or shop.")
            .RequireAuthorization()
            .RequireRateLimiting(RateLimitPolicy)
            .Produces<PreparedShareDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status422UnprocessableEntity)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .ProducesProblem(StatusCodes.Status503ServiceUnavailable);

        return app;
    }

    private static async Task<Ok<PreparedShareDto>> PrepareShareAsync(
        PrepareShareRequest request,
        PreparedShareService service,
        CancellationToken cancellationToken)
    {
        var prepared = await service.PrepareAsync(request, cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(prepared);
    }
}
