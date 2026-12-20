namespace TelegramCrm.Application.Staff;

/// <summary>
/// One membership of the active shop as <c>GET /api/v1/merchant/staff</c> returns it (v0.8.0-contract §6.4). The owner
/// row is included with <see cref="IsOwner"/> true and the whole catalogue in <see cref="Permissions"/>, so the client
/// never special-cases <c>role === 'MerchantOwner'</c> to decide what to render.
/// Projects <c>TenantMember.CreatedAt</c>; a membership row has no separate join timestamp.
/// </summary>
public sealed record StaffMemberDto(
    Guid UserId,
    long TelegramUserId,
    string? Username,
    string DisplayName,
    string Role,
    IReadOnlyList<string> Permissions,
    DateTimeOffset JoinedAt,
    bool IsOwner,
    DateTimeOffset? AccessExpiresAtUtc,
    bool IsAccessExpired);

/// <summary>
/// One invitation as <c>GET /api/v1/merchant/staff/invitations</c> returns it. No token and no link: the raw token is
/// disclosed exactly once, in the create response (§5.1), and a list refresh must not re-disclose it.
/// Derived, never stored: <c>"expired"</c> when <c>ExpiresAt &lt;= now</c>, else <c>"open"</c>.
/// </summary>
public sealed record InvitationDto(
    Guid Id,
    string? Label,
    IReadOnlyList<string> Permissions,
    DateTimeOffset CreatedAt,
    DateTimeOffset ExpiresAt,
    string Status);

/// <summary>Request body of <c>POST /api/v1/merchant/staff/invitations</c>.</summary>
/// <param name="Permissions">Permission codes to grant on accept.</param>
/// <param name="Label">Human-readable label for the invitation.</param>
/// <param name="AccessDurationDays">How long the accepted member's access lasts: <c>null</c> = no expiry (unlimited), or 1..3650 days.</param>
public sealed record CreateInvitationRequest(
    IReadOnlyList<string> Permissions,
    string? Label = null,
    int? AccessDurationDays = null);

/// <summary>
/// Response of <c>POST /api/v1/merchant/staff/invitations</c>. There is deliberately no <c>Token</c> member: the token
/// exists only inside <see cref="Link"/>, which is the single assembled value the owner shares (§5.1).
/// </summary>
public sealed record CreateInvitationResponse(InvitationDto Invitation, string Link);

/// <summary>
/// Request body of <c>PATCH /api/v1/merchant/staff/{userId}</c>. A full replacement, never a delta, so two owners
/// editing the same member converge instead of accumulating. An empty array is legal (§6.4).
/// </summary>
/// <param name="Permissions">New permission set (empty array clears all).</param>
/// <param name="AccessDurationMode">
/// <c>null</c> = leave unchanged, <c>"unchanged"</c> = explicit no-op, <c>"unlimited"</c> = remove expiry,
/// <c>"days_from_now"</c> = set <c>AccessExpiresAtUtc</c> from <c>AccessDurationDays</c> below.
/// Owner members always keep unlimited access (no expiry).
/// </param>
/// <param name="AccessDurationDays">Days from now until expiry; required when mode is <c>"days_from_now"</c>, must be 1..3650.</param>
public sealed record UpdateStaffPermissionsRequest(
    IReadOnlyList<string> Permissions,
    string? AccessDurationMode = null,
    int? AccessDurationDays = null);

/// <summary>Response of <c>GET /api/v1/invitations/{token}/preview</c> — tenant-less and read-only (§6.3).</summary>
/// /// A rendering hint for the screen copy, computed from the caller's own memberships. It grants nothing: the accept path
/// still proves membership through <c>UNIQUE ("TenantId","UserId")</c>.
///
public sealed record InvitationPreviewDto(
    string ShopName,
    string? Label,
    IReadOnlyList<string> Permissions,
    DateTimeOffset ExpiresAt,
    bool AlreadyMember);

/// <summary>
/// Response of <c>POST /api/v1/invitations/{token}/accept</c>. No token is minted here (§4.2, D9): the client switches
/// shop through the existing <c>POST /auth/switch-tenant</c>.
/// </summary>
public sealed record AcceptInvitationResponse(Guid TenantId, string Role, IReadOnlyList<string> Permissions);
