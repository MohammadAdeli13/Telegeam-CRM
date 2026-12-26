using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.UnitTests.Tenancy;

/// <summary>
/// Contract v1.2 §6.9 — the mandatory "tenant A cannot read/write tenant B" suite.
/// Exercises the global query filter and the SaveChanges tenant guard directly against
/// the real <see cref="CrmDbContext"/> mapping.
/// </summary>
public sealed class TenantIsolationTests
{
    private static readonly Guid _tenantA = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly Guid _tenantB = Guid.Parse("22222222-2222-2222-2222-222222222222");

    [Fact]
    public async Task QueryFilter_HidesTenantBRowsFromTenantA()
    {
        var database = Guid.NewGuid().ToString();
        var context = new MutableTenantContext();

        await using (var seed = CreateContext(database, context))
        {
            context.SetTenant(_tenantA);
            seed.Products.Add(NewProduct(_tenantA, "a-widget"));
            await seed.SaveChangesAsync();

            context.SetTenant(_tenantB);
            seed.Products.Add(NewProduct(_tenantB, "b-widget"));
            await seed.SaveChangesAsync();
        }

        await using var read = CreateContext(database, context);

        context.SetTenant(_tenantA);
        var visibleToA = await read.Products.ToListAsync();

        Assert.Single(visibleToA);
        Assert.All(visibleToA, p => Assert.Equal(_tenantA, p.TenantId));
        Assert.DoesNotContain(visibleToA, p => p.Name == "b-widget");

        context.SetTenant(_tenantB);
        var visibleToB = await read.Products.ToListAsync();

        Assert.Single(visibleToB);
        Assert.All(visibleToB, p => Assert.Equal(_tenantB, p.TenantId));
    }

    [Fact]
    public async Task QueryFilter_WithNoResolvedTenant_ReturnsNothing()
    {
        var database = Guid.NewGuid().ToString();
        var context = new MutableTenantContext();

        await using (var seed = CreateContext(database, context))
        {
            context.SetTenant(_tenantA);
            seed.Products.Add(NewProduct(_tenantA));
            await seed.SaveChangesAsync();
        }

        await using var read = CreateContext(database, context);
        context.SetTenant(null);

        Assert.Empty(await read.Products.ToListAsync());
    }

    [Fact]
    public async Task SaveChanges_RejectsAnInsertWithoutAResolvedTenant()
    {
        var context = new MutableTenantContext();
        await using var db = CreateContext(Guid.NewGuid().ToString(), context);

        context.SetTenant(null);
        db.Products.Add(NewProduct(_tenantA, "orphan"));

        await Assert.ThrowsAsync<TenantIsolationException>(() => db.SaveChangesAsync());
    }

    [Fact]
    public async Task SaveChanges_RejectsAnInsertForAnotherTenant()
    {
        var context = new MutableTenantContext();
        await using var db = CreateContext(Guid.NewGuid().ToString(), context);

        context.SetTenant(_tenantA);
        db.Products.Add(NewProduct(_tenantB, "smuggled"));

        await Assert.ThrowsAsync<TenantIsolationException>(() => db.SaveChangesAsync());
    }

    [Fact]
    public async Task SaveChanges_StampsTheResolvedTenantOnInsert()
    {
        var context = new MutableTenantContext();
        await using var db = CreateContext(Guid.NewGuid().ToString(), context);

        context.SetTenant(_tenantA);
        var product = NewProduct(Guid.Empty, "stamped");
        db.Products.Add(product);

        await db.SaveChangesAsync();

        Assert.Equal(_tenantA, product.TenantId);
    }

    [Fact]
    public async Task SaveChanges_RejectsChangingTenantIdOnUpdate()
    {
        var database = Guid.NewGuid().ToString();
        var context = new MutableTenantContext();
        Guid productId;

        await using (var seed = CreateContext(database, context))
        {
            context.SetTenant(_tenantA);
            var product = NewProduct(_tenantA, "movable");
            seed.Products.Add(product);
            await seed.SaveChangesAsync();
            productId = product.Id;
        }

        await using var db = CreateContext(database, context);
        context.SetTenant(_tenantA);

        var loaded = await db.Products.SingleAsync(p => p.Id == productId);
        loaded.TenantId = _tenantB;

        await Assert.ThrowsAsync<TenantIsolationException>(() => db.SaveChangesAsync());
    }

    [Fact]
    public async Task CrossTenantLookup_ReturnsNull_NotAnotherTenantsRow()
    {
        var database = Guid.NewGuid().ToString();
        var context = new MutableTenantContext();
        Guid tenantBProductId;

        await using (var seed = CreateContext(database, context))
        {
            context.SetTenant(_tenantB);
            var product = NewProduct(_tenantB);
            seed.Products.Add(product);
            await seed.SaveChangesAsync();
            tenantBProductId = product.Id;
        }

        await using var read = CreateContext(database, context);
        context.SetTenant(_tenantA);

        // The contract requires 404 (not 403) for cross-tenant access: the row is invisible.
        var found = await read.Products.FirstOrDefaultAsync(p => p.Id == tenantBProductId);

        Assert.Null(found);
    }

    private static CrmDbContext CreateContext(string databaseName, ITenantContext tenantContext)
    {
        var options = new DbContextOptionsBuilder<CrmDbContext>()
            .UseInMemoryDatabase(databaseName)
            .AddInterceptors(new TenantGuardInterceptor(tenantContext))
            .Options;

        return new CrmDbContext(options, tenantContext);
    }

    private static Product NewProduct(Guid tenantId, string name = "Widget") => new()
    {
        TenantId = tenantId,
        GlobalCategoryId = Guid.Parse("8c1f68e1-fd54-5dcc-aaf8-285e0a953af8"),
        Name = name,
        Price = 10.00m,
        Stock = 5,
        CreatedAt = DateTimeOffset.UtcNow,
        UpdatedAt = DateTimeOffset.UtcNow,
    };

    private sealed class MutableTenantContext : ITenantContext
    {
        public Guid? TenantId { get; private set; }

        public bool IsResolved => TenantId.HasValue;

        public void SetTenant(Guid? tenantId) => TenantId = tenantId;
    }
}
