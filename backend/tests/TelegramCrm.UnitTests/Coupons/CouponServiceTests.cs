using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Coupons;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.UnitTests.Coupons;

public sealed class CouponServiceTests
{
    [Fact]
    public async Task CreateAndPatch_MapNormalizedFieldsAndKeepNullPatchFieldsUnchanged()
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

        var created = await service.CreateAsync(new CreateCouponRequest(
            " spring25 ", "fixed", 25m, MinOrderAmount: 50m, UsageLimit: 5));
        Assert.Equal("SPRING25", created.Code);
        Assert.Equal("fixed", created.Type);
        Assert.Equal(25m, created.Value);
        Assert.Equal(50m, created.MinOrderAmount);
        Assert.Null(created.MaxDiscountAmount);
        Assert.Equal(5, created.UsageLimit);
        Assert.Equal(0, created.UsedCount);
        Assert.True(created.IsActive);

        var patched = await service.UpdateAsync(created.Id, new UpdateCouponRequest(Code: " winter ", Type: "percent", Value: 10m, MaxDiscountAmount: 100m));
        Assert.Equal("WINTER", patched.Code);
        Assert.Equal("percent", patched.Type);
        Assert.Equal(10m, patched.Value);
        Assert.Equal(50m, patched.MinOrderAmount);
        Assert.Equal(100m, patched.MaxDiscountAmount);
        Assert.Equal(5, patched.UsageLimit);
        var unchanged = await service.UpdateAsync(created.Id, new UpdateCouponRequest());
        Assert.Equal(patched, unchanged with { UpdatedAt = patched.UpdatedAt });
        Assert.Equal(unchanged, await service.GetAsync(created.Id));
        Assert.Equal(unchanged, Assert.Single((await service.ListAsync(1, 10, true, "winter")).Items));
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
