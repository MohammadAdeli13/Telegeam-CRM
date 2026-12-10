using TelegramCrm.Api.Infrastructure;
using TelegramCrm.Application.Storefront;

namespace TelegramCrm.Api.Endpoints;

/// <summary>
/// Public, cache-friendly share landing pages (v0.3.0-b7 §1.2). These live at the root — not under
/// <c>/api</c> — because they are the URL a merchant pastes into a chat; the Mini App gate exempts the
/// narrow <c>/share</c> prefix.
/// </summary>
public static class SharePageEndpoints
{
    public const string DefaultIconRoute = "/share/assets/jaras-default.png";

    public static IEndpointRouteBuilder MapSharePageEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/share")
            .WithTags("Share")
            .AllowAnonymous();

        group.MapGet("/s/{slug}", GetSharePageAsync)
            .WithName("Share_ShopPage")
            .WithSummary("Open Graph landing page for a shared shop link.")
            .Produces(StatusCodes.Status200OK, contentType: "text/html")
            .Produces(StatusCodes.Status404NotFound);

        group.MapGet("/assets/jaras-default.png", GetDefaultIcon)
            .WithName("Share_DefaultIcon")
            .WithSummary("Built-in JARAS icon used when a shop has no logo.")
            .Produces(StatusCodes.Status200OK, contentType: "image/png")
            .Produces(StatusCodes.Status404NotFound);

        return app;
    }

    private static async Task<IResult> GetSharePageAsync(
        string slug,
        SharePageService service,
        HttpContext context,
        IConfiguration configuration,
        CancellationToken cancellationToken)
    {
        var publicBaseUrl = PublicBaseUrlResolver.Resolve(context, configuration);
        var isCrawler = IsTelegramCrawler(context.Request.Headers.UserAgent.ToString());
        var page = await service.BuildAsync(slug, publicBaseUrl, isCrawler, cancellationToken).ConfigureAwait(false);
        if (page is null)
        {
            // Same masking as the public QR surface: no name, no reason, no body.
            return TypedResults.StatusCode(StatusCodes.Status404NotFound);
        }

        context.Response.Headers.CacheControl = "public, max-age=300";
        return TypedResults.Content(page.Html, "text/html; charset=utf-8");
    }

    private static IResult GetDefaultIcon(HttpContext context)
    {
        var path = SharePageService.ResolveDefaultIconFile();
        if (path is null)
        {
            return TypedResults.StatusCode(StatusCodes.Status404NotFound);
        }

        context.Response.Headers.CacheControl = "public, max-age=86400";
        return TypedResults.PhysicalFile(path, "image/png");
    }

    /// <summary>Telegram's link crawler identifies itself as <c>TelegramBot (like TwitterBot)</c>.</summary>
    internal static bool IsTelegramCrawler(string? userAgent) =>
        !string.IsNullOrEmpty(userAgent) && userAgent.Contains("TelegramBot", StringComparison.OrdinalIgnoreCase);
}
