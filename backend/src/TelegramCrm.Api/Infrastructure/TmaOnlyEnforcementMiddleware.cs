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
/// </remarks>
public sealed class TmaOnlyEnforcementMiddleware
{
    private const string _requiredAuthMethod = "tma";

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

    public Task InvokeAsync(HttpContext context)
    {
        if (!_enforce || IsExempt(context.Request.Path) || IsTelegramMiniAppPrincipal(context.User))
        {
            return _next(context);
        }

        return WriteTelegramAuthRequiredAsync(context);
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
