namespace TelegramCrm.Infrastructure.Campaigns;

/// <summary>
/// The single global budget of campaign messages (v0.6.0-contract §4.2): at most <see cref="MaxMessagesPerSecond"/>
/// sends in any one-second window, at most one send per millisecond, and a hard pause the whole worker honours when
/// Telegram answers 429.
/// </summary>
/// <remarks>
/// <para>
/// This type is a singleton and the process-wide truth: a per-campaign or per-tenant limiter would multiply the real
/// throughput by the number of active shops and the bot would be throttled by Telegram instead of by us — which is
/// exactly the failure that loses recipients.
/// </para>
/// <para>
/// Why the burst window is a fixed one-second bucket rather than a token bucket: 18 msg/s is chosen to sit under Telegram's
/// ~30 msg/s per-bot limit for a DM burst, so the bucket only has to keep the average honest. A fixed bucket refills the
/// whole allowance at the window edge (18 sends may go out in one burst), which is harmless at this size and trivial to
/// reason about in a test — the alternative (smooth refill) hides a 10 ms pacing bug inside an average.
/// </para>
/// <para>
/// The <see cref="Pause"/> path is asynchronous with the API's own advice: a 429 carries <c>retry_after</c>, and while a
/// pause is active <see cref="TryAcquire"/> returns <c>false</c> without consuming any allowance, so the worker neither
/// sends nor burns the budget while it waits.
/// </para>
/// <para>
/// <b>The clock is injected on purpose.</b> Both limits are measured against a monotonic timestamp:
/// <see cref="MinIntervalMilliseconds"/> is real wall-clock pacing, so how many messages one dispatch tick can send
/// depends on how fast the box is — a tick of six recipients either fits inside the one-millisecond floor or does not,
/// run to run, machine to machine. Production must keep that real clock (<see cref="TimeProvider.System"/>, registered in
/// <c>CampaignRegistration</c>), and a test that drives a single tick asserts on a clock that advances deterministically
/// instead of on the speed of the CI runner.
/// </para>
/// </remarks>
public sealed class CampaignRateLimiter
{
    /// <summary>Global ceiling of campaign messages per second (contract §4.2). The only place the number lives.</summary>
    public const int MaxMessagesPerSecond = 18;

    /// <summary>Length of the accounting window.</summary>
    public const int WindowMilliseconds = 1000;

    /// <summary>Minimum spacing between two sends, so a burst cannot be issued in a single instant.</summary>
    public const int MinIntervalMilliseconds = 1;

    private readonly TimeProvider _timeProvider;
    private readonly long _windowTicks;
    private readonly long _minIntervalTicks;

    private readonly object _gate = new();

    private long _windowStart;
    private int _countInWindow;
    private long _lastAcquire;
    private long _pausedUntil;

    /// <summary>Creates the limiter on the given monotonic clock; production passes <see cref="TimeProvider.System"/>.</summary>
    public CampaignRateLimiter(TimeProvider timeProvider)
    {
        ArgumentNullException.ThrowIfNull(timeProvider);

        _timeProvider = timeProvider;
        _windowTicks = Math.Max(1, timeProvider.TimestampFrequency * WindowMilliseconds / 1000);
        _minIntervalTicks = Math.Max(1, timeProvider.TimestampFrequency * MinIntervalMilliseconds / 1000);
    }

    /// <summary>Takes one slot of the global budget. Returns <c>false</c> when the caller must wait a tick.</summary>
    public bool TryAcquire()
    {
        lock (_gate)
        {
            var now = _timeProvider.GetTimestamp();

            if (_pausedUntil > now)
            {
                return false;
            }

            if (_windowStart == 0 || now - _windowStart >= _windowTicks)
            {
                _windowStart = now;
                _countInWindow = 0;
            }

            if (_countInWindow >= MaxMessagesPerSecond)
            {
                return false;
            }

            if (_lastAcquire != 0 && now - _lastAcquire < _minIntervalTicks)
            {
                return false;
            }

            _countInWindow++;
            _lastAcquire = now;
            return true;
        }
    }

    /// <summary>
    /// Blocks the whole worker for <paramref name="retryAfterSeconds"/>. Called with the Bot API's own advice, never with a
    /// guessed backoff: pausing longer than necessary stalls every shop, pausing less re-triggers the 429.
    /// </summary>
    public void Pause(int retryAfterSeconds)
    {
        var seconds = Math.Clamp(retryAfterSeconds, 1, 60);

        lock (_gate)
        {
            var until = _timeProvider.GetTimestamp() + (_timeProvider.TimestampFrequency * seconds);
            if (until > _pausedUntil)
            {
                _pausedUntil = until;
            }
        }
    }

    /// <summary><c>true</c> while the worker must stay idle; <paramref name="remainingSeconds"/> is a ceiling.</summary>
    public bool IsPaused(out int remainingSeconds)
    {
        lock (_gate)
        {
            var now = _timeProvider.GetTimestamp();
            if (_pausedUntil <= now)
            {
                remainingSeconds = 0;
                return false;
            }

            var ticks = _pausedUntil - now;
            remainingSeconds = (int)Math.Ceiling((double)ticks / _timeProvider.TimestampFrequency);
            return true;
        }
    }

    /// <summary>Messages already taken from the current one-second window; exposed for observability and tests.</summary>
    public int CountInCurrentWindow
    {
        get
        {
            lock (_gate)
            {
                var now = _timeProvider.GetTimestamp();
                return _windowStart == 0 || now - _windowStart >= _windowTicks ? 0 : _countInWindow;
            }
        }
    }

    /// <summary>Clears the window, the spacing floor and any pause. Tests only.</summary>
    public void Reset()
    {
        lock (_gate)
        {
            _windowStart = 0;
            _countInWindow = 0;
            _lastAcquire = 0;
            _pausedUntil = 0;
        }
    }
}
