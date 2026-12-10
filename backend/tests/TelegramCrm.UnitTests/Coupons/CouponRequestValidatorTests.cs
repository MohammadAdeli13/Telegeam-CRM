using FluentValidation.Results;
using TelegramCrm.Application.Coupons;

namespace TelegramCrm.UnitTests.Coupons;

/// <summary>
/// Contract §1.2 — a code containing whitespace must ALWAYS surface as coupon_code_whitespace,
/// and `Validation.CheckAsync` gives that domain code precedence over unrelated field failures so
/// the response is 422 (never 400 validation_failed). API-level proof lives in
/// CouponSystemTests (a whitespace code plus an invalid percent value still answers 422).
/// </summary>
public sealed class CouponRequestValidatorTests
{
    private static CouponPreviewRequest PreviewRequest(string code) =>
        new(code, [new TelegramCrm.Application.Storefront.CartLineRequest(Guid.NewGuid(), 1)]);

    [Fact]
    public void WhitespaceWinsOverOtherFieldErrors()
    {
        var result = new CreateCouponRequestValidator().Validate(
            new CreateCouponRequest("SA VE10", "percent", 150m));

        Assert.False(result.IsValid);
        Assert.Contains(result.Errors, failure => failure.ErrorCode == CouponRequestRules.CodeWhitespaceErrorCode);
    }

    [Fact]
    public void WhitespaceOnlyCodeReportsWhitespaceNotEmptiness()
    {
        var failure = Assert.Single(
            new CreateCouponRequestValidator().Validate(new CreateCouponRequest("   ", "percent", 10m)).Errors);
        Assert.Equal(CouponRequestRules.CodeWhitespaceErrorCode, failure.ErrorCode);
    }

    [Fact]
    public void PatchAndPreviewValidatorsAgree()
    {
        Assert.Contains(
            new UpdateCouponRequestValidator().Validate(new UpdateCouponRequest(Code: "a\tb", Value: 0m)).Errors,
            failure => failure.ErrorCode == CouponRequestRules.CodeWhitespaceErrorCode);

        Assert.Contains(
            new CouponPreviewRequestValidator().Validate(PreviewRequest(" . ")).Errors,
            failure => failure.ErrorCode == CouponRequestRules.CodeWhitespaceErrorCode);
    }

    [Theory]
    [InlineData("Save10")]
    [InlineData("save10")]
    [InlineData("SAVE-10")]
    public void ValidCodesPass(string code)
    {
        var result = new CreateCouponRequestValidator().Validate(new CreateCouponRequest(code, "fixed", 1000m));
        Assert.True(result.IsValid, string.Join("; ", result.Errors.Select(e => e.ErrorMessage)));
    }

    [Fact]
    public void NonWhitespaceFailuresStillReportTheirOwnCode()
    {
        ValidationResult result = new CreateCouponRequestValidator().Validate(
            new CreateCouponRequest("SAVE10", "percent", 150m));
        Assert.False(result.IsValid);
        Assert.Contains(result.Errors, failure => failure.ErrorCode == "coupon_invalid_value");
    }
}
