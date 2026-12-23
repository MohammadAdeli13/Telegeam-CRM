using TelegramCrm.Domain.Common;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// A product draft collected from the linked channel (v0.4.0-contract §4.1/§4.3).
/// </summary>
/// <remarks>
/// <para>
/// Albums arrive as several webhook updates sharing a <see cref="MediaGroupId"/>; they aggregate into one
/// draft whose <see cref="SourceMessageIds"/> are kept in message order. A non-album post is its own draft
/// with a null group id.
/// </para>
/// <para>
/// <see cref="FirstMessageId"/> exists solely to make webhook replay idempotent: the unique index
/// <c>(TenantId, SourceChatId, FirstMessageId)</c> turns a redelivered update into a no-op. Media is a
/// <c>jsonb</c> array of <c>{fileId, kind, position, storagePath?, error?}</c>.
/// </para>
/// </remarks>
public class ProductDraft : Entity, ITenantOwned
{
    public const string StatusCollecting = "collecting";
    public const string StatusReady = "ready";
    public const string StatusMerged = "merged";
    public const string StatusCompleted = "completed";
    public const string StatusDiscarded = "discarded";
    public const string StatusExpired = "expired";

    /// <summary>Stable insertion order for keyset pagination (independent of random GUID ids).</summary>
    public long Seq { get; set; }

    public Guid TenantId { get; set; }

    public Guid SessionId { get; set; }

    /// <summary>Telegram <c>media_group_id</c>; null for a single-message post.</summary>
    public string? MediaGroupId { get; set; }

    public long SourceChatId { get; set; }

    /// <summary>Source message ids, ascending (message order), no duplicates.</summary>
    public int[] SourceMessageIds { get; set; } = [];

    /// <summary>The lowest source message id; the replay-idempotency key together with the chat.</summary>
    public int FirstMessageId { get; set; }

    public string Caption { get; set; } = string.Empty;

    /// <summary><c>jsonb</c> array of media descriptors, ordered by <c>position</c>.</summary>
    public string MediaJson { get; set; } = "[]";

    public string? Title { get; set; }

    public decimal? Price { get; set; }

    public string? Description { get; set; }

    /// <summary>Category chosen during review; required before the draft can become a product.</summary>
    public Guid? CategoryId { get; set; }

    /// <summary>
    /// Global taxonomy leaf chosen during review (v0.11.0 contract §3.6). Additive sibling of the legacy
    /// <see cref="CategoryId"/>: the source of truth for the completed product's taxonomy link, while the legacy
    /// column stays accepted and mirrored until PR-3.
    /// </summary>
    public Guid? GlobalCategoryId { get; set; }

    public string Status { get; set; } = StatusCollecting;

    /// <summary>Set when the normalized title matches an existing non-deleted product of the shop.</summary>
    public Guid? DuplicateOfProductId { get; set; }

    /// <summary>Set when an identical normalized caption was already ingested in the last 24 hours.</summary>
    public Guid? DuplicateOfDraftId { get; set; }

    /// <summary>Set by <c>/drafts/complete</c>; the product the draft became.</summary>
    public Guid? ProductId { get; set; }

    public DateTimeOffset ExpiresAt { get; set; }
}
