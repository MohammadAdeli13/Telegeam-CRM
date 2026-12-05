using System.Collections.Concurrent;
using TelegramCrm.Application.Abstractions;

namespace TelegramCrm.IntegrationTests.Support;

/// <summary>
/// Recording stand-in for the Bot API <c>getChat</c> read behind
/// <c>POST /api/v1/merchant/customers/{id}/refresh-telegram</c> (W6-3): counts the calls the service actually
/// made, so the 5-minute cooldown test can prove the upstream was touched exactly once.
/// </summary>
public sealed class FakeTelegramChatLookup : ITelegramChatLookup
{
    private readonly ConcurrentQueue<long> _calls = new();

    /// <summary>What a live read returns; <c>null</c> models chat-not-found, a 403, a timeout or no token.</summary>
    public string? Username { get; set; }

    /// <summary>Optional delay before answering, to model a slow Bot API on the timeout path.</summary>
    public TimeSpan Delay { get; set; }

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
}
