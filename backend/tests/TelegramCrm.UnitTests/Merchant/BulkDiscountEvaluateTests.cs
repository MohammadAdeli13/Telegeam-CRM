using TelegramCrm.Application.Merchant;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.UnitTests.Merchant;

/// <summary>
/// ADR-0009 §2.5: percent is capped at 100 (inclusive), and a fixed discount that reaches or passes
/// the price is reported as <c>fixed_discount_exceeds_price</c> instead of the generic
/// <c>price_not_below_base</c>. <see cref="BulkDiscountService.Evaluate"/> is pure, so no database
/// is needed.
/// </summary>
public sealed class BulkDiscountEvaluateTests
{
    [Fact]
    public void PercentAtTheUpperBound_IsAccepted()
    {
        Assert.Equal(100m, BulkDiscountLimits.MaxPercent);
        Assert.Equal(100m, BulkDiscountService.ResolveValue(BulkDiscountLimits.ModePercent, 100m));
    }

    [Fact]
    public void PercentAboveTheUpperBound_IsRejectedAsDiscountValueInvalid()
    {
        var exception = Assert.Throws<DomainException>(
            () => BulkDiscountService.ResolveValue(BulkDiscountLimits.ModePercent, 101m));

        Assert.Equal("discount_value_invalid", exception.Code);
    }

    [Fact]
    public void Percent100_LeavesNoPositivePrice_AndIsSkippedAsPriceNotBelowBase()
    {
        var outcome = BulkDiscountService.Evaluate(
            Row(price: 1_000m), BulkDiscountLimits.ModePercent, 100m, roundingStep: 1m);

        Assert.Null(outcome.NewPrice);
        Assert.Null(outcome.BasePrice);
        Assert.Equal(BulkDiscountLimits.ReasonPriceNotBelowBase, outcome.Reason);
    }

    [Theory]
    [InlineData(10)]
    [InlineData(11)]
    public void FixedAtOrAboveThePrice_ReportsFixedDiscountExceedsPrice(decimal amount)
    {
        var outcome = BulkDiscountService.Evaluate(
            Row(price: 10m), BulkDiscountLimits.ModeFixed, amount, roundingStep: 1m);

        Assert.Null(outcome.NewPrice);
        Assert.Null(outcome.BasePrice);
        Assert.Equal(BulkDiscountLimits.ReasonFixedExceedsPrice, outcome.Reason);
    }

    [Fact]
    public void FixedBelowThePrice_StillAppliesAndCapturesTheBase()
    {
        var outcome = BulkDiscountService.Evaluate(
            Row(price: 100m), BulkDiscountLimits.ModeFixed, 10m, roundingStep: 1m);

        Assert.Equal(90m, outcome.NewPrice);
        Assert.Equal(100m, outcome.BasePrice);
        Assert.Null(outcome.Reason);
    }

    [Fact]
    public void ProductDiscount_UpdatesBaseAndOnlyExplicitVariantPrice()
    {
        var inheritedId = Guid.NewGuid();
        var explicitId = Guid.NewGuid();
        var outcome = BulkDiscountService.Evaluate(
            new BulkDiscountService.ProductRow(
                Guid.NewGuid(),
                "Product",
                1_000m,
                CompareAtPrice: null,
                DiscountBasePrice: null,
                Exists: true,
                Variants:
                [
                    new BulkDiscountService.VariantRow(inheritedId, null, null, null, true, 1_000m),
                    new BulkDiscountService.VariantRow(explicitId, 800m, null, null, true, 800m),
                ]),
            BulkDiscountLimits.ModePercent,
            10m,
            roundingStep: 1m);

        Assert.Equal(1_000m, outcome.BasePrice);
        Assert.Equal(900m, outcome.NewPrice);
        var write = Assert.Single(outcome.VariantWrites!);
        Assert.Equal(explicitId, write.VariantId);
        Assert.Equal(800m, write.BasePrice);
        Assert.Equal(720m, write.NewPrice);
        Assert.DoesNotContain(outcome.VariantWrites!, candidate => candidate.VariantId == inheritedId);
    }

    [Fact]
    public void ClearDiscount_RestoresProductAndExplicitVariantWhileInheritedVariantRemainsNull()
    {
        var inheritedId = Guid.NewGuid();
        var explicitId = Guid.NewGuid();
        var outcome = BulkDiscountService.Evaluate(
            new BulkDiscountService.ProductRow(
                Guid.NewGuid(),
                "Product",
                900m,
                CompareAtPrice: null,
                DiscountBasePrice: 1_000m,
                Exists: true,
                Variants:
                [
                    new BulkDiscountService.VariantRow(inheritedId, null, null, null, true, 900m),
                    new BulkDiscountService.VariantRow(explicitId, 720m, null, 800m, true, 720m),
                ]),
            BulkDiscountLimits.ModeClear,
            0m,
            roundingStep: 1m);

        Assert.Equal(1_000m, outcome.NewPrice);
        Assert.Null(outcome.BasePrice);
        var write = Assert.Single(outcome.VariantWrites!);
        Assert.Equal(explicitId, write.VariantId);
        Assert.Equal(800m, write.NewPrice);
        Assert.Null(write.BasePrice);
        Assert.DoesNotContain(outcome.VariantWrites!, candidate => candidate.VariantId == inheritedId);
    }

    private static BulkDiscountService.ProductRow Row(decimal price) =>
        new(Guid.NewGuid(), "Product", price, CompareAtPrice: null, DiscountBasePrice: null, Exists: true);
}
