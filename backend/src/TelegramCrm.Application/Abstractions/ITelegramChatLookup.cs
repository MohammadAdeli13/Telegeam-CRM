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
    /// Resolves a channel link target (<c>@handle</c> or numeric chat id) and reports <em>why</em> it could not be
    /// used (v0.5.0). Never throws, and never collapses two different failures into one value: «the channel does not
    /// exist», «the bot may not post there» and «Telegram did not answer» are three different things to tell the
    /// merchant.
    /// </summary>
    /// <param name="chatReference">A canonical <c>@handle</c> or a numeric (negative) channel chat id.</param>
    /// <param name="cancellationToken">Caller's cancellation token; cancellation is reported as unavailable.</param>
    Task<TelegramChannelLookupResult> GetChannelInfoAsync(string chatReference, CancellationToken cancellationToken = default);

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

/// <summary>Why <see cref="ITelegramChatLookup.GetChannelInfoAsync"/> could or could not resolve a channel.</summary>
public enum TelegramChannelLookupStatus
{
    /// <summary>The channel exists and the bot may post in it; <see cref="TelegramChannelLookupResult.Channel"/> is set.</summary>
    Found,

    /// <summary>Telegram says there is no such chat (or it is not visible to this bot).</summary>
    NotFound,

    /// <summary>The channel exists, but the bot is not a creator/administrator allowed to post.</summary>
    NotAdmin,

    /// <summary>The question could not be asked: timeout, transport error, bad response or an unconfigured token.</summary>
    Unavailable,
}

/// <summary>
/// Outcome of a channel resolution (v0.5.0). Carries a non-secret <see cref="Detail"/> for structured logs only —
/// it must never contain the bot token, and it is never echoed to an API consumer.
/// </summary>
public sealed record TelegramChannelLookupResult
{
    private TelegramChannelLookupResult(
        TelegramChannelLookupStatus status,
        TelegramChannelInfo? channel,
        string? detail)
    {
        Status = status;
        Channel = channel;
        Detail = detail;
    }

    public TelegramChannelLookupStatus Status { get; }

    /// <summary>The resolved channel, set only for <see cref="TelegramChannelLookupStatus.Found"/>.</summary>
    public TelegramChannelInfo? Channel { get; }

    /// <summary>Non-secret diagnostic (error code, membership status, exception type); for logs, never for clients.</summary>
    public string? Detail { get; }

    /// <summary>Convenience guard: a result that can be linked.</summary>
    public bool IsFound => Status == TelegramChannelLookupStatus.Found && Channel is not null;

    public static TelegramChannelLookupResult Found(TelegramChannelInfo channel) =>
        new(TelegramChannelLookupStatus.Found, channel, null);

    public static TelegramChannelLookupResult NotFound(string? detail = null) =>
        new(TelegramChannelLookupStatus.NotFound, null, detail);

    public static TelegramChannelLookupResult NotAdmin(string? detail = null) =>
        new(TelegramChannelLookupStatus.NotAdmin, null, detail);

    public static TelegramChannelLookupResult Unavailable(string? detail = null) =>
        new(TelegramChannelLookupStatus.Unavailable, null, detail);
}
