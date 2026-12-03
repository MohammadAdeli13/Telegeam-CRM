using System.Collections.Concurrent;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.IntegrationTests.Support;

/// <summary>
/// In-memory prepared-share spy (ADR D-W2-3): records the typed command the service produced so the test
/// can assert the contract without any network call, and can be switched into the failure path.
/// </summary>
public sealed class FakeTelegramPreparedMessageSender : ITelegramPreparedMessageSender
{
    private readonly ConcurrentQueue<PreparedInlineMessageCommand> _commands = new();

    public IReadOnlyList<PreparedInlineMessageCommand> Commands => _commands.ToArray();

    /// <summary>Id the fake reports as <c>result.id</c>.</summary>
    public string PreparedMessageId { get; set; } = "prepared-message-test-id";

    /// <summary>Instant the fake reports as <c>result.expiration_date</c>.</summary>
    public DateTimeOffset ExpiresAt { get; set; } = new(2026, 12, 3, 12, 0, 0, TimeSpan.Zero);

    /// <summary>When true the transport behaves like a failing Bot API call (503 <c>share_unavailable</c>).</summary>
    public bool Fail { get; set; }

    public void Clear()
    {
        while (_commands.TryDequeue(out _))
        {
        }
    }

    public Task<PreparedInlineMessageResult> SaveAsync(
        PreparedInlineMessageCommand command,
        CancellationToken cancellationToken = default)
    {
        if (Fail)
        {
            throw new DomainException("share_unavailable", "The Telegram Bot API rejected the prepared message.");
        }

        _commands.Enqueue(command);
        return Task.FromResult(new PreparedInlineMessageResult(PreparedMessageId, ExpiresAt));
    }
}
