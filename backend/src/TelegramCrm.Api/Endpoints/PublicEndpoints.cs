using System.Text;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using TelegramCrm.Api.Infrastructure;
using TelegramCrm.Application.Orders;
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

        group.MapGet("/config", GetPublicConfig)
            .WithName("Public_Config")
            .WithSummary("Bot identity and public origin the Mini App needs before a tenant is resolved.")
            .Produces<PublicConfigDto>(StatusCodes.Status200OK);

        // A capability URL, not an id: the token is the only credential, and it is validated for shape
        // before the store is touched (ADR-0015 §2.2, appendix A.2).
        group.MapGet("/print-downloads/{token}", GetPrintDownload)
            .WithName("Public_PrintDownload")
            .WithSummary("Download a server-rendered invoice / shipping label by its short-lived token.")
            .Produces(StatusCodes.Status200OK, contentType: "text/html; charset=utf-8")
            .ProducesProblem(StatusCodes.Status404NotFound);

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

    /// <summary>
    /// Serves a stored document as a download with a locked-down header set (appendix A.2). A malformed
    /// token is answered before the store is consulted, so a wrong-length or non-base64url guess costs a
    /// string comparison and never a cache lookup.
    /// </summary>
    /// <remarks>
    /// The capability is consumed on the way out (v0.4.1-contract §C.5): the second GET of the same token —
    /// HTML or PDF alike — is the same masked 404 as a token that never existed. The CSP is attached to the
    /// HTML artefact only; a PDF is not a document the browser renders, so its headers are
    /// <c>application/pdf</c>, <c>attachment</c>, <c>nosniff</c>, <c>no-store</c>.
    /// </remarks>
    private static IResult GetPrintDownload(
        string token,
        IPrintDocumentStore store,
        HttpContext httpContext)
    {
        if (!PrintDocumentToken.IsWellFormed(token))
        {
            return PrintDownloadNotFound(httpContext);
        }

        var document = store.Take(token);
        if (document is null)
        {
            return PrintDownloadNotFound(httpContext);
        }

        var headers = httpContext.Response.Headers;
        var encodedName = Uri.EscapeDataString(document.FileName);
        headers["Content-Disposition"] =
            $"attachment; filename=\"{document.FileName}\"; filename*=UTF-8''{encodedName}";

        if (document.IsHtml)
        {
            headers["Content-Security-Policy"] =
                "sandbox; default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
        }

        headers["Cache-Control"] = "no-store, max-age=0";
        headers["X-Content-Type-Options"] = "nosniff";
        headers["Referrer-Policy"] = "no-referrer";

        return TypedResults.Bytes(document.Content, document.ContentType);
    }

    private static ProblemHttpResult PrintDownloadNotFound(HttpContext httpContext) =>
        TypedResults.Problem(
            detail: "This download link has expired or never existed. Generate a new one from the orders page.",
            instance: httpContext.Request.Path,
            statusCode: StatusCodes.Status404NotFound,
            title: "Print document not found.",
            type: "https://tools.ietf.org/html/rfc9110#section-15.5.4",
            extensions: new Dictionary<string, object?> { ["code"] = "print_download_not_found" });

    private static Ok<PublicConfigDto> GetPublicConfig(
        MiniAppLinkBuilder links,
        HttpContext httpContext,
        IConfiguration configuration)
    {
        // The bot identity is deployment configuration, not a cache key.
        httpContext.Response.Headers["Cache-Control"] = "no-store";
        return TypedResults.Ok(new PublicConfigDto(
            links.BotUsername,
            links.MiniAppShortName,
            links.BaseLink,
            PublicBaseUrlResolver.Resolve(httpContext, configuration)));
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
