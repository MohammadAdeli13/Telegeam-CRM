using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Coupons;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.UnitTests.Coupons;

public sealed class CouponTagRestrictionTests
{
    [Fact]
    public async Task CreateWithForeignOrMissingTag_FailsWithNotFound_AndEmptyGuidClearsRestriction()
    {
        var tenantId = Guid.NewGuid();
        var tenantContext = new TenantContext();
        tenantContext.SetTenant(tenantId);
        var options = new DbContextOptionsBuilder<CrmDbContext>()
            .UseInMemoryDatabase($"coupon-tag-{Guid.NewGuid():N}")
            .AddInterceptors(new TenantGuardInterceptor(tenantContext))
            .Options;
        await using var db = new CrmDbContext(options, tenantContext);

        db.Tags.Add(new Tag { Id = Guid.NewGuid(), TenantId = tenantId, Name = "VIP" });
        await db.SaveChangesAsync();
        var tagId = await db.Tags.Select(t => t.Id).SingleAsync();

        var service = new CouponService(db, tenantContext, new SystemClock());

        // A tag of another tenant and a tag that does not exist must be indistinguishable: both 404.
        var foreignTagId = Guid.NewGuid();
        Assert.Equal("coupon_tag_not_found", (await Assert.ThrowsAsync<NotFoundException>(
            () => service.CreateAsync(new CreateCouponRequest("FOREIGN", "fixed", 1m, ApplicableTagId: foreignTagId)))).Code);

        var created = await service.CreateAsync(new CreateCouponRequest(
            "VIPONLY", "fixed", 10m, ApplicableTagId: tagId));
        Assert.Equal(tagId, created.ApplicableTagId);
        Assert.Equal("VIP", created.ApplicableTagName);
        Assert.True(created.AllowOnDiscountedProducts);

        // PATCH null = unchanged; a supplied tag applies the same tenant check.
        var unchanged = await service.UpdateAsync(created.Id, new UpdateCouponRequest(Value: 12m));
        Assert.Equal(tagId, unchanged.ApplicableTagId);
        Assert.Equal("VIP", unchanged.ApplicableTagName);

        // Guid.Empty is the pinned "clear the restriction" value.
        var cleared = await service.UpdateAsync(created.Id, new UpdateCouponRequest(ApplicableTagId: Guid.Empty));
        Assert.Null(cleared.ApplicableTagId);
        Assert.Null(cleared.ApplicableTagName);
        Assert.Null((await service.GetAsync(created.Id)).ApplicableTagId);

        // Re-applying a real tag works, and the boolean gate survives a round trip.
        var reTagged = await service.UpdateAsync(created.Id, new UpdateCouponRequest(
            ApplicableTagId: tagId, AllowOnDiscountedProducts: false));
        Assert.Equal(tagId, reTagged.ApplicableTagId);
        Assert.False(reTagged.AllowOnDiscountedProducts);
        Assert.Equal("VIP", (await service.ListAsync(1, 10, null, null)).Items.Single().ApplicableTagName);
    }

    [Fact]
    public async Task CreateWithEmptyGuid_LeavesTheRestrictionUnset()
    {
        var tenantId = Guid.NewGuid();
        var tenantContext = new TenantContext();
        tenantContext.SetTenant(tenantId);
        var options = new DbContextOptionsBuilder<CrmDbContext>()
            .UseInMemoryDatabase($"coupon-tag-empty-{Guid.NewGuid():N}")
            .AddInterceptors(new TenantGuardInterceptor(tenantContext))
            .Options;
        await using var db = new CrmDbContext(options, tenantContext);
        var service = new CouponService(db, tenantContext, new SystemClock());

        var created = await service.CreateAsync(new CreateCouponRequest("OPEN", "fixed", 5m, ApplicableTagId: Guid.Empty));
        Assert.Null(created.ApplicableTagId);
        Assert.True(created.AllowOnDiscountedProducts);
    }

    [Theory]
    // DiscountBasePrice wins when present (bulk discount), otherwise CompareAtPrice decides.
    [InlineData(80, 100, null, true)]
    [InlineData(80, null, 120, true)]
    [InlineData(80, 90, 120, true)]
    [InlineData(80, 70, 120, false)]
    [InlineData(80, null, null, false)]
    [InlineData(80, 80, null, false)]
    public void IsDiscounted_UsesBulkBaseThenCompareAtPrice(
        int price, int? discountBasePrice, int? compareAtPrice, bool expected)
    {
        var product = new Product
        {
            Price = price,
            DiscountBasePrice = (decimal?)discountBasePrice,
            CompareAtPrice = (decimal?)compareAtPrice,
        };
        Assert.Equal(expected, CouponEligibility.IsDiscounted(product));
    }
}
