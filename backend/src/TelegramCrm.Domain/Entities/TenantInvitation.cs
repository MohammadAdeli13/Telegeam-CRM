using TelegramCrm.Domain.Common;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// Single-use, revocable invitation to join a shop as <c>MerchantStaff</c> (v0.8.0-contract §3.2). Only the SHA-256 of
/// the bearer token is stored, and the whole state machine is <c>open → accepted | revoked | expired</c>.
/// </summary>
public sealed class TenantInvitation : Entity, ITenantOwned
{
    public Guid TenantId { get; set; }

    public string TokenHash { get; set; } = string.Empty;

    public string PermissionsJson { get; set; } = "[]";

    public DateTimeOffset ExpiresAt { get; set; }

    public DateTimeOffset? RevokedAt { get; set; }

    public DateTimeOffset? AcceptedAt { get; set; }

    public Guid? AcceptedByUserId { get; set; }

    public Guid CreatedByUserId { get; set; }

    public string? Label { get; set; }

    /// <summary>
    /// Optional access window granted to the accepted membership, in days (v0.9.0). NULL = no expiry.
    /// Bounded by <c>CK_TenantInvitations_AccessDurationDays</c> to [1, 3650].
    /// </summary>
    public int? AccessDurationDays { get; set; }
}
