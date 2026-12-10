using TelegramCrm.Application.Coupons;
using TelegramCrm.Application.Storefront;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.UnitTests.Coupons;

public sealed class CouponPricingTests
{
    private static readonly DateTimeOffset _now = new(2026, 12, 8, 12, 0, 0, TimeSpan.Zero);

    [Theory]
    [MemberData(nameof(DiscountCases))]
    public void DiscountIsRoundedCappedAndClamped(CouponType type, decimal value, decimal? cap, decimal subtotal, decimal expected)
    {
        var coupon = new Coupon { Type = type, Value = value, MaxDiscountAmount = cap };
        Assert.Equal(expected, CouponPricing.CalculateDiscount(coupon, subtotal));
    }

    public static TheoryData<CouponType, decimal, decimal?, decimal, decimal> DiscountCases => new()
    {
        { CouponType.Percent, 25m, null, 1000m, 250m },
        { CouponType.Percent, 25m, 100m, 1000m, 100m },
        { CouponType.Fixed, 1200m, null, 1000m, 1000m },
        { CouponType.Fixed, 1200m, null, 0m, 0m },
    };

    [Fact]
    public void MinimumOrderBoundaryIsInclusive()
    {
        var coupon = new Coupon { IsActive = true, MinOrderAmount = 100m };
        CouponPricing.EnsureEligible(coupon, 100m, _now);
        Assert.Equal("coupon_min_order_not_met", Assert.Throws<DomainException>(() => CouponPricing.EnsureEligible(coupon, 99.99m, _now)).Code);
    }

    [Fact]
    public void WindowBoundariesAreInclusive()
    {
        var coupon = new Coupon { IsActive = true, StartsAt = _now, ExpiresAt = _now };
        CouponPricing.EnsureEligible(coupon, 0m, _now);
        Assert.Equal("coupon_not_started", Assert.Throws<DomainException>(() => CouponPricing.EnsureEligible(coupon, 0m, _now.AddTicks(-1))).Code);
        Assert.Equal("coupon_expired", Assert.Throws<DomainException>(() => CouponPricing.EnsureEligible(coupon, 0m, _now.AddTicks(1))).Code);
    }

    [Fact]
    public void UsageLimitBoundaryAndPrecedenceAreStable()
    {
        var spent = new Coupon { IsActive = true, StartsAt = _now.AddDays(1), ExpiresAt = _now.AddDays(-1), UsageLimit = 1, UsedCount = 1, MinOrderAmount = 100m };
        Assert.Equal("coupon_not_started", Assert.Throws<DomainException>(() => CouponPricing.EnsureEligible(spent, 0m, _now)).Code);
        spent.StartsAt = null;
        Assert.Equal("coupon_expired", Assert.Throws<DomainException>(() => CouponPricing.EnsureEligible(spent, 0m, _now)).Code);
        spent.ExpiresAt = null;
        Assert.Equal("coupon_usage_limit_reached", Assert.Throws<DomainException>(() => CouponPricing.EnsureEligible(spent, 0m, _now)).Code);
        spent.UsedCount = 0;
        Assert.Equal("coupon_min_order_not_met", Assert.Throws<DomainException>(() => CouponPricing.EnsureEligible(spent, 0m, _now)).Code);
        Assert.Equal("coupon_not_found", Assert.Throws<DomainException>(() => CouponPricing.EnsureEligible(null, 1000m, _now)).Code);
        spent.IsActive = false;
        Assert.Equal("coupon_inactive", Assert.Throws<DomainException>(() => CouponPricing.EnsureEligible(spent, 1000m, _now)).Code);
    }

    [Theory]
    [InlineData("percent", 1, true)]
    [InlineData("percent", 25, true)]
    [InlineData("percent", 100, true)]
    [InlineData("percent", 25.5, false)]
    [InlineData("percent", 101, false)]
    [InlineData("fixed", 0, false)]
    public void CreateValidatorEnforcesValueRules(string type, decimal value, bool valid)
    {
        var result = new CreateCouponRequestValidator().Validate(new CreateCouponRequest("code", type, value));
        Assert.Equal(valid, result.IsValid);
    }

    [Fact]
    public void CreateValidatorCoversCouponBoundariesAndCodeLength()
    {
        var validator = new CreateCouponRequestValidator();
        Assert.True(validator.Validate(new CreateCouponRequest(new string('a', 32), "percent", 100m)).IsValid);
        Assert.False(validator.Validate(new CreateCouponRequest(new string('a', 33), "fixed", 1m)).IsValid);
        Assert.False(validator.Validate(new CreateCouponRequest("x", "percent", 0m)).IsValid);
        Assert.False(validator.Validate(new CreateCouponRequest("x", "percent", 101m)).IsValid);
        Assert.False(validator.Validate(new CreateCouponRequest("x", "percent", 25.5m)).IsValid);
        Assert.True(validator.Validate(new CreateCouponRequest("x", "fixed", 0.01m)).IsValid);
        Assert.False(validator.Validate(new CreateCouponRequest("x", "fixed", 0m)).IsValid);
        Assert.False(validator.Validate(new CreateCouponRequest("x", "percent", 10m, UsageLimit: 1_000_001)).IsValid);
        Assert.False(validator.Validate(new CreateCouponRequest("x", "fixed", 10m, StartsAt: _now, ExpiresAt: _now)).IsValid);
        Assert.True(validator.Validate(new CreateCouponRequest("x", "fixed", 10m, StartsAt: _now, ExpiresAt: _now.AddTicks(1))).IsValid);
    }

    [Theory]
    [InlineData(" Save10")]
    [InlineData("Save10 ")]
    [InlineData("Sa ve10")]
    [InlineData("\tSave10")]
    [InlineData("Save10\n")]
    [InlineData(" ")]
    public void CouponCodeValidatorsRejectAnyUnicodeWhitespaceOnCreateUpdateAndPreview(string code)
    {
        var create = new CreateCouponRequestValidator().Validate(new CreateCouponRequest(code, "fixed", 1m));
        Assert.False(create.IsValid);
        Assert.Equal(CouponRequestRules.CodeWhitespaceErrorCode, Assert.Single(create.Errors).ErrorCode);

        var update = new UpdateCouponRequestValidator().Validate(new UpdateCouponRequest(Code: code));
        Assert.False(update.IsValid);
        Assert.Equal(CouponRequestRules.CodeWhitespaceErrorCode, Assert.Single(update.Errors).ErrorCode);

        var preview = new CouponPreviewRequestValidator()
            .Validate(new CouponPreviewRequest(code, [new CartLineRequest(Guid.NewGuid(), 1)]));
        Assert.False(preview.IsValid);
        Assert.Equal(CouponRequestRules.CodeWhitespaceErrorCode, Assert.Single(preview.Errors).ErrorCode);
    }

    [Fact]
    public void CouponCodeValidatorsKeepNotEmptyAndPreserveCaseExactly()
    {
        Assert.False(new CreateCouponRequestValidator().Validate(new CreateCouponRequest("", "fixed", 1m)).IsValid);
        Assert.False(new UpdateCouponRequestValidator().Validate(new UpdateCouponRequest(Code: "")).IsValid);
        Assert.False(new CouponPreviewRequestValidator()
            .Validate(new CouponPreviewRequest("", [new CartLineRequest(Guid.NewGuid(), 1)])).IsValid);

        // Case is preserved verbatim: "Save10" and "save10" are both accepted as distinct codes.
        Assert.True(new CreateCouponRequestValidator().Validate(new CreateCouponRequest("Save10", "fixed", 1m)).IsValid);
        Assert.True(new CreateCouponRequestValidator().Validate(new CreateCouponRequest("save10", "fixed", 1m)).IsValid);
    }

    [Fact]
    public void CouponServiceCreateGuardRejectsWhitespaceAsDomainError() =>
        Assert.Equal(
            CouponRequestRules.CodeWhitespaceErrorCode,
            Assert.Throws<DomainException>(() => CouponRequestRules.EnsureCodeHasNoWhitespace(" a ")).Code);

    [Theory]
    [InlineData(0, false)]
    [InlineData(1, true)]
    [InlineData(1_000_000, true)]
    [InlineData(1_000_001, false)]
    public void ValidatorsEnforceUsageBounds(int limit, bool valid)
    {
        Assert.Equal(valid, new CreateCouponRequestValidator().Validate(new CreateCouponRequest("code", "fixed", 1m, UsageLimit: limit)).IsValid);
        Assert.Equal(valid, new UpdateCouponRequestValidator().Validate(new UpdateCouponRequest(UsageLimit: limit)).IsValid);
    }

    [Fact]
    public void UpdateValidatorCoversValueWindowAndCodeBoundaries()
    {
        var validator = new UpdateCouponRequestValidator();
        Assert.True(validator.Validate(new UpdateCouponRequest()).IsValid);
        Assert.True(validator.Validate(new UpdateCouponRequest(Type: "percent", Value: 1m, Code: new string('a', 32))).IsValid);
        Assert.True(validator.Validate(new UpdateCouponRequest(Type: "percent", Value: 100m)).IsValid);
        Assert.False(validator.Validate(new UpdateCouponRequest(Type: "percent", Value: 100.1m)).IsValid);
        Assert.False(validator.Validate(new UpdateCouponRequest(Type: "percent", Value: 0.5m)).IsValid);
        Assert.True(validator.Validate(new UpdateCouponRequest(Type: "fixed", Value: 0.01m)).IsValid);
        Assert.False(validator.Validate(new UpdateCouponRequest(Value: 0m)).IsValid);
        Assert.False(validator.Validate(new UpdateCouponRequest(Code: " ")).IsValid);
        Assert.False(validator.Validate(new UpdateCouponRequest(Code: new string('a', 33))).IsValid);
        Assert.False(validator.Validate(new UpdateCouponRequest(StartsAt: _now, ExpiresAt: _now.AddTicks(-1))).IsValid);
        Assert.True(validator.Validate(new UpdateCouponRequest(StartsAt: _now, ExpiresAt: _now.AddTicks(1))).IsValid);
    }

    [Fact]
    public void CreateValidatorRejectsInvalidWindowAndUsageLimit()
    {
        var validator = new CreateCouponRequestValidator();
        Assert.False(validator.Validate(new CreateCouponRequest("code", "fixed", 1, UsageLimit: 0)).IsValid);
        Assert.False(validator.Validate(new CreateCouponRequest("code", "fixed", 1, StartsAt: _now, ExpiresAt: _now)).IsValid);
    }
}
