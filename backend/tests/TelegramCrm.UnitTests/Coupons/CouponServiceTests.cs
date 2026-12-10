using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Coupons;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.UnitTests.Coupons;

public sealed class CouponServiceTests
{
    [Fact]
    public async Task CreateAndPatch_PreserveExactCodeCaseAndSearchIsOrdinal()
    {
        var tenantId = Guid.NewGuid();
        var tenantContext = new TenantContext();
        tenantContext.SetTenant(tenantId);
        var options = new DbContextOptionsBuilder<CrmDbContext>()
            .UseInMemoryDatabase($"coupon-service-{Guid.NewGuid():N}")
            .AddInterceptors(new TenantGuardInterceptor(tenantContext))
            .Options;
        await using var db = new CrmDbContext(options, tenantContext);
        var service = new CouponService(db, tenantContext, new SystemClock());

        // Codes are stored exactly as submitted: no trim, no case folding.
        var created = await service.CreateAsync(new CreateCouponRequest(
            "Spring25", "fixed", 25m, MinOrderAmount: 50m, UsageLimit: 5));
        Assert.Equal("Spring25", created.Code);
        Assert.Equal("fixed", created.Type);
        Assert.Equal(25m, created.Value);
        Assert.Equal(50m, created.MinOrderAmount);
        Assert.Null(created.MaxDiscountAmount);
        Assert.Equal(5, created.UsageLimit);
        Assert.Equal(0, created.UsedCount);
        Assert.True(created.IsActive);

        // Any whitespace in the code is rejected with the structured 422 code.
        Assert.Equal("coupon_code_whitespace", (await Assert.ThrowsAsync<DomainException>(
            () => service.CreateAsync(new CreateCouponRequest(" Spring25 ", "fixed", 1m)))).Code);
        Assert.Equal("coupon_code_whitespace", (await Assert.ThrowsAsync<DomainException>(
            () => service.CreateAsync(new CreateCouponRequest("Sp ring25", "fixed", 1m)))).Code);

        var patched = await service.UpdateAsync(created.Id, new UpdateCouponRequest(Code: "Winter25", Type: "percent", Value: 10m, MaxDiscountAmount: 100m));
        Assert.Equal("Winter25", patched.Code);
        Assert.Equal("percent", patched.Type);
        Assert.Equal(10m, patched.Value);
        Assert.Equal(50m, patched.MinOrderAmount);
        Assert.Equal(100m, patched.MaxDiscountAmount);
        Assert.Equal(5, patched.UsageLimit);
        Assert.Equal("coupon_code_whitespace", (await Assert.ThrowsAsync<DomainException>(
            () => service.UpdateAsync(created.Id, new UpdateCouponRequest(Code: "Winter25 ")))).Code);

        var unchanged = await service.UpdateAsync(created.Id, new UpdateCouponRequest());
        Assert.Equal(patched, unchanged with { UpdatedAt = patched.UpdatedAt });
        Assert.Equal(unchanged, await service.GetAsync(created.Id));

        // Search is ordinal and case-sensitive: only the exact case matches.
        Assert.Equal(unchanged, Assert.Single((await service.ListAsync(1, 10, true, "Winter")).Items));
        Assert.Empty((await service.ListAsync(1, 10, true, "winter")).Items);
    }

    [Fact]
    public async Task GetAndUpdate_AreScopedToCurrentTenant()
    {
        var tenantId = Guid.NewGuid();
        var tenantContext = new TenantContext();
        tenantContext.SetTenant(tenantId);
        var options = new DbContextOptionsBuilder<CrmDbContext>()
            .UseInMemoryDatabase($"coupon-tenant-{Guid.NewGuid():N}")
            .AddInterceptors(new TenantGuardInterceptor(tenantContext))
            .Options;
        await using var db = new CrmDbContext(options, tenantContext);
        var service = new CouponService(db, tenantContext, new SystemClock());
        var created = await service.CreateAsync(new CreateCouponRequest("TENANT", "fixed", 1m));

        tenantContext.SetTenant(Guid.NewGuid());
        Assert.Equal("coupon_not_found", (await Assert.ThrowsAsync<NotFoundException>(() => service.GetAsync(created.Id))).Code);
        Assert.Equal("coupon_not_found", (await Assert.ThrowsAsync<NotFoundException>(() => service.UpdateAsync(created.Id, new UpdateCouponRequest(IsActive: false)))).Code);
    }
}
