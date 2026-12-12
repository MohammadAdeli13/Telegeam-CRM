using System.Collections.Concurrent;
using TelegramCrm.Application.Abstractions;

namespace TelegramCrm.IntegrationTests.Support;

/// <summary>
/// Recording stand-in for the Bot API <c>getChat</c> read behind
/// <c>POST /api/v1/merchant/customers/{id}/refresh-telegram</c> (W6-3): counts the calls the service actually
/// made, so the 5-minute cooldown test can prove the upstream was touched exactly once.
/// </summary>
/// <remarks>
/// v0.5.0: <see cref="GetChannelInfoAsync"/> returns the distinguishing result, so a test can model «the channel
/// does not exist» (<see cref="ChannelStatus"/> = <see cref="TelegramChannelLookupStatus.NotFound"/>) separately
/// from «the bot may not post there» and «Telegram did not answer».
/// </remarks>
public sealed class FakeTelegramChatLookup : ITelegramChatLookup
{
    private readonly ConcurrentQueue<long> _calls = new();
    private readonly ConcurrentQueue<string> _channelCalls = new();
    private readonly ConcurrentQueue<long> _memberChecks = new();

    /// <summary>What a live read returns; <c>null</c> models chat-not-found, a 403, a timeout or no token.</summary>
    public string? Username { get; set; }

    /// <summary>Optional delay before answering, to model a slow Bot API on the timeout path.</summary>
    public TimeSpan Delay { get; set; }

    /// <summary>
    /// Outcome of a channel resolution. <see cref="TelegramChannelLookupStatus.Found"/> answers with
    /// <see cref="ChannelInfo"/>; any other status answers with no channel.
    /// </summary>
    public TelegramChannelLookupStatus ChannelStatus { get; set; } = TelegramChannelLookupStatus.Found;

    /// <summary>
    /// Channel resolved by <c>getChat</c>/<c>getChatMember</c> when <see cref="ChannelStatus"/> is
    /// <see cref="TelegramChannelLookupStatus.Found"/>; defaults to a manageable channel so the happy path needs no
    /// setup.
    /// </summary>
    public TelegramChannelInfo? ChannelInfo { get; set; } = new(-1001234567890L, "demo_channel", "Demo Channel", true);

    /// <summary>Every channel reference resolved through <see cref="GetChannelInfoAsync"/>, oldest first.</summary>
    public IReadOnlyList<string> ChannelCalls => _channelCalls.ToArray();

    /// <summary>Every <c>chat_id</c> the service asked for, oldest first.</summary>
    public IReadOnlyList<long> Calls => _calls.ToArray();

    public int CallCount => _calls.Count;

    public void Reset()
    {
        while (_calls.TryDequeue(out _))
        {
        }

        Username = null;
        Delay = TimeSpan.Zero;
        ChannelStatus = TelegramChannelLookupStatus.Found;
        ChannelInfo = new(-1001234567890L, "demo_channel", "Demo Channel", true);
        IsChannelAdmin = true;
        while (_channelCalls.TryDequeue(out _))
        {
        }

        while (_memberChecks.TryDequeue(out _))
        {
        }
    }

    public Task<TelegramChannelLookupResult> GetChannelInfoAsync(
        string chatReference,
        CancellationToken cancellationToken = default)
    {
        _channelCalls.Enqueue(chatReference);

        return Task.FromResult(ChannelStatus switch
        {
            // A resolved channel the bot cannot post in is a permission problem, not a resolution success: the real
            // lookup reports NotAdmin when getChatMember says the bot is not a posting administrator, and the
            // connect endpoint must answer 403 channel_permission_denied rather than linking a channel it cannot use.
            TelegramChannelLookupStatus.Found when ChannelInfo is { CanPostMessages: true } channel =>
                TelegramChannelLookupResult.Found(channel),
            TelegramChannelLookupStatus.Found => TelegramChannelLookupResult.NotAdmin("fake: cannot post"),
            TelegramChannelLookupStatus.NotAdmin => TelegramChannelLookupResult.NotAdmin("fake"),
            TelegramChannelLookupStatus.Unavailable => TelegramChannelLookupResult.Unavailable("fake"),
            _ => TelegramChannelLookupResult.NotFound("fake"),
        });
    }

    public async Task<string?> GetChatUsernameAsync(
        long telegramUserId,
        CancellationToken cancellationToken = default)
    {
        _calls.Enqueue(telegramUserId);

        if (Delay > TimeSpan.Zero)
        {
            await Task.Delay(Delay, cancellationToken).ConfigureAwait(false);
        }

        return Username;
    }

    /// <summary>
    /// What <c>getChatMember</c> reports for the bot in the linked channel: <c>true</c> models creator or an
    /// administrator that may post, <c>false</c> models a member/restricted bot whose rights were revoked.
    /// </summary>
    public bool IsChannelAdmin { get; set; } = true;

    /// <summary>Every <c>chat_id</c> checked through <see cref="GetChatMemberAsync"/>, oldest first.</summary>
    public IReadOnlyList<long> MemberChecks => _memberChecks.ToArray();

    public async Task<bool> GetChatMemberAsync(long chatId, CancellationToken cancellationToken = default)
    {
        _memberChecks.Enqueue(chatId);

        if (Delay > TimeSpan.Zero)
        {
            await Task.Delay(Delay, cancellationToken).ConfigureAwait(false);
        }

        return IsChannelAdmin;
    }
}
