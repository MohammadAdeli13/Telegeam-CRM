using Microsoft.AspNetCore.Http.HttpResults;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Staff;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Api.Endpoints;

/// <summary>
/// Invitation plane (v0.8.0-contract §6.1 rows 7–8). Deliberately outside <c>/api/v1/merchant</c>: the caller's
/// <c>tenant_id</c> claim points at his own shop while the invitation belongs to another, so a policy that asserts a
/// tenant could not express this route (§4.2). Authentication proves only "a known user"; the write scope comes from the
/// persisted invitation row. Both routes are rate-limited because the token is a bearer capability.
/// </summary>
public static class InvitationEndpoints
{
    /// <summary>Rate-limit policy protecting the read-only preview (§6.3: 30/minute per client).</summary>
    public const string PreviewRateLimitPolicy = "invitation-preview";

    /// <summary>Rate-limit policy protecting the redemption (§6.3: 10/minute per caller).</summary>
    public const string AcceptRateLimitPolicy = "invitation-accept";

    public static IEndpointRouteBuilder MapInvitationEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/v1/invitations")
            .WithTags("Invitations");

        group.MapGet("/{token}/preview", PreviewAsync)
            .WithName("Invitations_Preview")
            .WithSummary("Describe what an invitation link would grant. Never discloses anything about a dead token.")
            .RequireRateLimiting(PreviewRateLimitPolicy)
            .Produces<InvitationPreviewDto>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .RequireAuthorization();

        group.MapPost("/{token}/accept", AcceptAsync)
            .WithName("Invitations_Accept")
            .WithSummary("Redeem an invitation and join the shop as staff. No token is minted here.")
            .RequireRateLimiting(AcceptRateLimitPolicy)
            .Produces<AcceptInvitationResponse>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status429TooManyRequests)
            .RequireAuthorization();

        return app;
    }

    private static async Task<Ok<InvitationPreviewDto>> PreviewAsync(
        string token,
        IStaffService staffService,
        ICurrentUser currentUser,
        CancellationToken cancellationToken)
    {
        var preview = await staffService
            .PreviewInvitationAsync(token, RequireUserId(currentUser), cancellationToken)
            .ConfigureAwait(false);
        return TypedResults.Ok(preview);
    }

    private static async Task<Ok<AcceptInvitationResponse>> AcceptAsync(
        string token,
        IStaffService staffService,
        ICurrentUser currentUser,
        CancellationToken cancellationToken)
    {
        var membership = await staffService
            .AcceptInvitationAsync(token, RequireUserId(currentUser), cancellationToken)
            .ConfigureAwait(false);
        return TypedResults.Ok(membership);
    }

    private static Guid RequireUserId(ICurrentUser currentUser) =>
        currentUser.UserId
            ?? throw new DomainException("user_not_found", "The authenticated principal has no user id.");
}
