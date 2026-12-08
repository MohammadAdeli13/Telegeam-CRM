using System.Text;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using TelegramCrm.Application.Storefront;
using TelegramCrm.Application.Telegram;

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

        foreach (var format in new[] { "svg", "png" })
        {
            var contentType = format == "png" ? "image/png" : "image/svg+xml";
            group.MapGet($"/shops/{{slug}}/qr.{format}",
                (string slug, PublicQrService service, HttpContext context, CancellationToken cancellationToken) =>
                    GetQrAsync(slug, null, format, service, context, cancellationToken))
                .WithName($"Public_ShopQr_{format}")
                .Produces(StatusCodes.Status200OK, contentType: contentType)
                .Produces(StatusCodes.Status404NotFound);
            group.MapGet($"/shops/{{slug}}/products/{{shortId}}/qr.{format}",
                (string slug, string shortId, PublicQrService service, HttpContext context, CancellationToken cancellationToken) =>
                    GetQrAsync(slug, shortId, format, service, context, cancellationToken))
                .WithName($"Public_ProductQr_{format}")
                .Produces(StatusCodes.Status200OK, contentType: contentType)
                .Produces(StatusCodes.Status404NotFound);
        }

        return app;
    }

    private static async Task<IResult> GetQrAsync(string slug, string? shortId, string format,
        PublicQrService service, HttpContext context, CancellationToken cancellationToken)
    {
        var qr = await service.ResolveAsync(slug, shortId, cancellationToken).ConfigureAwait(false);
        if (qr is null)
        {
            // No ProblemDetails, shop name, product name or reason distinguishing any of the masked misses.
            return TypedResults.StatusCode(StatusCodes.Status404NotFound);
        }
        context.Response.Headers.CacheControl = "public, max-age=86400";
        var disposition = context.Request.Query["download"] == "1" ? "attachment" : "inline";
        context.Response.Headers.ContentDisposition = $"{disposition}; filename=\"{qr.FileName}.{format}\"";
        return format == "png"
            ? TypedResults.Bytes(QrCodePng.BuildPng(qr.Payload), "image/png")
            : TypedResults.Bytes(Encoding.UTF8.GetBytes(QrCodeSvg.BuildSvg(qr.Payload)), "image/svg+xml");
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
