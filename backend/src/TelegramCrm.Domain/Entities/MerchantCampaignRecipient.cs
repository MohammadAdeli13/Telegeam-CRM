using TelegramCrm.Domain.Common;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// One frozen recipient of a campaign (v0.6.0-contract §2.10). The rows are written in the same transaction as the
/// campaign itself, so a campaign can never exist with a half-populated audience.
/// </summary>
/// <remarks>
/// <see cref="TelegramUserId"/> is denormalised on purpose: the dispatch worker sends messages for many tenants in one
/// tick, and reading the customer per message would either break the tenant filter or add a query per recipient.
/// <see cref="AttemptCount"/> counts transport failures only — a 429 pause must never advance it, because that would
/// silently burn a recipient's retries while nothing was actually attempted.
/// <see cref="ClaimedAtUtc"/> is the dispatch lease (v0.6.0 defect F4): the claim stamps it in the same statement that
/// selects the row, so a second worker replica can no longer read the same <see cref="Status"/> = Pending row during a
/// long send. It is deliberately not <see cref="AttemptCount"/>: a lease is not a failed attempt, and a 120 s hold must
/// never consume one of the buyer's three retries.
/// </remarks>
public class MerchantCampaignRecipient : Entity, ITenantOwned
{
    /// <summary>Longest stored failure code; the values are stable machine codes, never Bot API prose.</summary>
    public const int MaxErrorCodeLength = 80;

    public Guid TenantId { get; set; }

    public Guid CampaignId { get; set; }

    public Guid CustomerId { get; set; }

    /// <summary>Snapshot of <see cref="Customer.TelegramUserId"/> at campaign creation.</summary>
    public long TelegramUserId { get; set; }

    public RecipientStatus Status { get; set; } = RecipientStatus.Pending;

    /// <summary>Stable reason for <see cref="RecipientStatus.Blocked"/> / <see cref="RecipientStatus.Failed"/>.</summary>
    public string? ErrorCode { get; set; }

    /// <summary>Transport failures so far; three of them make the recipient <see cref="RecipientStatus.Failed"/>.</summary>
    public int AttemptCount { get; set; }

    public DateTimeOffset? SentAtUtc { get; set; }

    /// <summary>
    /// Dispatch lease: set by the claim statement and cleared the moment the row is resolved (sent, blocked, retried) or
    /// released. Non-null and younger than the lease window means "some worker is sending this row right now".
    /// </summary>
    public DateTimeOffset? ClaimedAtUtc { get; set; }

    public MerchantCampaign? Campaign { get; set; }

    public Customer? Customer { get; set; }
}
