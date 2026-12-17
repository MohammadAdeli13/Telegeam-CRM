using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Authorization.Policy;
using Microsoft.AspNetCore.Mvc;

namespace TelegramCrm.Api.Authorization;

/// <summary>
/// Turns a failed <see cref="PermissionRequirement"/> into the deterministic §4.4 body instead of ASP.NET's empty 403.
/// The decision itself was already made by <see cref="PermissionAuthorizationHandler"/>; this type only serialises the
/// denial it recorded, so there is exactly one place that knows the wire shape of a permission failure.
/// </summary>
/// <remarks>
/// Every other authorization failure (an unauthenticated caller, a route that only calls
/// <c>RequireAuthorization()</c>) is delegated to the framework's default handler, which keeps today's 401 challenge
/// byte-identical for the rest of the API.
/// </remarks>
public sealed class AuthorizationProblemResultHandler : IAuthorizationMiddlewareResultHandler
{
    private readonly AuthorizationMiddlewareResultHandler _default = new();

    /// <inheritdoc />
    public async Task HandleAsync(
        RequestDelegate next,
        HttpContext context,
        AuthorizationPolicy policy,
        PolicyAuthorizationResult authorizeResult)
    {
        if (authorizeResult.Challenged || !authorizeResult.Forbidden)
        {
            await _default.HandleAsync(next, context, policy, authorizeResult).ConfigureAwait(false);
            return;
        }

        if (context.Items[PermissionAuthorizationHandler.DenialItemKey] is not PermissionDenial denial)
        {
            // Forbidden without a recorded permission denial: a different authorization feature owns this route.
            await _default.HandleAsync(next, context, policy, authorizeResult).ConfigureAwait(false);
            return;
        }

        const int status = StatusCodes.Status403Forbidden;

        var problem = new ProblemDetails
        {
            Status = status,
            Title = denial.Code == "not_a_tenant_member" ? "Not a member of this shop." : "Permission denied.",
            Detail = denial.Code == "not_a_tenant_member"
                ? "The caller has no membership in this shop."
                : "The caller is a member of this shop but lacks the required permission.",
            Instance = context.Request.Path,
        };

        problem.Extensions["code"] = denial.Code;
        if (denial.Required is not null)
        {
            // §2.3/§4.4: the only detail a denial may carry — the missing code, or "owner" for the owner-only surface.
            problem.Extensions["details"] = new Dictionary<string, object?> { ["required"] = denial.Required };
        }

        context.Response.Clear();
        context.Response.StatusCode = status;
        context.Response.ContentType = "application/problem+json";
        await context.Response.WriteAsJsonAsync(problem).ConfigureAwait(false);
    }
}
