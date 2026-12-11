using FluentValidation;
using TelegramCrm.Application.Storefront;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Coupons;

/// <summary>Merchant-facing coupon representation.</summary>
public sealed record CouponDto(Guid Id, string Code, string Type, decimal Value, decimal? MinOrderAmount, decimal? MaxDiscountAmount, int? UsageLimit, int UsedCount, DateTimeOffset? StartsAt, DateTimeOffset? ExpiresAt, bool IsActive, DateTimeOffset CreatedAt, DateTimeOffset UpdatedAt, Guid? ApplicableTagId = null, string? ApplicableTagName = null, bool AllowOnDiscountedProducts = true);

/// <summary>Creates a tenant-scoped coupon.</summary>
public sealed record CreateCouponRequest(string Code, string Type, decimal Value, decimal? MinOrderAmount = null, decimal? MaxDiscountAmount = null, int? UsageLimit = null, DateTimeOffset? StartsAt = null, DateTimeOffset? ExpiresAt = null, bool IsActive = true, Guid? ApplicableTagId = null, bool AllowOnDiscountedProducts = true);

/// <summary>
/// Partially updates a coupon; null fields are left unchanged. <see cref="ApplicableTagId"/> follows the
/// same rule, with <see cref="Guid.Empty"/> as the explicit "clear the tag restriction" value.
/// </summary>
public sealed record UpdateCouponRequest(string? Code = null, string? Type = null, decimal? Value = null, decimal? MinOrderAmount = null, decimal? MaxDiscountAmount = null, int? UsageLimit = null, DateTimeOffset? StartsAt = null, DateTimeOffset? ExpiresAt = null, bool? IsActive = null, Guid? ApplicableTagId = null, bool? AllowOnDiscountedProducts = null);

/// <summary>Buyer request to validate a coupon against a server-priced cart.</summary>
public sealed record CouponPreviewRequest(string Code, IReadOnlyList<CartLineRequest> Items, Guid? ShippingMethodId = null);

/// <summary>Coupon discount preview with server-computed cart totals.</summary>
public sealed record CouponPreviewDto(string Code, string Type, decimal Value, decimal DiscountAmount, decimal SubtotalAmount, decimal ShippingAmount, decimal TotalAmount, string Currency);

/// <summary>Coupon request validation helpers.</summary>
public static class CouponRequestRules
{
    /// <summary>Structured code for a coupon code that contains whitespace (HTTP 422).</summary>
    public const string CodeWhitespaceErrorCode = "coupon_code_whitespace";

    /// <summary>English fallback message; the Mini App localises the code per locale.</summary>
    public const string CodeWhitespaceMessage = "A discount code cannot contain spaces.";

    public static bool TryParseType(string? value, out CouponType type) =>
        Enum.TryParse(value, ignoreCase: true, out type) && (type == CouponType.Percent || type == CouponType.Fixed);

    /// <summary>True when the code contains any Unicode whitespace (leading, trailing or interior).</summary>
    public static bool ContainsWhitespace(string? code) => code is not null && code.Any(char.IsWhiteSpace);

    /// <summary>
    /// Rejects whitespace in coupon codes at the application boundary only — never via a DB rule,
    /// because production may already hold legacy rows such as "T 66 T" that must stay readable.
    /// </summary>
    public static void EnsureCodeHasNoWhitespace(string? code)
    {
        if (ContainsWhitespace(code))
        {
            throw new DomainException(CodeWhitespaceErrorCode, CodeWhitespaceMessage);
        }
    }

    /// <summary>
    /// Validates the coupon as it will be persisted, not just the PATCH fragments. A partial update
    /// that is individually legal can still produce an invalid document (percent coupon patched to
    /// value 150 without repeating `type`, a window that only became inverted once the other bound
    /// was stored, a usage limit below the already-recorded `UsedCount`, a cap left on a fixed
    /// coupon after switching type), and those must fail with a stable code instead of reaching the
    /// database constraints and surfacing as a 500.
    /// </summary>
    public static void EnsureMergedStateIsValid(Coupon coupon)
    {
        if (coupon.Type == CouponType.Percent &&
            (coupon.Value <= 0m || coupon.Value > 100m || decimal.Truncate(coupon.Value) != coupon.Value))
        {
            throw new DomainException("coupon_invalid_value", "A percentage coupon must be a whole number from 1 to 100.");
        }

        if (coupon.Type == CouponType.Fixed && coupon.Value <= 0m)
        {
            throw new DomainException("coupon_invalid_value", "A fixed coupon needs a positive amount.");
        }

        if (coupon.MaxDiscountAmount.HasValue && coupon.Type != CouponType.Percent)
        {
            throw new DomainException("coupon_invalid_value", "Only a percentage coupon can carry a maximum discount cap.");
        }

        if (coupon.MaxDiscountAmount is <= 0m || coupon.MinOrderAmount is < 0m)
        {
            throw new DomainException("coupon_invalid_value", "Coupon amounts must be positive.");
        }

        if (coupon.UsageLimit is < 1 or > 1_000_000 || (coupon.UsageLimit.HasValue && coupon.UsedCount > coupon.UsageLimit.Value))
        {
            throw new DomainException("coupon_usage_limit_invalid", "The usage limit is not valid for this coupon.");
        }

        if (coupon.StartsAt.HasValue && coupon.ExpiresAt.HasValue && coupon.ExpiresAt <= coupon.StartsAt)
        {
            throw new DomainException("coupon_invalid_window", "The coupon window must end after it starts.");
        }
    }
}

/// <summary>Validates coupon creation requests.</summary>
public sealed class CreateCouponRequestValidator : AbstractValidator<CreateCouponRequest>
{
    public CreateCouponRequestValidator()
    {
        // Whitespace stops first so a whitespace-only code yields exactly coupon_code_whitespace,
        // while the empty code keeps its NotEmpty failure.
        RuleFor(x => x.Code).Cascade(CascadeMode.Stop)
            .Must(code => !CouponRequestRules.ContainsWhitespace(code))
            .WithErrorCode(CouponRequestRules.CodeWhitespaceErrorCode)
            .NotEmpty()
            .MaximumLength(32);
        RuleFor(x => x.Type).Must(value => CouponRequestRules.TryParseType(value, out _));
        RuleFor(x => x.Value).GreaterThan(0m);
        RuleFor(x => x).Must(x => !CouponRequestRules.TryParseType(x.Type, out var type) || type != CouponType.Percent || (x.Value <= 100m && decimal.Truncate(x.Value) == x.Value)).WithErrorCode("coupon_invalid_value");
        RuleFor(x => x).Must(x => x.MaxDiscountAmount is null || (CouponRequestRules.TryParseType(x.Type, out var type) && type == CouponType.Percent && x.MaxDiscountAmount > 0m)).WithErrorCode("coupon_invalid_value");
        RuleFor(x => x.MinOrderAmount).GreaterThanOrEqualTo(0m).When(x => x.MinOrderAmount.HasValue);
        RuleFor(x => x.UsageLimit).InclusiveBetween(1, 1_000_000).When(x => x.UsageLimit.HasValue).WithErrorCode("coupon_usage_limit_invalid");
        RuleFor(x => x).Must(x => !x.StartsAt.HasValue || !x.ExpiresAt.HasValue || x.ExpiresAt > x.StartsAt).WithErrorCode("coupon_invalid_window");
    }
}

/// <summary>Validates coupon update requests while permitting omitted fields.</summary>
public sealed class UpdateCouponRequestValidator : AbstractValidator<UpdateCouponRequest>
{
    public UpdateCouponRequestValidator()
    {
        RuleFor(x => x.Code).Cascade(CascadeMode.Stop)
            .Must(code => !CouponRequestRules.ContainsWhitespace(code))
            .WithErrorCode(CouponRequestRules.CodeWhitespaceErrorCode)
            .NotEmpty()
            .MaximumLength(32)
            .When(x => x.Code is not null);
        RuleFor(x => x.Type).Must(value => value is null || CouponRequestRules.TryParseType(value, out _));
        RuleFor(x => x.Value).GreaterThan(0m).When(x => x.Value.HasValue);
        RuleFor(x => x).Must(x => x.Type is null || !CouponRequestRules.TryParseType(x.Type, out var type) || type != CouponType.Percent || !x.Value.HasValue || (x.Value <= 100m && decimal.Truncate(x.Value.Value) == x.Value.Value)).WithErrorCode("coupon_invalid_value");
        RuleFor(x => x).Must(x => x.MaxDiscountAmount is null || x.MaxDiscountAmount > 0m).WithErrorCode("coupon_invalid_value");
        RuleFor(x => x.MinOrderAmount).GreaterThanOrEqualTo(0m).When(x => x.MinOrderAmount.HasValue);
        RuleFor(x => x.UsageLimit).InclusiveBetween(1, 1_000_000).When(x => x.UsageLimit.HasValue).WithErrorCode("coupon_usage_limit_invalid");
        RuleFor(x => x).Must(x => !x.StartsAt.HasValue || !x.ExpiresAt.HasValue || x.ExpiresAt > x.StartsAt).WithErrorCode("coupon_invalid_window");
    }
}

/// <summary>Validates coupon preview requests.</summary>
public sealed class CouponPreviewRequestValidator : AbstractValidator<CouponPreviewRequest>
{
    public CouponPreviewRequestValidator()
    {
        RuleFor(x => x.Code).Cascade(CascadeMode.Stop)
            .Must(code => !CouponRequestRules.ContainsWhitespace(code))
            .WithErrorCode(CouponRequestRules.CodeWhitespaceErrorCode)
            .NotEmpty()
            .MaximumLength(32);
        RuleFor(x => x.Items).NotNull().NotEmpty().Must(items => items.Count <= 50);
        RuleForEach(x => x.Items).ChildRules(line =>
        {
            line.RuleFor(l => l.ProductId).NotEmpty();
            line.RuleFor(l => l.Quantity).GreaterThan(0).LessThanOrEqualTo(1000);
        });
    }
}
