using Microsoft.AspNetCore.Http.HttpResults;
using TelegramCrm.Api.Authorization;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Staff;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Api.Endpoints;

/// <summary>
/// Owner-plane staff management (v0.8.0-contract §6.1 rows 1–6). Every route is non-delegable (§2.3), so every route
/// carries the <c>owner-only</c> policy — the merchant group itself no longer carries a group-level policy.
/// </summary>
public static class StaffEndpoints
{
    public static IEndpointRouteBuilder MapStaffEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/v1/merchant/staff")
            .WithTags("Merchant.Staff");

        group.MapGet("/", ListMembersAsync)
            .WithName("Merchant_Staff_List")
            .WithSummary("List the owner and every staff member of the active shop.")
            .Produces<IReadOnlyList<StaffMemberDto>>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .RequireAuthorization(PermissionPolicies.OwnerOnly);

        group.MapGet("/invitations", ListInvitationsAsync)
            .WithName("Merchant_Staff_Invitations_List")
            .WithSummary("List the open and expired invitations of the active shop.")
            .Produces<IReadOnlyList<InvitationDto>>(StatusCodes.Status200OK)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .RequireAuthorization(PermissionPolicies.OwnerOnly);

        group.MapPost("/invitations", CreateInvitationAsync)
            .WithName("Merchant_Staff_Invitations_Create")
            .WithSummary("Create a single-use staff invitation and return its deep link exactly once.")
            .Produces<CreateInvitationResponse>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .RequireAuthorization(PermissionPolicies.OwnerOnly);

        group.MapDelete("/invitations/{invitationId:guid}", RevokeInvitationAsync)
            .WithName("Merchant_Staff_Invitations_Revoke")
            .WithSummary("Revoke an invitation. Idempotent: a second revoke still answers 204.")
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .RequireAuthorization(PermissionPolicies.OwnerOnly);

        group.MapPatch("/{userId:guid}", UpdatePermissionsAsync)
            .WithName("Merchant_Staff_Update")
            .WithSummary("Replace a staff member's permission set.")
            .Produces<StaffMemberDto>(StatusCodes.Status200OK)
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .RequireAuthorization(PermissionPolicies.OwnerOnly);

        group.MapDelete("/{userId:guid}", DeleteMemberAsync)
            .WithName("Merchant_Staff_Delete")
            .WithSummary("Remove a staff member. Their access stops on their very next request.")
            .Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .RequireAuthorization(PermissionPolicies.OwnerOnly);

        return app;
    }

    private static async Task<Ok<IReadOnlyList<StaffMemberDto>>> ListMembersAsync(
        IStaffService staffService,
        CancellationToken cancellationToken)
    {
        var members = await staffService.ListMembersAsync(cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(members);
    }

    private static async Task<Ok<IReadOnlyList<InvitationDto>>> ListInvitationsAsync(
        IStaffService staffService,
        CancellationToken cancellationToken)
    {
        var invitations = await staffService.ListInvitationsAsync(cancellationToken).ConfigureAwait(false);
        return TypedResults.Ok(invitations);
    }

    private static async Task<Ok<CreateInvitationResponse>> CreateInvitationAsync(
        CreateInvitationRequest request,
        IStaffService staffService,
        ICurrentUser currentUser,
        MiniAppLinkBuilder links,
        CancellationToken cancellationToken)
    {
        var (invitation, token) = await staffService
            .CreateInvitationAsync(request, RequireUserId(currentUser), cancellationToken)
            .ConfigureAwait(false);

        // The raw token lives only in this assembled link (§5.1); the list endpoint never re-discloses it.
        return TypedResults.Ok(new CreateInvitationResponse(invitation, links.BuildInvitationLink(token)));
    }

    private static async Task<NoContent> RevokeInvitationAsync(
        Guid invitationId,
        IStaffService staffService,
        CancellationToken cancellationToken)
    {
        await staffService.RevokeInvitationAsync(invitationId, cancellationToken).ConfigureAwait(false);
        return TypedResults.NoContent();
    }

    private static async Task<Ok<StaffMemberDto>> UpdatePermissionsAsync(
        Guid userId,
        UpdateStaffPermissionsRequest request,
        IStaffService staffService,
        CancellationToken cancellationToken)
    {
        var member = await staffService
            .UpdatePermissionsAsync(userId, request, cancellationToken)
            .ConfigureAwait(false);
        return TypedResults.Ok(member);
    }

    private static async Task<NoContent> DeleteMemberAsync(
        Guid userId,
        IStaffService staffService,
        CancellationToken cancellationToken)
    {
        await staffService.DeleteMemberAsync(userId, cancellationToken).ConfigureAwait(false);
        return TypedResults.NoContent();
    }

    private static Guid RequireUserId(ICurrentUser currentUser) =>
        currentUser.UserId
            ?? throw new DomainException("user_not_found", "The authenticated principal has no user id.");
}
