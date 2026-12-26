using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.UnitTests.Currency;

/// <summary>
/// v0.3.0-a1 §2.8/§7.1 — <c>Product.CostPrice</c> follows <c>Price</c> through a currency change:
/// the same plan, the same ratio, the same rounding step and the same range guard, only when it is
/// set. A <c>null</c> cost stays <c>null</c>, <c>KeepRawNumbers</c> writes nothing, and the
/// price-only <c>ProductTotals</c> / samples are unchanged by cost prices (a cost is not a second
/// line item in a customer-facing total).
/// </summary>
public sealed class V021CurrencyTests
{
    private static readonly Guid _tenantId = Guid.Parse("99999999-9999-9999-9999-999999999999");

    [Fact]
    public async Task Change_ConvertsCostPriceWithTheSameRatioAndRounding_AndLeavesNullAlone()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var paidCost = await SeedProductAsync(db, price: 1234.50m, costPrice: 1234.50m);
        var noCost = await SeedProductAsync(db, price: 1235m, costPrice: null);
        var fractionalCost = await SeedProductAsync(db, price: 1000m, costPrice: 1235m);
        var service = CreateService(db, tenantContext);

        var result = await service.ChangeAsync(new CurrencyChangeRequest("IRR", "IRT", "AutoFixedRatio"));

        // Price and cost move together: 1234.50 × 0.1 = 123.45 → 123 on the 1-unit grid.
        Assert.Equal(0.1m, result.EffectiveExchangeRate);
        Assert.Equal(123m, (await LoadStoredAsync(db, paidCost)).Price);
        Assert.Equal(123m, (await LoadStoredAsync(db, paidCost)).CostPrice);

        // 1235 × 0.1 = 123.5 → 124 (away from zero), and a null cost is not a zero.
        Assert.Equal(124m, (await LoadStoredAsync(db, noCost)).Price);
        Assert.Null((await LoadStoredAsync(db, noCost)).CostPrice);

        // 1235 → 124 for the cost only: the cost uses the same rounding as the price did.
        Assert.Equal(100m, (await LoadStoredAsync(db, fractionalCost)).Price);
        Assert.Equal(124m, (await LoadStoredAsync(db, fractionalCost)).CostPrice);
    }

    [Fact]
    public async Task Change_LeavesProductTotalsAndSamplesPriceOnly()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        await SeedProductAsync(db, price: 1234.50m, costPrice: 1234.50m);
        await SeedProductAsync(db, price: 1235m, costPrice: null);
        await SeedProductAsync(db, price: 1000m, costPrice: 1235m);
        var service = CreateService(db, tenantContext);

        var result = await service.ChangeAsync(new CurrencyChangeRequest("IRR", "IRT", "AutoFixedRatio"));

        // Price-only totals: 1234.50 + 1235 + 1000 before, 123 + 124 + 100 after. A cost price would
        // double-count the same product if it entered the sum.
        Assert.Equal(3, result.ProductTotals.ItemCount);
        Assert.Equal(3469.50m, result.ProductTotals.BeforeTotal);
        Assert.Equal(347m, result.ProductTotals.AfterTotal);

        // Rounded items are still counted on Price alone (1234.50 and 1235 round; 1000 does not).
        Assert.Equal(2, result.RoundedItems);
        Assert.Equal(2, result.Samples.Count);
        Assert.All(result.Samples, sample =>
        {
            Assert.Equal("Product", sample.ItemType);
            Assert.Equal("Price", sample.AmountKind);
        });
    }

    [Fact]
    public async Task Preview_ReportsTheSamePriceOnlyTotals()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        await SeedProductAsync(db, price: 1234.50m, costPrice: 1234.50m);
        await SeedProductAsync(db, price: 1235m, costPrice: 1235m);
        var service = CreateService(db, tenantContext);

        var preview = await service.PreviewAsync(new CurrencyChangePreviewRequest("IRT", "AutoFixedRatio"));

        Assert.Equal(2469.50m, preview.ProductTotals.BeforeTotal);
        Assert.Equal(247m, preview.ProductTotals.AfterTotal);
        Assert.Equal(2, preview.RoundedItems);
        Assert.Equal(2, preview.Samples.Count);
    }

    [Fact]
    public async Task Change_KeepRawNumbers_LeavesTheCostPriceUntouched()
    {
        var (db, tenantContext) = CreateContext(currency: "USD");
        await using var _ = db;
        var product = await SeedProductAsync(db, price: 5000m, costPrice: 4123.456m);
        var service = CreateService(db, tenantContext);

        var result = await service.ChangeAsync(new CurrencyChangeRequest(
            "USD",
            "EUR",
            "KeepRawNumbers",
            AcknowledgeNoConversion: true));

        Assert.Equal("EUR", result.TargetCurrency);
        Assert.Equal(5000m, (await LoadStoredAsync(db, product)).Price);
        Assert.Equal(4123.456m, (await LoadStoredAsync(db, product)).CostPrice);
        Assert.Equal(5000m, result.ProductTotals.BeforeTotal);
        Assert.Equal(5000m, result.ProductTotals.AfterTotal);
        Assert.Empty(result.Samples);
    }

    private static Product NewProduct(decimal price, decimal? costPrice) => new()
    {
        TenantId = _tenantId,
        GlobalCategoryId = Guid.Parse("8c1f68e1-fd54-5dcc-aaf8-285e0a953af8"),
        Name = $"Product {price}",
        Price = price,
        CostPrice = costPrice,
        Stock = 1,
        CreatedAt = DateTimeOffset.UtcNow,
        UpdatedAt = DateTimeOffset.UtcNow,
    };

    private static async Task<Guid> SeedProductAsync(CrmDbContext db, decimal price, decimal? costPrice)
    {
        var product = NewProduct(price, costPrice);
        db.Products.Add(product);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        return product.Id;
    }

    private static async Task<Product> LoadStoredAsync(CrmDbContext db, Guid id)
    {
        db.ChangeTracker.Clear();
        return await db.Products.AsNoTracking().SingleAsync(p => p.Id == id);
    }

    private static (CrmDbContext Db, TenantContext TenantContext) CreateContext(string currency = "IRR")
    {
        var tenantContext = new TenantContext();
        tenantContext.SetTenant(_tenantId);

        var options = new DbContextOptionsBuilder<CrmDbContext>()
            .UseInMemoryDatabase($"v021-currency-{Guid.NewGuid()}")
            .AddInterceptors(new TenantGuardInterceptor(tenantContext))
            .Options;

        var db = new CrmDbContext(options, tenantContext);
        db.Tenants.Add(new Tenant
        {
            Id = _tenantId,
            Slug = "noor",
            Name = "Noor",
            Currency = currency,
            CreatedAt = DateTimeOffset.UtcNow,
            UpdatedAt = DateTimeOffset.UtcNow,
        });
        db.SaveChanges();
        db.ChangeTracker.Clear();

        return (db, tenantContext);
    }

    private static CurrencyChangeService CreateService(CrmDbContext db, TenantContext tenantContext) =>
        new(db, tenantContext, new SystemClock(), new FakeCurrentUser(MemberRole.MerchantOwner));

    private sealed class FakeCurrentUser(MemberRole role) : ICurrentUser
    {
        public Guid? UserId { get; } = Guid.NewGuid();

        public long? TelegramUserId { get; } = 123456789;

        public string? Role { get; } = role.ToString();

        public bool IsAuthenticated => true;
    }
}
