namespace TelegramCrm.Application.Abstractions;

/// <summary>
/// On-demand Bot API <c>getChat</c> read used to fill in a customer's missing Telegram handle (W6-3).
/// There is deliberately no cache, no background job and no cron: the Mini App asks for one customer at a
/// time, when the merchant taps «چت مستقیم».
/// </summary>
/// <remarks>
/// Failures are values, not exceptions: this call sits behind a user gesture that must never surface an
/// error toast, so every unusable outcome — <c>chat not found</c>, <c>403</c>, any non-2xx answer, timeout,
/// cancellation and an unconfigured bot token — must be reported as <c>null</c>. Implementations never throw.
/// </remarks>
public interface ITelegramChatLookup
{
    /// <summary>
    /// Returns the chat's <c>username</c> (a bare handle, no leading <c>@</c>) or <c>null</c> when the
    /// handle cannot be read for any reason.
    /// </summary>
    /// <param name="telegramUserId">The customer's numeric Telegram user id (the Bot API <c>chat_id</c>).</param>
    /// <param name="cancellationToken">Caller's cancellation token; cancellation is reported as <c>null</c>.</param>
    Task<string?> GetChatUsernameAsync(long telegramUserId, CancellationToken cancellationToken = default);

    /// <summary>
    /// Resolves a channel link target (<c>@handle</c> or numeric chat id) and returns it only when the bot is a
    /// creator/administrator allowed to post; every other outcome — bad handle, missing rights, transport
    /// failure — is <c>null</c> (v0.4.0-contract §4.4).
    /// </summary>
    Task<TelegramChannelInfo?> GetChannelInfoAsync(string chatReference, CancellationToken cancellationToken = default);

    /// <summary>
    /// True only when the bot is a creator, or an administrator allowed to post, in <paramref name="chatId"/>.
    /// Re-checked at publish time (v0.4.0-contract §5.2) because the rights granted at link time can be revoked;
    /// every failure — removed from the channel, a missing right, a transport error, an unconfigured token — is
    /// <c>false</c>, never an exception.
    /// </summary>
    /// <param name="chatId">Numeric channel chat id.</param>
    /// <param name="cancellationToken">Caller's cancellation token.</param>
    Task<bool> GetChatMemberAsync(long chatId, CancellationToken cancellationToken = default);
}

/// <summary>Resolved channel identity plus the bot's posting capability.</summary>
public sealed record TelegramChannelInfo(long ChatId, string? Username, string Title, bool CanPostMessages);
