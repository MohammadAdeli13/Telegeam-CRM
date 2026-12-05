using TelegramCrm.Application.Telegram;

namespace TelegramCrm.UnitTests.Telegram;

/// <summary>
/// W6-3 — the in-process 5-minute window that keeps a double tap (or a retry loop) from spending Bot API quota.
/// The clock is injected as monotonic milliseconds, so these tests never depend on wall-clock time.
/// </summary>
public sealed class TelegramChatRefreshCooldownTests
{
    private static readonly Guid _tenant = Guid.NewGuid();
    private static readonly Guid _customer = Guid.NewGuid();

    [Fact]
    public void TryAcquire_AllowsTheFirstCall_AndDeniesASecondOneInsideTheSameWindow()
    {
        var cooldown = new TelegramChatRefreshCooldown();

        Assert.True(cooldown.TryAcquire(_tenant, _customer, 1_000_000));
        Assert.False(cooldown.TryAcquire(_tenant, _customer, 1_000_001));
        Assert.False(cooldown.TryAcquire(_tenant, _customer, 1_000_000 + (long)TelegramChatRefreshCooldown.Window.TotalMilliseconds - 1));
    }

    [Fact]
    public void TryAcquire_AllowsAgain_ExactlyWhenTheWindowElapsed()
    {
        var cooldown = new TelegramChatRefreshCooldown();
        var window = (long)TelegramChatRefreshCooldown.Window.TotalMilliseconds;

        Assert.True(cooldown.TryAcquire(_tenant, _customer, 5_000));
        Assert.False(cooldown.TryAcquire(_tenant, _customer, 5_000 + window - 1));
        Assert.True(cooldown.TryAcquire(_tenant, _customer, 5_000 + window));
        Assert.False(cooldown.TryAcquire(_tenant, _customer, 5_000 + window + 1));
    }

    [Fact]
    public void TryAcquire_ScopesTheWindowToTenantAndCustomer()
    {
        var cooldown = new TelegramChatRefreshCooldown();
        var otherCustomer = Guid.NewGuid();
        var otherTenant = Guid.NewGuid();

        Assert.True(cooldown.TryAcquire(_tenant, _customer, 10_000));

        // Same customer id in another tenant is a different row and a different window.
        Assert.True(cooldown.TryAcquire(otherTenant, _customer, 10_000));
        Assert.True(cooldown.TryAcquire(_tenant, otherCustomer, 10_000));
        Assert.False(cooldown.TryAcquire(_tenant, _customer, 10_000));
    }

    [Fact]
    public void Release_ReturnsTheSlot_SoAnAbortedCallDoesNotBurnTheWindow()
    {
        var cooldown = new TelegramChatRefreshCooldown();
        var window = (long)TelegramChatRefreshCooldown.Window.TotalMilliseconds;

        Assert.True(cooldown.TryAcquire(_tenant, _customer, 30_000));
        Assert.False(cooldown.TryAcquire(_tenant, _customer, 30_000));

        // The caller aborted before the Bot API answered → the next tap may try again immediately.
        cooldown.Release(_tenant, _customer);

        Assert.True(cooldown.TryAcquire(_tenant, _customer, 30_000));
        Assert.False(cooldown.TryAcquire(_tenant, _customer, 30_000 + window - 1));
    }

    [Fact]
    public void TryAcquire_IsThreadSafe_SoOnlyOneConcurrentCallWins()
    {
        var cooldown = new TelegramChatRefreshCooldown();
        var winners = 0;

        Parallel.For(0, 32, _ =>
        {
            if (cooldown.TryAcquire(_tenant, _customer, 20_000))
            {
                Interlocked.Increment(ref winners);
            }
        });

        Assert.Equal(1, winners);
    }
}
