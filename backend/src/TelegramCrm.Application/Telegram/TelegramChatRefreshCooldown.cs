using System.Collections.Concurrent;

namespace TelegramCrm.Application.Telegram;

/// <summary>
/// Per-<c>(tenantId, customerId)</c> cooldown for the on-demand <c>getChat</c> read behind
/// <c>POST /api/v1/merchant/customers/{id}/refresh-telegram</c> (W6-3).
/// </summary>
/// <remarks>
/// <para>
/// Deliberately in-process: the trigger is one tap in one Mini App session, and the only job here is to stop
/// a double-tap (or a retry loop) from spending Bot API quota. A distributed cache would add infrastructure for
/// a guarantee nobody needs — with <i>n</i> replicas a customer is read at most <i>n</i> times per window.
/// </para>
/// <para>
/// Time comes from <see cref="Environment.TickCount64"/> (monotonic milliseconds), so a wall-clock adjustment
/// can never shorten or stretch the window. The window is measured from the last <i>acquired</i> attempt,
/// whether or not that attempt found a handle.
/// </para>
/// </remarks>
public sealed class TelegramChatRefreshCooldown
{
    /// <summary>Length of the quiet window after a successful acquisition.</summary>
    public static readonly TimeSpan Window = TimeSpan.FromMinutes(5);

    /// <summary>Above this many tracked customers, expired entries are swept on the next acquisition.</summary>
    private const int _sweepThreshold = 2048;

    /// <summary>Upper bound on the compare-and-set retry loop, so a pathological race degrades to "denied".</summary>
    private const int _maxAttempts = 8;

    private readonly ConcurrentDictionary<(Guid TenantId, Guid CustomerId), long> _expiresAt =
        new ConcurrentDictionary<(Guid TenantId, Guid CustomerId), long>();

    private readonly long _windowMilliseconds = (long)Window.TotalMilliseconds;

    /// <summary>
    /// Tries to take the cooldown slot for one customer. <c>true</c> when the caller may call the Bot API now;
    /// <c>false</c> when a call already happened inside the window.
    /// </summary>
    public bool TryAcquire(Guid tenantId, Guid customerId) =>
        TryAcquire(tenantId, customerId, Environment.TickCount64);

    /// <summary>Test seam for the monotonic clock; <paramref name="monotonicMilliseconds"/> is any increasing value.</summary>
    public bool TryAcquire(Guid tenantId, Guid customerId, long monotonicMilliseconds)
    {
        SweepWhenLarge(monotonicMilliseconds);

        var key = (tenantId, customerId);
        var expiresAt = monotonicMilliseconds + _windowMilliseconds;

        for (var attempt = 0; attempt < _maxAttempts; attempt++)
        {
            if (!_expiresAt.TryGetValue(key, out var current))
            {
                if (_expiresAt.TryAdd(key, expiresAt))
                {
                    return true;
                }

                continue;
            }

            if (current > monotonicMilliseconds)
            {
                return false;
            }

            if (_expiresAt.TryUpdate(key, expiresAt, current))
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>
    /// Gives back a slot taken by <see cref="TryAcquire(Guid, Guid)"/> when the attempt never reached the
    /// Bot API (its caller aborted). A <c>getChat</c> that answered — even with "chat not found" — keeps the
    /// window, because that answer is exactly what the cooldown is there to stop repeating.
    /// </summary>
    public void Release(Guid tenantId, Guid customerId) => _expiresAt.TryRemove((tenantId, customerId), out _);

    private void SweepWhenLarge(long monotonicMilliseconds)
    {
        if (_expiresAt.Count <= _sweepThreshold)
        {
            return;
        }

        foreach (var entry in _expiresAt)
        {
            if (entry.Value <= monotonicMilliseconds)
            {
                _expiresAt.TryRemove(entry);
            }
        }
    }
}
