using System.Text.Json;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Api.Authorization;

/// <summary>
/// Marks an endpoint whose request body carries owner-only fields (§2.3), so the field guard inspects it.
/// </summary>
/// <param name="Kind">The body shape to inspect.</param>
public sealed record OwnerOnlyPayloadGuardMetadata(OwnerOnlyPayloadKind Kind);

/// <summary>
/// Field-level owner protection for the two mixed routes of contract §2.3: <c>PATCH /api/v1/merchant/shop/</c> and
/// <c>PUT /api/v1/merchant/settings/</c>.
/// </summary>
/// <remarks>
/// <para>
/// This is the second, independent control of §2.3's enforcement layer 2: the route policy (<c>owner-only</c>) already
/// refuses a staff token, and this guard rejects the payload even if that route is ever reclassified to a code-bearing
/// policy — a staff member holding <c>settings.write</c> must never be able to point the settlement card at himself.
/// </para>
/// <para>
/// It runs after <c>UseAuthorization</c> (so the requirement has already read the membership row) and before the
/// endpoint delegate (so no service has tracked or written anything). The caller's role comes from
/// <see cref="PermissionAuthorizationHandler.GrantItemKey"/> — no second <c>TenantMembers</c> read.
/// </para>
/// <para>
/// Scope, and why it is a path check as well as a metadata check: no endpoint currently attaches
/// <see cref="OwnerOnlyPayloadGuardMetadata"/> (the two mixed routes carry only their policy), so a metadata-only
/// look would make this middleware a no-op. <see cref="ResolveKind"/> therefore asks the endpoint metadata first and
/// falls back to the two exact route paths of §2.3 — <c>PATCH /api/v1/merchant/shop</c> and
/// <c>PUT /api/v1/merchant/settings</c> — and returns <c>null</c> for everything else. The body is read only after a
/// kind was resolved, so the ~100 unrelated merchant routes pay one string comparison and no buffering.
/// </para>
/// </remarks>
public sealed class OwnerOnlyPayloadGuardMiddleware
{
    /// <summary>The one wire code the field-level check emits (§2.3: the client needs one branch, not three).</summary>
    public const string PermissionDeniedCode = "permission_denied";

    /// <summary>Path of the mixed shop route, without the trailing slash (the pattern is <c>…/shop/</c>).</summary>
    internal const string ShopPath = "/api/v1/merchant/shop";

    /// <summary>Path of the mixed settings route, without the trailing slash (the pattern is <c>…/settings/</c>).</summary>
    internal const string SettingsPath = "/api/v1/merchant/settings";

    private readonly RequestDelegate _next;

    public OwnerOnlyPayloadGuardMiddleware(RequestDelegate next)
    {
        _next = next;
    }

    public async Task InvokeAsync(HttpContext context)
    {
        var kind = ResolveKind(context);

        if (kind is null || !context.Request.HasJsonContentType() || !IsNonOwnerCaller(context))
        {
            await _next(context).ConfigureAwait(false);
            return;
        }

        if (await ContainsOwnerOnlyMemberAsync(context.Request, kind.Value, context.RequestAborted)
                .ConfigureAwait(false))
        {
            // Details are the minimum the UI needs (§4.4): the required capability, never the field list, never a value.
            throw new DomainException(
                PermissionDeniedCode,
                "Only the shop owner may change these settings.",
                new Dictionary<string, object?> { ["required"] = "owner" });
        }

        await _next(context).ConfigureAwait(false);
    }

    /// <summary>
    /// Which body shape, if any, this request may carry. Metadata wins (a future endpoint can opt in explicitly);
    /// otherwise the decision is the exact method+path of the two mixed routes, so nothing else is ever inspected.
    /// A request that matched no endpoint is not inspected either — a 404 must stay a 404.
    /// </summary>
    private static OwnerOnlyPayloadKind? ResolveKind(HttpContext context)
    {
        if (context.GetEndpoint()?.Metadata.GetMetadata<OwnerOnlyPayloadGuardMetadata>() is { } metadata)
        {
            return metadata.Kind;
        }

        if (context.GetEndpoint() is null)
        {
            return null;
        }

        var path = context.Request.Path.Value?.TrimEnd('/');

        if (HttpMethods.IsPatch(context.Request.Method)
            && string.Equals(path, ShopPath, StringComparison.OrdinalIgnoreCase))
        {
            return OwnerOnlyPayloadKind.ShopPatch;
        }

        if (HttpMethods.IsPut(context.Request.Method)
            && string.Equals(path, SettingsPath, StringComparison.OrdinalIgnoreCase))
        {
            return OwnerOnlyPayloadKind.SettingsReplace;
        }

        return null;
    }

    /// <summary>
    /// Fail-closed: enforced unless the membership read says <c>MerchantOwner</c>. The requirement runs before this
    /// middleware, so the grant is always present on the two routes above; an absent grant means the route lost its
    /// permission metadata, which must not become "let the staff token through".
    /// </summary>
    private static bool IsNonOwnerCaller(HttpContext context)
    {
        return context.Items[PermissionAuthorizationHandler.GrantItemKey] is not PermissionGrant
        {
            Role: MemberRole.MerchantOwner,
        };
    }

    /// <summary>
    /// Reads the body once with buffering enabled and rewinds it, so the JSON input formatter still sees the full
    /// payload. A body that cannot be parsed is left to the binder: malformed JSON is a 400, not a field-level denial.
    /// </summary>
    private static async Task<bool> ContainsOwnerOnlyMemberAsync(
        HttpRequest request,
        OwnerOnlyPayloadKind kind,
        CancellationToken cancellationToken)
    {
        if (!request.Body.CanRead)
        {
            return false;
        }

        request.EnableBuffering();

        try
        {
            using var document = await JsonDocument
                .ParseAsync(request.Body, cancellationToken: cancellationToken)
                .ConfigureAwait(false);

            return OwnerOnlyShopFields.ContainsOwnerOnlyMember(document.RootElement, kind);
        }
        catch (JsonException)
        {
            return false;
        }
        finally
        {
            if (request.Body.CanSeek)
            {
                request.Body.Position = 0;
            }
        }
    }
}
