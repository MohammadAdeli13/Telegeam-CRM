using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Inventory;
using TelegramCrm.Application.Orders;
using TelegramCrm.Application.Storefront;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.UnitTests.Coupons;

public sealed class CouponClaimTests
{
    [Fact]
    public async Task InMemoryPlacement_ClaimsOnlyCurrentTenantAndRejectsExhaustedOrInactiveBeforeStock()
    {
        var tenantContext = new TenantContext();
        var tenantId = Guid.NewGuid();
        var otherTenantId = Guid.NewGuid();
        var options = new DbContextOptionsBuilder<CrmDbContext>()
            .UseInMemoryDatabase($"coupon-claims-{Guid.NewGuid():N}").Options;
        await using var db = new CrmDbContext(options, tenantContext);
        db.Tenants.Add(new Tenant { Id = tenantId, Slug = "claim-shop", Name = "Claim shop" });
        tenantContext.SetTenant(tenantId);
        var category = new Category { TenantId = tenantId, Name = "Category", Slug = "category", IsActive = true };
        var product = new Product { TenantId = tenantId, CategoryId = category.Id, Name = "Item", Price = 100m, Stock = 10, IsActive = true };
        var customer = new Customer { TenantId = tenantId, TelegramUserId = 123456 };
        var address = new CustomerAddress { TenantId = tenantId, CustomerId = customer.Id };
        var coupon = new Coupon { TenantId = tenantId, Code = "ONCE", Type = CouponType.Fixed, Value = 10m, UsageLimit = 1, IsActive = true };
        var otherCoupon = new Coupon { TenantId = otherTenantId, Code = "ONCE", Type = CouponType.Fixed, Value = 50m, UsageLimit = 1, IsActive = true };
        db.Categories.Add(category);
        db.Products.Add(product);
        db.Customers.Add(customer);
        db.CustomerAddresses.Add(address);
        db.Coupons.AddRange(coupon, otherCoupon);
        await db.SaveChangesAsync();

        var user = new TestUser();
        var clock = new SystemClock();
        var orders = new OrderService(
            db, tenantContext, user, clock, null!,
            new StockLifecycleService(db, clock, NullLogger<StockLifecycleService>.Instance));
        var service = new StorefrontService(db, tenantContext, user, clock, null!, orders,
            new MiniAppLinkBuilder("test_bot", "SHOP", NullLogger<MiniAppLinkBuilder>.Instance),
            new StockLifecycleService(db, clock, NullLogger<StockLifecycleService>.Instance));
        // v0.5.0: a buyer phone is mandatory on every checkout path, so the fixture carries one.
        var request = new PlaceOrderRequest([new CartLineRequest(product.Id, 1)], AddressId: address.Id, Phone: "09121234567", PaymentMethod: "payOnDelivery", CouponCode: "ONCE");

        var placed = await service.PlaceOrderAsync(request, "first");
        Assert.True(placed.Created);
        Assert.Equal(1, coupon.UsedCount);
        Assert.Equal(0, otherCoupon.UsedCount);
        Assert.Equal(9, product.Stock);

        // Codes are case-sensitive and whitespace-free: " once " is a 422 input failure,
        // "once" (wrong case) simply does not match the stored "ONCE".
        var whitespace = await Assert.ThrowsAsync<DomainException>(
            () => service.PlaceOrderAsync(request with { CouponCode = " ONCE " }, "whitespace"));
        Assert.Equal("coupon_code_whitespace", whitespace.Code);
        var wrongCase = await Assert.ThrowsAsync<DomainException>(
            () => service.PlaceOrderAsync(request with { CouponCode = "once" }, "wrong-case"));
        Assert.Equal("coupon_not_found", wrongCase.Code);
        Assert.Equal(1, coupon.UsedCount);
        Assert.Equal(9, product.Stock);

        var rejected = await Assert.ThrowsAsync<DomainException>(() => service.PlaceOrderAsync(request, "exhausted"));
        Assert.Equal("coupon_usage_limit_reached", rejected.Code);
        Assert.Equal(9, product.Stock);
        Assert.Equal(1, coupon.UsedCount);
        Assert.Single(await db.Orders.ToListAsync());

        coupon.UsedCount = 0;
        coupon.IsActive = false;
        await db.SaveChangesAsync();
        rejected = await Assert.ThrowsAsync<DomainException>(() => service.PlaceOrderAsync(request, "inactive"));
        Assert.Equal("coupon_inactive", rejected.Code);
        Assert.Equal(0, coupon.UsedCount);
        Assert.Equal(0, otherCoupon.UsedCount);
        Assert.Equal(9, product.Stock);
        Assert.Single(await db.Orders.ToListAsync());
    }

    private sealed class TestUser : ICurrentUser
    {
        public Guid? UserId => null;
        public long? TelegramUserId => 123456;
        public string? Role => null;
        public bool IsAuthenticated => true;
    }
}
