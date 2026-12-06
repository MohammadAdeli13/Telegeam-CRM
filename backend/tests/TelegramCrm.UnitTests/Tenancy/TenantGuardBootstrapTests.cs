using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.UnitTests.Tenancy;

/// <summary>
/// Onboarding bootstrap of <see cref="TenantGuardInterceptor"/>: a membership row is legitimate when
/// its tenant was inserted in the same unit of work — both for a first shop (no active tenant in the
/// token) and for a second shop (the token still carries the caller's first shop).
/// Foreign and absent tenants must keep throwing.
/// </summary>
public sealed class TenantGuardBootstrapTests
{
    private static readonly Guid _tenantA = Guid.Parse("11111111-1111-1111-1111-111111111111");
    private static readonly Guid _tenantB = Guid.Parse("22222222-2222-2222-2222-222222222222");

    private static readonly Guid _userId = Guid.Parse("33333333-3333-3333-3333-333333333333");

    [Fact]
    public async Task SaveChanges_AllowsOnboardingMembership_WhenCallerHasActiveTenant()
    {
        // The production bug: a one-shop user's token carries tenant A, and the shop they create now
        // belongs to a brand-new tenant — the guard used to reject that membership as foreign (403).
        var context = new MutableTenantContext();
        await using var db = CreateContext(Guid.NewGuid().ToString(), context);

        context.SetTenant(_tenantA);

        var newTenant = NewTenant("second-shop");
        db.Tenants.Add(newTenant);
        db.TenantMembers.Add(NewMembership(newTenant.Id, MemberRole.MerchantOwner));

        await db.SaveChangesAsync();

        var membership = await db.TenantMembers
            .IgnoreQueryFilters()
            .SingleAsync(m => m.UserId == _userId);

        Assert.Equal(newTenant.Id, membership.TenantId);
        Assert.Equal(MemberRole.MerchantOwner, membership.Role);
        Assert.Equal("second-shop", newTenant.Slug);
    }

    [Fact]
    public async Task SaveChanges_AllowsOnboardingMembership_WhenCallerHasNoActiveTenant()
    {
        // First shop: no tenant in the token. Must keep working (regression guard for the restructure).
        var context = new MutableTenantContext();
        await using var db = CreateContext(Guid.NewGuid().ToString(), context);

        context.SetTenant(null);

        var newTenant = NewTenant("first-shop");
        db.Tenants.Add(newTenant);
        db.TenantMembers.Add(NewMembership(newTenant.Id, MemberRole.MerchantOwner));

        await db.SaveChangesAsync();

        Assert.Equal(1, await db.TenantMembers.IgnoreQueryFilters().CountAsync());
    }

    [Fact]
    public async Task SaveChanges_RejectsMembershipForAForeignTenant_WhenCallerHasActiveTenant()
    {
        var context = new MutableTenantContext();
        await using var db = CreateContext(Guid.NewGuid().ToString(), context);

        context.SetTenant(_tenantA);
        db.TenantMembers.Add(NewMembership(_tenantB, MemberRole.MerchantOwner));

        await Assert.ThrowsAsync<TenantIsolationException>(() => db.SaveChangesAsync());
    }

    [Fact]
    public async Task SaveChanges_RejectsMembershipForAForeignTenant_WhenCallerHasNoActiveTenant()
    {
        var context = new MutableTenantContext();
        await using var db = CreateContext(Guid.NewGuid().ToString(), context);

        context.SetTenant(null);

        // The tenant exists in the database but was NOT created in this unit of work: the bootstrap
        // arm must not accept it.
        db.Tenants.Add(NewTenant("seeded-elsewhere"));
        db.TenantMembers.Add(NewMembership(_tenantB, MemberRole.MerchantOwner));

        await Assert.ThrowsAsync<TenantIsolationException>(() => db.SaveChangesAsync());
    }

    [Fact]
    public async Task SaveChanges_RejectsForeignRow_WhenAnotherTenantIsBootstrappedInTheSameUnitOfWork()
    {
        // The second-shop escape hatch is per row: the membership for the tenant created here is
        // legitimate, but the foreign membership added in the same SaveChanges must still throw.
        // Without this case the guard could regress into "any Added tenant in the tracker disables
        // tenant isolation for the whole unit of work".
        var context = new MutableTenantContext();
        await using var db = CreateContext(Guid.NewGuid().ToString(), context);

        context.SetTenant(_tenantA);

        var newTenant = NewTenant("legitimate-second-shop");
        db.Tenants.Add(newTenant);
        db.TenantMembers.Add(NewMembership(newTenant.Id, MemberRole.MerchantOwner));
        db.TenantMembers.Add(NewMembership(_tenantB, MemberRole.MerchantOwner));

        await Assert.ThrowsAsync<TenantIsolationException>(() => db.SaveChangesAsync());

        // Nothing was committed by the rejected unit of work.
        Assert.Equal(0, await db.TenantMembers.IgnoreQueryFilters().CountAsync());
    }

    [Fact]
    public async Task SaveChanges_RejectsMembershipForATenantCreatedInAnotherUnitOfWork_WhenCallerHasNoActiveTenant()
    {
        var database = Guid.NewGuid().ToString();
        var context = new MutableTenantContext();
        Guid foreignTenantId;

        await using (var seed = CreateContext(database, context))
        {
            context.SetTenant(null);
            var foreign = NewTenant("already-there");
            seed.Tenants.Add(foreign);
            seed.TenantMembers.Add(NewMembership(foreign.Id, MemberRole.MerchantOwner));
            await seed.SaveChangesAsync();
            foreignTenantId = foreign.Id;
        }

        await using var db = CreateContext(database, context);
        context.SetTenant(null);
        db.TenantMembers.Add(NewMembership(foreignTenantId, MemberRole.MerchantOwner));

        await Assert.ThrowsAsync<TenantIsolationException>(() => db.SaveChangesAsync());
    }

    private static CrmDbContext CreateContext(string databaseName, ITenantContext tenantContext)
    {
        var options = new DbContextOptionsBuilder<CrmDbContext>()
            .UseInMemoryDatabase(databaseName)
            .AddInterceptors(new TenantGuardInterceptor(tenantContext))
            .Options;

        return new CrmDbContext(options, tenantContext);
    }

    private static Tenant NewTenant(string slug)
    {
        var now = DateTimeOffset.UtcNow;
        return new Tenant
        {
            Slug = slug,
            Name = slug,
            DefaultLanguage = "fa",
            Currency = "IRR",
            IsActive = true,
            CreatedAt = now,
            UpdatedAt = now,
        };
    }

    private static TenantMember NewMembership(Guid tenantId, MemberRole role)
    {
        var now = DateTimeOffset.UtcNow;
        return new TenantMember
        {
            TenantId = tenantId,
            UserId = _userId,
            Role = role,
            CreatedAt = now,
            UpdatedAt = now,
        };
    }

    private sealed class MutableTenantContext : ITenantContext
    {
        public Guid? TenantId { get; private set; }

        public bool IsResolved => TenantId.HasValue;

        public void SetTenant(Guid? tenantId) => TenantId = tenantId;
    }
}
