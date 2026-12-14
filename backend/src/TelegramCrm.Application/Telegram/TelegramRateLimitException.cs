using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Telegram;

/// <summary>
/// Telegram answered <c>429 Too Many Requests</c>. The Bot API states a per-chat budget, so the caller must back off
/// instead of retrying immediately — the outbox worker uses <see cref="RetryAfterSeconds"/> as its delay.
/// </summary>
public sealed class TelegramRateLimitException : DomainException
{
    public TelegramRateLimitException(int retryAfterSeconds, string message)
        : base("channel_rate_limited", message)
    {
        RetryAfterSeconds = Math.Max(1, retryAfterSeconds);
    }

    /// <summary>Seconds the Bot API asked us to wait before the next request to this chat.</summary>
    public int RetryAfterSeconds { get; }
}
