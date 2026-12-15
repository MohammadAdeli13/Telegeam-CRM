using Microsoft.AspNetCore.Http.HttpResults;
using TelegramCrm.Api.Infrastructure;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Digital;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Api.Endpoints;

/// <summary>
/// Buyer-facing digital delivery (v0.6.0-contract §8.2, routes 18–20): resend the DM, mint a short-lived download token
/// and serve the file itself.
/// </summary>
/// <remarks>
/// The download route is anonymous by design — the token <em>is</em> the credential, 32 random bytes that live for two
/// minutes and are bound to one delivery row. The response is always an attachment with the stored content type,
/// <c>nosniff</c>, <c>no-store</c> and a sandbox CSP (§5.3), so a hostile file can never execute in the API origin.
/// </remarks>
public static class PublicDigitalEndpoints
{
    public static IEndpointRouteBuilder MapPublicDigitalEndpoints(this IEndpointRouteBuilder app)
    {
        var shop = app.MapGroup("/api/v1/storefront/{shopSlug}")
            .WithTags("Storefront.DigitalDelivery")
            .AddEndpointFilter<StorefrontTenantFilter>();

        shop.MapPost("/orders/{orderId:guid}/digital-delivery/resend-telegram", ResendAsync)
            .WithName("Storefront_DigitalDelivery_ResendTelegram")
            .WithSummary("Re-send the delivered codes/file to the buyer's Telegram chat; three times per hour at most.")
            .RequireAuthorization()
            .Produces<ResendDigitalDeliveryResult>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .ProducesProblem(StatusCodes.Status503ServiceUnavailable);

        shop.MapPost("/orders/{orderId:guid}/digital-delivery/{deliveryId:guid}/download-token", MintDownloadTokenAsync)
            .WithName("Storefront_DigitalDelivery_DownloadToken")
            .WithSummary("Mint a two-minute single-use download token for one delivered file.")
            .RequireAuthorization()
            .Produces<DigitalDownloadTokenDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict);

        app.MapGet("/api/v1/public/digital-downloads/{token}", DownloadAsync)
            .WithTags("Public.DigitalDelivery")
            .AllowAnonymous()
            .WithName("Public_DigitalDelivery_Download")
            .WithSummary("Download a delivered file with a token from .../download-token.")
            .Produces(StatusCodes.Status200OK, contentType: "application/octet-stream")
            .ProducesProblem(StatusCodes.Status404NotFound);

        return app;
    }

    private static async Task<Ok<ResendDigitalDeliveryResult>> ResendAsync(
        string shopSlug,
        Guid orderId,
        DigitalDeliveryService service,
        ICurrentUser currentUser,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var result = await service
            .ResendAsync(orderId, RequireTelegramUserId(currentUser), cancellationToken)
            .ConfigureAwait(false);

        return TypedResults.Ok(result);
    }

    private static async Task<Ok<DigitalDownloadTokenDto>> MintDownloadTokenAsync(
        string shopSlug,
        Guid orderId,
        Guid deliveryId,
        DigitalDeliveryService service,
        ICurrentUser currentUser,
        CancellationToken cancellationToken)
    {
        _ = shopSlug;
        var token = await service
            .MintDownloadTokenAsync(orderId, deliveryId, RequireTelegramUserId(currentUser), cancellationToken)
            .ConfigureAwait(false);

        return TypedResults.Ok(token);
    }

    private static async Task<IResult> DownloadAsync(
        string token,
        DigitalDeliveryService service,
        HttpContext httpContext,
        CancellationToken cancellationToken)
    {
        var content = await service.OpenDownloadAsync(token, cancellationToken).ConfigureAwait(false);

        var headers = httpContext.Response.Headers;
        var encodedName = Uri.EscapeDataString(content.FileName);
        headers["Content-Disposition"] = $"attachment; filename*=UTF-8''{encodedName}";
        headers["Content-Type"] = content.ContentType;
        headers["Cache-Control"] = "no-store, max-age=0";
        headers["X-Content-Type-Options"] = "nosniff";
        headers["Content-Security-Policy"] = "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'";
        headers["Referrer-Policy"] = "no-referrer";

        httpContext.Response.ContentLength = content.SizeBytes;

        return TypedResults.Stream(content.Content, content.ContentType);
    }

    /// <summary>
    /// The buyer identity for routes 18–19. Authorisation guarantees a token, but a non-TMA principal carries no chat id;
    /// treating that as a missing order keeps the existence of foreign orders invisible (§5.2).
    /// </summary>
    private static long RequireTelegramUserId(ICurrentUser currentUser) =>
        currentUser.TelegramUserId
        ?? throw new NotFoundException("order_not_found", "This order was not found.");
}
