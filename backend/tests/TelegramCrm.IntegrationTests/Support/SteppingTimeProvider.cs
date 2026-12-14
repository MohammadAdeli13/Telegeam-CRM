namespace TelegramCrm.IntegrationTests.Support;

/// <summary>
/// A monotonic clock that moves a fixed step forward on every read instead of following wall time.
/// </summary>
/// <remarks>
/// <para>
/// <see cref="TelegramCrm.Infrastructure.Campaigns.CampaignRateLimiter"/> spaces campaign sends by
/// <see cref="TelegramCrm.Infrastructure.Campaigns.CampaignRateLimiter.MinIntervalMilliseconds"/> of real time, so how
/// much a single dispatch tick can deliver otherwise depends on how fast the machine is: a six-recipient tick fits
/// inside the floor on a slow box and is cut short on a fast one. That is correct production pacing and a terrible test
/// oracle, so the campaign test host registers this clock and a tick's spacing becomes a property of the test.
/// </para>
/// <para>
/// Only <see cref="GetTimestamp"/> is faked. Nothing under test wants a fake wall clock: recipients, leases and campaign
/// state are stamped by the real <c>IClock</c>, and mixing the two would put a fabricated <c>Now</c> into the database.
/// </para>
/// </remarks>
internal sealed class SteppingTimeProvider : TimeProvider
{
    private long _ticks;

    /// <summary>Creates the clock; each read advances it by <paramref name="stepMilliseconds"/> (never below the floor).</summary>
    internal SteppingTimeProvider(int stepMilliseconds = 2)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(stepMilliseconds, 1);

        StepTicks = Math.Max(1, TimestampFrequency * stepMilliseconds / 1000);
    }

    private long StepTicks { get; }

    /// <summary>The next read happens <see cref="StepTicks"/> later; concurrent ticks share one monotonic sequence.</summary>
    public override long GetTimestamp() => Interlocked.Add(ref _ticks, StepTicks);
}
