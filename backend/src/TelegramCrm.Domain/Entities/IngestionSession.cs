using TelegramCrm.Domain.Common;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// One ingestion window per linked channel (v0.4.0-contract §4.1). At most one session may be
/// <c>open</c> for a <c>(TenantId, ChatId)</c> pair; the partial unique index enforces it.
/// </summary>
public class IngestionSession : Entity, ITenantOwned
{
    public const string StatusOpen = "open";
    public const string StatusClosed = "closed";

    public Guid TenantId { get; set; }

    public long ChatId { get; set; }

    public string Status { get; set; } = StatusOpen;

    /// <summary>Number of drafts collected in this session (maintained on every accepted post).</summary>
    public int DraftCount { get; set; }

    public DateTimeOffset? ClosedAt { get; set; }
}
