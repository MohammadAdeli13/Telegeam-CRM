using TelegramCrm.Domain.Common;

namespace TelegramCrm.Domain.Entities;

/// <summary>
/// The merchant's Telegram channel, attributed to exactly one shop (v0.4.0-contract §4.1).
/// </summary>
/// <remarks>
/// <see cref="ChatId"/> is globally unique: a channel belongs to one shop and one shop only, so a second
/// tenant can never link a chat that is already taken (the database enforces it, the endpoint masks the
/// conflict as <c>409 channel_already_linked</c>). <see cref="Username"/> is the bare handle without a
/// leading <c>@</c>; <see cref="Title"/> is the Bot API display title.
/// </remarks>
public class ChannelLink : Entity, ITenantOwned
{
    public Guid TenantId { get; set; }

    /// <summary>Numeric Bot API chat id (channels are negative <c>-100…</c>).</summary>
    public long ChatId { get; set; }

    /// <summary>Bare channel handle, e.g. <c>my_shop</c>; null for invite-only channels.</summary>
    public string? Username { get; set; }

    public string Title { get; set; } = string.Empty;

    public bool IsActive { get; set; } = true;

    /// <summary>The merchant who linked the channel; audit only, never used for authorization.</summary>
    public long? LinkedByTelegramUserId { get; set; }
}
