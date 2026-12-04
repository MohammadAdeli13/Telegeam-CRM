using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.UnitTests.Merchant;

/// <summary>
/// W4-2 — <c>ShippingMethod.RequiresAddress</c> mapping in <see cref="ShippingMethodService"/>: a create
/// without the field keeps the physical default (<c>true</c>), an explicit <c>false</c> produces a digital
/// method, a patch that omits the field leaves the stored value untouched, and an explicit patch flips it.
/// Asserted on the returned DTO and on the persisted row, because the DTO alone would hide a mapping that
/// writes the wrong column.
/// </summary>
public sealed class ShippingMethodServiceTests
{
    private static readonly Guid _tenantId = Guid.Parse("33333333-3333-3333-3333-333333333333");

    [Fact]
    public async Task Create_WithoutTheField_DefaultsToPhysical()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = new ShippingMethodService(db, tenantContext, new SystemClock());

        var created = await service.CreateAsync(
            new CreateShippingMethodRequest("پست پیشتاز", null, 50000m, null, null, null, null, null, null));

        Assert.True(created.RequiresAddress);
        Assert.True((await LoadStoredAsync(db, created.Id)).RequiresAddress);
    }

    [Fact]
    public async Task Create_WithTheFieldOff_ProducesADigitalMethod()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = new ShippingMethodService(db, tenantContext, new SystemClock());

        var created = await service.CreateAsync(
            new CreateShippingMethodRequest("تحویل فوری", null, 0m, null, null, false, null, null, null));

        Assert.False(created.RequiresAddress);
        Assert.False((await LoadStoredAsync(db, created.Id)).RequiresAddress);
    }

    [Fact]
    public async Task Update_PatchWithoutTheField_LeavesTheStoredValueUntouched()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = new ShippingMethodService(db, tenantContext, new SystemClock());

        var created = await service.CreateAsync(
            new CreateShippingMethodRequest("تحویل فوری", null, 0m, null, null, false, null, null, null));

        var patched = await service.UpdateAsync(created.Id, new UpdateShippingMethodRequest(Price: 15000m));

        Assert.False(patched.RequiresAddress);
        Assert.Equal(15000m, patched.Price);
        Assert.False((await LoadStoredAsync(db, created.Id)).RequiresAddress);
    }

    [Fact]
    public async Task Update_FlipsTheFieldBothWays()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = new ShippingMethodService(db, tenantContext, new SystemClock());

        var created = await service.CreateAsync(
            new CreateShippingMethodRequest("تحویل فوری", null, 0m, null, null, false, null, null, null));

        var backToPhysical = await service.UpdateAsync(
            created.Id,
            new UpdateShippingMethodRequest(RequiresAddress: true));

        Assert.True(backToPhysical.RequiresAddress);
        Assert.True((await LoadStoredAsync(db, created.Id)).RequiresAddress);

        var backToDigital = await service.UpdateAsync(
            created.Id,
            new UpdateShippingMethodRequest(RequiresAddress: false));

        Assert.False(backToDigital.RequiresAddress);
        Assert.False((await LoadStoredAsync(db, created.Id)).RequiresAddress);
    }

    private static (CrmDbContext Db, TenantContext TenantContext) CreateContext()
    {
        var tenantContext = new TenantContext();
        tenantContext.SetTenant(_tenantId);

        var options = new DbContextOptionsBuilder<CrmDbContext>()
            .UseInMemoryDatabase($"shipping-methods-{Guid.NewGuid()}")
            .AddInterceptors(new TenantGuardInterceptor(tenantContext))
            .Options;

        return (new CrmDbContext(options, tenantContext), tenantContext);
    }

    private static async Task<ShippingMethod> LoadStoredAsync(CrmDbContext db, Guid id)
    {
        db.ChangeTracker.Clear();
        return await db.ShippingMethods.SingleAsync(m => m.Id == id);
    }
}
