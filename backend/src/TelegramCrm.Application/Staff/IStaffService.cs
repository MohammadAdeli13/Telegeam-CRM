namespace TelegramCrm.Application.Staff;

/// <summary>
/// Staff and invitation management of one shop (v0.8.0-contract §6). The six owner-plane operations run inside the
/// caller's tenant scope; the two invitation-plane operations are tenant-less by design (§4.2) and resolve their write
/// scope from the persisted invitation row, never from the request.
/// </summary>
public interface IStaffService
{
    /// <summary><c>GET /api/v1/merchant/staff</c> — the owner row first, then the staff by join date (§6.2).</summary>
    Task<IReadOnlyList<StaffMemberDto>> ListMembersAsync(CancellationToken cancellationToken = default);

    /// <summary>
    /// <c>POST /api/v1/merchant/staff/invitations</c>. Returns the persisted invitation together with the raw token,
    /// which exists only in this return value and in the assembled link (§5.1) — it is never stored.
    /// </summary>
    Task<(InvitationDto Invitation, string Token)> CreateInvitationAsync(
        CreateInvitationRequest request,
        Guid createdByUserId,
        CancellationToken cancellationToken = default);

    /// <summary><c>GET /api/v1/merchant/staff/invitations</c> — open and expired rows, never a token (§6.2).</summary>
    Task<IReadOnlyList<InvitationDto>> ListInvitationsAsync(CancellationToken cancellationToken = default);

    /// <summary><c>DELETE /api/v1/merchant/staff/invitations/{invitationId}</c> — idempotent revocation (§6.2).</summary>
    Task RevokeInvitationAsync(Guid invitationId, CancellationToken cancellationToken = default);

    /// <summary><c>PATCH /api/v1/merchant/staff/{userId}</c> — full replacement of the member's permission set.</summary>
    Task<StaffMemberDto> UpdatePermissionsAsync(
        Guid userId,
        UpdateStaffPermissionsRequest request,
        CancellationToken cancellationToken = default);

    /// <summary><c>DELETE /api/v1/merchant/staff/{userId}</c> — the revocation path: the next request fails (§4.1).</summary>
    Task DeleteMemberAsync(Guid userId, CancellationToken cancellationToken = default);

    /// <summary>
    /// <c>GET /api/v1/invitations/{token}/preview</c>. The token's own state is proved before anything about
    /// membership is computed, so a dead token reveals nothing (§4.4, PR-1 requirement 2).
    /// </summary>
    Task<InvitationPreviewDto> PreviewInvitationAsync(
        string token,
        Guid callerUserId,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// <c>POST /api/v1/invitations/{token}/accept</c> — the atomic redemption of §4.3. No token is minted here (§4.2, D9).
    /// </summary>
    Task<AcceptInvitationResponse> AcceptInvitationAsync(
        string token,
        Guid callerUserId,
        CancellationToken cancellationToken = default);
}
