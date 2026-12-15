using System.Globalization;
using TelegramCrm.Application.Coupons;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.UnitTests.Coupons;

/// <summary>
/// v0.4.0 QA-sweep §1.5.2 — the coupon window is a UTC instant everywhere.
///
/// A Jalali day picked in the Mini App is the merchant's local midnight, i.e. an ISO instant with
/// a +03:30 offset. PostgreSQL's `timestamp with time zone` only accepts offset 0, so the value has
/// to be folded onto UTC at the boundary — and folded back onto the merchant's wall clock, it must
/// still be the same Jalali day. PersianCalendar, not a hardcoded Gregorian literal, decides what
/// day ۱۴۰۵/۰۹/۲۱ is, so these tests cannot drift with the calendar.
/// </summary>
public sealed class CouponWindowTests
{
    /// <summary>Iran has had no DST since 2022.</summary>
    private static readonly TimeSpan _iran = TimeSpan.FromMinutes(210);

    private static readonly PersianCalendar _persian = new();

    [Fact]
    public void JalaliDayNormalisesToUtcAndComesBackToTheSameDay()
    {
        // «۱۴۰۵/۰۹/۲۱» as the merchant picks it: local midnight of that Jalali day.
        var picked = IranMidnight(1405, 9, 21);
        Assert.Equal(new DateTime(2026, 12, 12), picked.Date);

        var utc = CouponWindow.ToUtc(picked);

        Assert.NotNull(utc);
        Assert.Equal(TimeSpan.Zero, utc!.Value.Offset);
        Assert.Equal(new DateTimeOffset(2026, 12, 11, 20, 30, 0, TimeSpan.Zero), utc.Value);

        // Refresh/reopen round trip: the stored instant rendered on the merchant's clock is the
        // same local midnight, so the calendar field shows ۱۴۰۵/۰۹/۲۱ again — not ۰۹/۲۰.
        var back = utc.Value.ToOffset(_iran);
        Assert.Equal(new DateTimeOffset(2026, 12, 12, 0, 0, 0, _iran), back);
        Assert.Equal((1405, 9, 21), JalaliDay(back));
    }

    [Fact]
    public void LeapEsfandLastDayIsNotOffByADay()
    {
        // ۱۴۰۳ is a leap year, so ۱۴۰۳/۱۲/۳۰ exists (۲۰۲۵-۰۳-۲۰) and is the case a naive
        // 29-day Esfand or an off-by-one month table loses.
        Assert.True(_persian.IsLeapYear(1403));
        Assert.Equal(30, _persian.GetDaysInMonth(1403, 12));

        var picked = IranMidnight(1403, 12, 30);
        var utc = CouponWindow.ToUtc(picked);

        Assert.Equal(new DateTimeOffset(2025, 3, 19, 20, 30, 0, TimeSpan.Zero), utc!.Value);
        Assert.Equal((1403, 12, 30), JalaliDay(utc.Value.ToOffset(_iran)));

        // The very next instant is the new year, not a fifth day of Esfand.
        Assert.Equal(
            (1404, 1, 1),
            JalaliDay(utc.Value.AddDays(1).ToOffset(_iran)));
    }

    [Fact]
    public void MissingBoundsStayMissing()
    {
        Assert.Null(CouponWindow.ToUtc(null));

        // No start / no expiry is a legal coupon: the merged-state check must not invent a window.
        var coupon = new Coupon { Type = CouponType.Percent, Value = 10m, IsActive = true };
        CouponRequestRules.EnsureMergedStateIsValid(coupon);

        coupon.StartsAt = IranMidnight(1405, 9, 21);
        CouponRequestRules.EnsureMergedStateIsValid(coupon);
    }

    [Fact]
    public void AlreadyUtcValuesAreUnchanged()
    {
        var utc = new DateTimeOffset(2026, 12, 11, 20, 30, 0, TimeSpan.Zero);
        Assert.Equal(utc, CouponWindow.ToUtc(utc)!.Value);
        Assert.Equal(TimeSpan.Zero, CouponWindow.ToUtc(utc)!.Value.Offset);

        // Idempotent: normalising a normalised value (create response fed back through PATCH) holds.
        var once = CouponWindow.ToUtc(new DateTimeOffset(2026, 12, 12, 0, 0, 0, _iran))!.Value;
        Assert.Equal(once, CouponWindow.ToUtc(once)!.Value);
    }

    [Fact]
    public void ExpiryBeforeStartIsADomainErrorNotAWrite()
    {
        var inverted = new Coupon
        {
            Type = CouponType.Fixed,
            Value = 10m,
            StartsAt = CouponWindow.ToUtc(IranMidnight(1405, 9, 21)),
            ExpiresAt = CouponWindow.ToUtc(IranMidnight(1405, 9, 20)),
        };

        var domainError = Assert.Throws<DomainException>(() => CouponRequestRules.EnsureMergedStateIsValid(inverted));
        Assert.Equal("coupon_invalid_window", domainError.Code);

        var validation = new CreateCouponRequestValidator().Validate(new CreateCouponRequest(
            "WINDOW", "fixed", 10m,
            StartsAt: IranMidnight(1405, 9, 21),
            ExpiresAt: IranMidnight(1405, 9, 21)));
        Assert.Contains(validation.Errors, failure => failure.ErrorCode == "coupon_invalid_window");
    }

    [Fact]
    public void RangeChecksCompareInstantsNotWallClocks()
    {
        // Tehran 10:00 (06:30Z) → 07:00Z (= Tehran 10:30): the wall-clock literals read inverted,
        // the instants do not. Comparing the DateTimeOffset values compares UtcDateTime, so legal.
        var legal = new CreateCouponRequest(
            "MIXED", "fixed", 10m,
            StartsAt: new DateTimeOffset(2026, 12, 12, 10, 0, 0, _iran),
            ExpiresAt: new DateTimeOffset(2026, 12, 12, 7, 0, 0, TimeSpan.Zero));
        Assert.True(new CreateCouponRequestValidator().Validate(legal).IsValid);
        Assert.True(new UpdateCouponRequestValidator().Validate(
            new UpdateCouponRequest(StartsAt: legal.StartsAt, ExpiresAt: legal.ExpiresAt)).IsValid);
    }

    [Fact]
    public void EligibilityBoundariesAreTheUtcInstantsOfTheJalaliDay()
    {
        var startUtc = CouponWindow.ToUtc(IranMidnight(1405, 9, 21))!.Value;   // 2026-12-11T20:30Z
        var endUtc = CouponWindow.ToUtc(IranMidnight(1405, 9, 22))!.Value;     // 2026-12-12T20:30Z
        var coupon = new Coupon
        {
            Type = CouponType.Fixed,
            Value = 10m,
            IsActive = true,
            StartsAt = startUtc,
            ExpiresAt = endUtc,
        };

        // One minute before the merchant's midnight the coupon is genuinely not live yet …
        Assert.Equal(
            "coupon_not_started",
            Assert.Throws<DomainException>(() => CouponPricing.EnsureEligible(coupon, 100m, startUtc.AddMinutes(-1))).Code);

        // … and the boundary instant itself is live, all the way to the last tick of the day.
        CouponPricing.EnsureEligible(coupon, 100m, startUtc);
        CouponPricing.EnsureEligible(coupon, 100m, endUtc);
        Assert.Equal(
            "coupon_expired",
            Assert.Throws<DomainException>(() => CouponPricing.EnsureEligible(coupon, 100m, endUtc.AddTicks(1))).Code);
    }

    private static DateTimeOffset IranMidnight(int year, int month, int day) =>
        new(_persian.ToDateTime(year, month, day, 0, 0, 0, 0), _iran);

    private static (int Year, int Month, int Day) JalaliDay(DateTimeOffset value) =>
        (_persian.GetYear(value.DateTime), _persian.GetMonth(value.DateTime), _persian.GetDayOfMonth(value.DateTime));
}
