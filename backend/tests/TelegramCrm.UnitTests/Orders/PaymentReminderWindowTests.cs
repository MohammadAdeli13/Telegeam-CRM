using TelegramCrm.Application.Orders;

namespace TelegramCrm.UnitTests.Orders;

/// <summary>
/// W1 (ADR-0008 §1): the reminder window is a pure predicate — deadline strictly in the future, no further away
/// than the clamped lead — and the copy's minute count never drops below one.
/// </summary>
public sealed class PaymentReminderWindowTests
{
    private static readonly DateTimeOffset _now = new(2026, 12, 7, 12, 0, 0, TimeSpan.Zero);

    [Fact]
    public void NormalizeLeadMinutes_ClampsIntoFiveTo120()
    {
        Assert.Equal(5, PaymentReminderWindow.NormalizeLeadMinutes(0));
        Assert.Equal(5, PaymentReminderWindow.NormalizeLeadMinutes(-30));
        Assert.Equal(5, PaymentReminderWindow.NormalizeLeadMinutes(4));
        Assert.Equal(15, PaymentReminderWindow.NormalizeLeadMinutes(15));
        Assert.Equal(120, PaymentReminderWindow.NormalizeLeadMinutes(121));
        Assert.Equal(120, PaymentReminderWindow.NormalizeLeadMinutes(int.MaxValue));
    }

    [Fact]
    public void IsDue_OnlyInsideTheOpenHalfOpenWindow()
    {
        // Strictly ahead of now and at most lead minutes away.
        Assert.True(PaymentReminderWindow.IsDue(_now.AddMinutes(10), _now, 15));
        Assert.True(PaymentReminderWindow.IsDue(_now.AddMinutes(15), _now, 15)); // inclusive upper bound
        Assert.True(PaymentReminderWindow.IsDue(_now.AddSeconds(1), _now, 15));

        // Already elapsed → the auto-cancel sweep owns it, never the reminder.
        Assert.False(PaymentReminderWindow.IsDue(_now, _now, 15));
        Assert.False(PaymentReminderWindow.IsDue(_now.AddMinutes(-1), _now, 15));

        // Too far away.
        Assert.False(PaymentReminderWindow.IsDue(_now.AddMinutes(15).AddSeconds(1), _now, 15));

        // Receipt submitted (deadline cleared) or payment not required.
        Assert.False(PaymentReminderWindow.IsDue(null, _now, 15));
    }

    [Fact]
    public void IsDue_HonoursTheClampedLead_NotTheRawConfiguration()
    {
        // A nonsensical lead of 1 minute is clamped to 5, so a 3-minute deadline is still in the window...
        Assert.True(PaymentReminderWindow.IsDue(_now.AddMinutes(3), _now, 1));

        // ...and a lead of 10_000 minutes is clamped to 120, so two hours out is not.
        Assert.False(PaymentReminderWindow.IsDue(_now.AddMinutes(121), _now, 10_000));
    }

    [Theory]
    [InlineData(1, 1)] // the last minute still reads "1", never "0"
    [InlineData(59, 1)]
    [InlineData(60, 1)]
    [InlineData(61, 2)]
    [InlineData(600, 10)]
    public void RemainingMinutes_CeilsAndNeverDropsBelowOne(int secondsLeft, int expected)
    {
        Assert.Equal(
            expected,
            PaymentReminderWindow.RemainingMinutes(_now.AddSeconds(secondsLeft), _now));
    }

    [Fact]
    public void RemainingMinutes_OfAnElapsedDeadline_IsStillOne()
    {
        Assert.Equal(1, PaymentReminderWindow.RemainingMinutes(_now.AddMinutes(-30), _now));
    }

    [Fact]
    public void RemainingMinutes_OfACorruptFarFutureDeadline_Saturates()
    {
        Assert.Equal(
            int.MaxValue,
            PaymentReminderWindow.RemainingMinutes(DateTimeOffset.MaxValue, _now));
    }
}
