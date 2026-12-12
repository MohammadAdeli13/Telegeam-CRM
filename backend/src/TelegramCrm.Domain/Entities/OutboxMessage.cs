using TelegramCrm.Domain.Common;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// Transactional outbox row. Written in the same transaction as the state change it
/// describes and delivered asynchronously by the outbox BackgroundService.
/// </summary>
public class OutboxMessage : Entity
{
    public string Type { get; set; } = string.Empty;

    public string Payload { get; set; } = "{}";

    public DateTimeOffset OccurredAt { get; set; }

    public DateTimeOffset? ProcessedAt { get; set; }

    public int Attempts { get; set; }

    /// <summary>
    /// Earliest instant the worker may pick this row up again. Written by the channel-publishing backoff
    /// (1 s / 5 s / 30 s / 2 min / 10 min); defaults to the insert instant, so every other event type keeps its
    /// historical "eligible immediately" behaviour.
    /// </summary>
    public DateTimeOffset NextAttemptAt { get; set; }

    public string? LastError { get; set; }

    public Guid? TenantId { get; set; }
}
