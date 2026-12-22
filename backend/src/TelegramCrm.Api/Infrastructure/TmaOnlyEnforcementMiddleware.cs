using System.Security.Claims;
using Microsoft.Extensions.Options;
using TelegramCrm.Infrastructure.Auth;

namespace TelegramCrm.Api.Infrastructure;

/// <summary>
/// Deny-by-default Mini App gate (ADR-0003 §3.1). When
/// <see cref="AppAccessOptions.EnforceTelegramMiniAppOnly"/> is on, every request whose principal is
/// not a Telegram-issued token is refused with <c>401 telegram_auth_required</c>, except the small
/// allow-list below.
/// </summary>
/// <remarks>
/// Deny-by-default (rather than a list of protected paths) means an endpoint added later is
/// protected automatically — forgetting to register it is the realistic failure mode.
/// <para>
/// ADR-0015 §3.3 adds exactly one non-exempt escape hatch: the four public storefront GETs of a shop
/// that opted into the web catalog. It is not an entry in the allow-list — it is a per-request question
/// answered by <see cref="PublicCatalogGate"/>, so a shop that flips the flag off is closed again after at
/// most one cache lifetime. Writes and everything under <c>/api/v1/merchant/**</c> are untouched.
/// </para>
/// </remarks>
public sealed class TmaOnlyEnforcementMiddleware
{
    private const string _requiredAuthMethod = "tma";

    /// <summary>Longest slug worth asking the gate about; anything longer cannot be a real shop.</summary>
    private const int _maxSlugLength = 120;

    /// <summary>
    /// Paths that must stay reachable without a Telegram token. <c>/api/v1/health</c> is included
    /// because the container healthcheck calls it unauthenticated (ADR-0003 B-1).
    /// </summary>
    private static readonly string[] _exemptPrefixes =
    [
        "/health",
        "/api/v1/health",
        "/api/v1/auth",
        "/api/v1/public",
        "/share",
        "/api/v1/telegram/webhook",
        "/files",
        "/openapi",
        // v0.10.0 contract §4.1: the four global-taxonomy reads are JWT-only reference-data reads
        // (no tenant, no staff permission) that the merchant panel and the web admin reach outside the
        // Telegram Mini App. The routes still require a valid bearer token via RequireAuthorization();
        // only the TMA-only gate is bypassed, and only for these four paths.
        "/api/v1/taxonomy",
    ];

    private readonly RequestDelegate _next;
    private readonly bool _enforce;

    public TmaOnlyEnforcementMiddleware(
        RequestDelegate next,
        IOptions<AppAccessOptions> options)
    {
        _next = next;
        _enforce = options.Value.EnforceTelegramMiniAppOnly;
    }

    public async Task InvokeAsync(HttpContext context)
    {
        if (!_enforce || IsExempt(context.Request.Path) || IsTelegramMiniAppPrincipal(context.User))
        {
            await _next(context).ConfigureAwait(false);
            return;
        }

        if (await IsAllowedPublicCatalogReadAsync(context).ConfigureAwait(false))
        {
            await _next(context).ConfigureAwait(false);
            return;
        }

        await WriteTelegramAuthRequiredAsync(context).ConfigureAwait(false);
    }

    private static bool IsExempt(PathString path)
    {
        foreach (var prefix in _exemptPrefixes)
        {
            // StartsWithSegments is segment-aware: "/health" does not match "/healthz".
            if (path.StartsWithSegments(prefix, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }

        return false;
    }

    private static bool IsTelegramMiniAppPrincipal(ClaimsPrincipal user) =>
        user.Identity?.IsAuthenticated == true &&
        user.HasClaim(JwtTokenService.AuthMethodClaim, _requiredAuthMethod);

    /// <summary>
    /// Grants a plain-browser GET only when it is one of the four public storefront reads <em>and</em> the
    /// gate says that slug is an active, opted-in shop. Every other verb, path or failure stays denied.
    /// </summary>
    private static async Task<bool> IsAllowedPublicCatalogReadAsync(HttpContext context)
    {
        var slug = MatchPublicStorefrontGet(context.Request);
        if (slug is null)
        {
            return false;
        }

        var gate = context.RequestServices.GetRequiredService<PublicCatalogGate>();

        try
        {
            return await gate.IsPublicAsync(slug, context.RequestAborted).ConfigureAwait(false);
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            // Fail closed: a gate that cannot answer denies, it never guesses.
            return false;
        }
    }

    /// <summary>
    /// Matches exactly <c>GET /api/v1/storefront/{slug}[, /categories, /products, /products/{id}]</c> and
    /// returns the slug. No regex: the segment walk is allocation-light and cannot backtrack.
    /// </summary>
    private static string? MatchPublicStorefrontGet(HttpRequest request)
    {
        if (!HttpMethods.IsGet(request.Method))
        {
            return null;
        }

        var segments = request.Path.Value?.Split('/', StringSplitOptions.RemoveEmptyEntries);
        if (segments is null || segments.Length is < 4 or > 6)
        {
            return null;
        }

        if (!segments[0].Equals("api", StringComparison.OrdinalIgnoreCase) ||
            !segments[1].Equals("v1", StringComparison.OrdinalIgnoreCase) ||
            !segments[2].Equals("storefront", StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }

        var slug = segments[3];
        if (slug.Length is 0 or > _maxSlugLength)
        {
            return null;
        }

        return segments.Length switch
        {
            4 => slug,
            5 => segments[4].ToLowerInvariant() is "categories" or "products" ? slug : null,
            6 => segments[4].Equals("products", StringComparison.OrdinalIgnoreCase) && segments[5].Length > 0
                ? slug
                : null,
            _ => null,
        };
    }

    private static async Task WriteTelegramAuthRequiredAsync(HttpContext context)
    {
        context.Response.StatusCode = StatusCodes.Status401Unauthorized;
        context.Response.ContentType = "application/problem+json";
        context.Response.Headers["WWW-Authenticate"] = "Bearer";

        var problem = new
        {
            type = "https://tools.ietf.org/html/rfc9110#section-15.5.2",
            title = "Telegram Mini App authentication required.",
            status = StatusCodes.Status401Unauthorized,
            detail = "This endpoint is only reachable from the Telegram Mini App. Open the shop from the Telegram bot.",
            instance = context.Request.Path.Value,
            code = "telegram_auth_required",
        };

        await context.Response.WriteAsJsonAsync(problem, context.RequestAborted).ConfigureAwait(false);
    }
}
