using TelegramCrm.Domain.Common;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// The one channel post a product owns per chat (v0.4.0-contract §5.1, ADR-0017 D6).
/// </summary>
/// <remarks>
/// <para>
/// <see cref="PublishedRevision"/> is the <c>Products.ChannelRevision</c> the post was last written for, and
/// <see cref="CaptionHash"/> is the hash of the caption that is actually live in the channel. Together they make
/// delivery monotonic: an update whose revision is older than the stored one is dropped, and an update whose
/// caption hash equals the stored one is a no-op — so a delayed outbox row can never resurrect a stale price,
/// and an unrelated product edit never produces a redundant <c>editMessageCaption</c>.
/// </para>
/// <para>
/// <see cref="MessageIds"/> keeps the Bot API order (albums included) because the first id is the only message
/// that carries the caption; <see cref="MediaGroupId"/> is Telegram's own album id and is null for a single media
/// or a text post.
/// </para>
/// </remarks>
public class ChannelPost : Entity, ITenantOwned
{
    /// <summary>The post is live and its revision/hash match the channel.</summary>
    public const string StatusPublished = "published";

    /// <summary>The post was published and later edited in place.</summary>
    public const string StatusEdited = "edited";

    /// <summary>The post was removed from the channel.</summary>
    public const string StatusDeleted = "deleted";

    /// <summary>Delivery gave up (permissions, six failed attempts) — no automatic retry follows.</summary>
    public const string StatusFailed = "failed";

    /// <summary>Stable error marker for a revoked/never-granted bot administrator right.</summary>
    public const string ErrorPermissionDenied = "channel_permission_denied";

    public Guid TenantId { get; set; }

    public Guid ProductId { get; set; }

    /// <summary>Numeric Bot API chat id of the channel the post lives in.</summary>
    public long ChatId { get; set; }

    /// <summary>Bot API message ids in send order, never empty once published.</summary>
    public int[] MessageIds { get; set; } = [];

    /// <summary>Telegram album id of a media-group post; null for single media and text posts.</summary>
    public string? MediaGroupId { get; set; }

    /// <summary><c>Products.ChannelRevision</c> at the moment the caption was last written.</summary>
    public long PublishedRevision { get; set; }

    /// <summary>Lowercase SHA-256 hex of the live caption.</summary>
    public string CaptionHash { get; set; } = string.Empty;

    /// <summary>One of <c>published</c>, <c>edited</c>, <c>deleted</c>, <c>failed</c>.</summary>
    public string Status { get; set; } = StatusPublished;

    /// <summary>Stable, non-secret error code of the last failed delivery attempt.</summary>
    public string? LastError { get; set; }
}
