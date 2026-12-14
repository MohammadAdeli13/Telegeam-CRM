using System.Diagnostics;
using TelegramCrm.Infrastructure.Campaigns;

namespace TelegramCrm.UnitTests.Campaigns;

/// <summary>
/// The two limits of the v0.6.0 campaign budget (contract §4.2) on the clock production actually uses,
/// <see cref="TimeProvider.System"/>: one send per millisecond and at most eighteen per one-second window.
/// </summary>
/// <remarks>
/// The worker's fairness test runs on a stepping clock, so that a single dispatch tick is deterministic instead of
/// machine-speed dependent. These tests are the other half of that bargain: the real limiter, on the real monotonic
/// clock, still paces sends and still refuses the nineteenth.
/// </remarks>
public sealed class CampaignRateLimiterTests
{
    [Fact]
    public void Contract_42_IsPinnedToLiterals_NotToItsOwnConstants()
    {
        // qasec F1: the pacing tests below derive their expectations from the constants they
        // assert about, so changing 18/s or the 1 ms floor would keep them green while breaking
        // contract §4.2. These two literals are the contract; the constants must match them.
        Assert.Equal(18, CampaignRateLimiter.MaxMessagesPerSecond);
        Assert.Equal(1000, CampaignRateLimiter.WindowMilliseconds);
        Assert.Equal(1, CampaignRateLimiter.MinIntervalMilliseconds);
    }

    [Fact]
    public void TryAcquire_PacesConsecutiveSendsByAtLeastOneMillisecond()
    {
        var limiter = new CampaignRateLimiter(TimeProvider.System);
        var stamps = new List<long>(CampaignRateLimiter.MaxMessagesPerSecond);
        var deadline = Stopwatch.StartNew();

        while (stamps.Count < CampaignRateLimiter.MaxMessagesPerSecond && deadline.Elapsed < TimeSpan.FromSeconds(1))
        {
            if (limiter.TryAcquire())
            {
                stamps.Add(Stopwatch.GetTimestamp());
            }
            else
            {
                Thread.SpinWait(200);
            }
        }

        Assert.Equal(CampaignRateLimiter.MaxMessagesPerSecond, stamps.Count);

        // Measured gap can only be inflated by a stall, never shortened, so this is stable on a loaded runner: it is the
        // spacing the limiter itself enforces. The stamps are taken *after* TryAcquire returns, so a
        // measured gap can sit a fraction of a microsecond under the floor purely from that call's
        // latency; the slack is therefore pinned to 1 % of the floor (~10 µs) instead of the 5 % that
        // qasec F2 flagged, which was loose enough to hide a limiter admitting a materially short gap.
        var floorTicks = Stopwatch.Frequency * CampaignRateLimiter.MinIntervalMilliseconds / 1000;
        Assert.All(
            stamps.Zip(stamps.Skip(1), (previous, next) => next - previous),
            gap => Assert.True(
                gap >= floorTicks - (floorTicks / 100),
                $"a send left {gap * 1_000_000.0 / Stopwatch.Frequency:F0} µs after the previous one; the floor is " +
                $"{CampaignRateLimiter.MinIntervalMilliseconds} ms."));
    }

    [Fact]
    public void TryAcquire_RefusesTheNineteenthSendInsideOneWindow()
    {
        var limiter = new CampaignRateLimiter(TimeProvider.System);
        var budget = CampaignRateLimiter.MaxMessagesPerSecond;

        for (var attempt = 1; attempt <= 3; attempt++)
        {
            limiter.Reset();

            var acquired = FillWindow(limiter, budget);

            // A window that rolled over mid-burst (a stall longer than a second on a loaded runner) says nothing about
            // the nineteenth slot. Measure the burst again rather than assert across two windows.
            if (acquired < budget || limiter.CountInCurrentWindow < budget)
            {
                continue;
            }

            Assert.False(limiter.TryAcquire(), "the nineteenth send must not fit in the same one-second window.");
            Assert.Equal(budget, limiter.CountInCurrentWindow);
            return;
        }

        Assert.Fail($"could not issue {budget} sends inside one one-second window within three attempts.");
    }

    private static int FillWindow(CampaignRateLimiter limiter, int budget)
    {
        var acquired = 0;
        var deadline = Stopwatch.StartNew();

        while (acquired < budget && deadline.Elapsed < TimeSpan.FromSeconds(1))
        {
            if (limiter.TryAcquire())
            {
                acquired++;
            }
            else
            {
                Thread.SpinWait(200);
            }
        }

        return acquired;
    }
}
