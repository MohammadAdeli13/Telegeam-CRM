using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Features;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.UnitTests.Features;

/// <summary>
/// v0.4.0-contract §2.1 — tenant feature flags: the tolerant stored-JSON contract (a malformed or unknown-keyed
/// row must never throw and must read as «all off»), the dependency matrix, the deployment kill switch and the
/// owner-only, tenant-scoped write path.
/// </summary>
public sealed class V040FeatureFlagsTests
{
    private static readonly Guid _tenantId = Guid.Parse("aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa");
    private static readonly Guid _otherTenantId = Guid.Parse("bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb");

    [Fact]
    public void Default_IsAllOn_AndDefaultJsonIsItsSerialisation()
    {
        // v0.5.0: the seed for every shop is all-on — but only as a *seed*; see the degrade-to-off test below.
        Assert.All(FeatureFlagKeys.All, key => Assert.True(TenantFeatureFlags.Default.IsEnabled(key)));

        var parsed = TenantFeatureFlags.FromJson(TenantFeatureFlags.DefaultJson);
        Assert.Equal(TenantFeatureFlags.Default.ToDictionary(), parsed.ToDictionary());
        Assert.All(FeatureFlagKeys.All, key => Assert.Contains(key, TenantFeatureFlags.DefaultJson, StringComparison.Ordinal));
    }

    [Fact]
    public void StoredEmptyObject_ReadsAsEveryKnownKeyOff()
    {
        // A stored "{}" (a row written before the flag existed, or by an older build) is «all off»: the
        // degrade-to-off rule for stored content is independent of the all-on seed.
        var flags = TenantFeatureFlags.FromJson("{}");

        Assert.Equal(6, FeatureFlagKeys.All.Count);
        Assert.All(FeatureFlagKeys.All, key => Assert.False(flags.IsEnabled(key)));
        Assert.All(FeatureFlagKeys.All, key => Assert.True(flags.ToDictionary().ContainsKey(key)));
    }

    [Fact]
    public void FromJson_IsTolerantOfUnknownKeysNullsAndMalformedContent()
    {
        var unknown = TenantFeatureFlags.FromJson("""{"orders.bulkAtomic":true,"telepathy.enabled":true}""");
        Assert.True(unknown.IsEnabled(FeatureFlagKeys.OrdersBulkAtomic));
        Assert.DoesNotContain("telepathy.enabled", unknown.ToDictionary().Keys);

        // Non-boolean and null members are dropped instead of throwing: one bad write must not blind the shop.
        var sloppy = TenantFeatureFlags.FromJson("""{"orders.quickTable":"yes","orders.trackingImport":null}""");
        Assert.False(sloppy.IsEnabled(FeatureFlagKeys.OrdersQuickTable));
        Assert.False(sloppy.IsEnabled(FeatureFlagKeys.OrdersTrackingImport));

        var garbage = TenantFeatureFlags.FromJson("{not json");
        Assert.All(FeatureFlagKeys.All, key => Assert.False(garbage.IsEnabled(key)));

        // Null/blank (a tenant row written before the column existed) is the same as «all off».
        Assert.All(FeatureFlagKeys.All, key => Assert.False(TenantFeatureFlags.FromJson(null).IsEnabled(key)));
        Assert.All(FeatureFlagKeys.All, key => Assert.False(TenantFeatureFlags.FromJson("   ").IsEnabled(key)));

        // An array is not an object: the whole document is treated as unreadable rather than partially applied.
        Assert.All(
            FeatureFlagKeys.All,
            key => Assert.False(TenantFeatureFlags.FromJson("""["orders.bulkAtomic"]""").IsEnabled(key)));
    }

    [Fact]
    public void ToJson_RoundTripsOnlyKnownKeys_AndAlwaysMentionsEachOfThem()
    {
        var flags = TenantFeatureFlags.None
            .With(FeatureFlagKeys.ChannelIngestion, true)
            .With(FeatureFlagKeys.OrdersQuickTable, true);

        var round = TenantFeatureFlags.FromJson(flags.ToJson());

        Assert.True(round.IsEnabled(FeatureFlagKeys.ChannelIngestion));
        Assert.True(round.IsEnabled(FeatureFlagKeys.OrdersQuickTable));
        Assert.False(round.IsEnabled(FeatureFlagKeys.OrdersBulkAtomic));
        Assert.Equal(flags.ToDictionary(), round.ToDictionary());
    }

    [Fact]
    public void DependencyMatrix_IsExactlyTheDocumentedOne()
    {
        Assert.Equal(
            new[] { FeatureFlagKeys.ChannelIngestion },
            TenantFeatureFlags.Dependencies[FeatureFlagKeys.ChannelPublishing].Requires);
        Assert.Equal(
            new[] { FeatureFlagKeys.ChannelPublishing },
            TenantFeatureFlags.Dependencies[FeatureFlagKeys.ChannelCaptionSync].Requires);

        var ordersFlags = new[]
        {
            FeatureFlagKeys.OrdersQuickTable,
            FeatureFlagKeys.OrdersBulkAtomic,
            FeatureFlagKeys.OrdersTrackingImport,
            FeatureFlagKeys.ChannelIngestion,
        };

        // The orders flags depend on nothing, so a shop can buy them in any order.
        foreach (var key in ordersFlags)
        {
            Assert.True(
                !TenantFeatureFlags.Dependencies.TryGetValue(key, out var entry) || entry.Requires.Length == 0);
        }
    }

    [Fact]
    public async Task Get_ReturnsAllKnownKeysOff_WhenTheStoredRowIsAnEmptyObject()
    {
        await using var db = CreateDb();
        await SeedTenantAsync(db, _tenantId, "{}");

        var service = CreateService(db, _tenantId, MemberRole.MerchantOwner);

        var flags = await service.GetEffectiveAsync();

        Assert.All(FeatureFlagKeys.All, key => Assert.False(flags.IsEnabled(key)));
        Assert.False(await service.IsEnabledAsync(FeatureFlagKeys.OrdersBulkAtomic));
    }

    [Fact]
    public async Task KillSwitch_ForcesEveryFlagOff_WithoutTouchingTheStoredRow()
    {
        await using var db = CreateDb();
        await SeedTenantAsync(db, _tenantId, """{"orders.bulkAtomic":true}""");

        var disabled = CreateService(db, _tenantId, MemberRole.MerchantOwner, new FeaturesOptions { Enabled = false });

        Assert.False(disabled.MasterEnabled);
        Assert.False(await disabled.IsEnabledAsync(FeatureFlagKeys.OrdersBulkAtomic));

        var thrown = await Assert.ThrowsAsync<DomainException>(
            () => disabled.RequireEnabledAsync(FeatureFlagKeys.OrdersBulkAtomic));
        Assert.Equal("feature_disabled", thrown.Code);

        // The row is untouched: the switch is a read-time override, not a data migration.
        var stored = await db.Tenants.AsNoTracking().SingleAsync(t => t.Id == _tenantId);
        Assert.Contains("orders.bulkAtomic", stored.FeatureFlags, StringComparison.Ordinal);

        var enabled = CreateService(db, _tenantId, MemberRole.MerchantOwner);
        Assert.True(await enabled.IsEnabledAsync(FeatureFlagKeys.OrdersBulkAtomic));
    }

    [Fact]
    public async Task RequireEnabled_ThrowsFeatureDisabled_WithTheKeyInDetails()
    {
        await using var db = CreateDb();
        await SeedTenantAsync(db, _tenantId, "{}");
        var service = CreateService(db, _tenantId, MemberRole.MerchantOwner);

        var thrown = await Assert.ThrowsAsync<DomainException>(
            () => service.RequireEnabledAsync(FeatureFlagKeys.OrdersTrackingImport));

        Assert.Equal("feature_disabled", thrown.Code);
        Assert.Equal(FeatureFlagKeys.OrdersTrackingImport, thrown.Details["feature"]);
    }

    [Fact]
    public async Task RequireAnyEnabled_AcceptsEitherKey_AndRejectsWhenNeitherIsOn()
    {
        await using var db = CreateDb();
        await SeedTenantAsync(db, _tenantId, """{"orders.quickTable":true}""");
        var service = CreateService(db, _tenantId, MemberRole.MerchantOwner);

        var bothTrackingLanes = new[] { FeatureFlagKeys.OrdersTrackingImport, FeatureFlagKeys.OrdersQuickTable };
        await service.RequireAnyEnabledAsync(bothTrackingLanes);

        var neverBoth = new[] { FeatureFlagKeys.OrdersTrackingImport, FeatureFlagKeys.OrdersBulkAtomic };
        var thrown = await Assert.ThrowsAsync<DomainException>(() => service.RequireAnyEnabledAsync(neverBoth));
        Assert.Equal("feature_disabled", thrown.Code);
    }

    [Fact]
    public async Task Update_RejectsAnUnknownKey()
    {
        await using var db = CreateDb();
        await SeedTenantAsync(db, _tenantId, "{}");
        var service = CreateService(db, _tenantId, MemberRole.MerchantOwner);

        var thrown = await Assert.ThrowsAsync<DomainException>(
            () => service.UpdateAsync(new Dictionary<string, bool> { ["orders.teleport"] = true }));

        Assert.Equal("feature_unknown", thrown.Code);
        Assert.Equal("orders.teleport", thrown.Details["flag"]);
    }

    [Fact]
    public async Task Update_RejectsAnUnmetDependency_AndNamesTheMissingFlag()
    {
        await using var db = CreateDb();
        await SeedTenantAsync(db, _tenantId, "{}");
        var service = CreateService(db, _tenantId, MemberRole.MerchantOwner);

        var enabling = await Assert.ThrowsAsync<DomainException>(
            () => service.UpdateAsync(new Dictionary<string, bool> { [FeatureFlagKeys.ChannelCaptionSync] = true }));
        Assert.Equal("feature_dependency_unmet", enabling.Code);
        Assert.Equal(FeatureFlagKeys.ChannelPublishing, enabling.Details["requires"]);
        Assert.Contains(FeatureFlagKeys.ChannelPublishing, enabling.Message, StringComparison.Ordinal);

        // Turning on the whole chain in one call is fine.
        var updated = await service.UpdateAsync(new Dictionary<string, bool>
        {
            [FeatureFlagKeys.ChannelIngestion] = true,
            [FeatureFlagKeys.ChannelPublishing] = true,
            [FeatureFlagKeys.ChannelCaptionSync] = true,
        });
        Assert.True(updated.IsEnabled(FeatureFlagKeys.ChannelCaptionSync));

        // …and pulling a dependency back out is refused as well, because the *resulting* map is invalid.
        var disabling = await Assert.ThrowsAsync<DomainException>(
            () => service.UpdateAsync(new Dictionary<string, bool> { [FeatureFlagKeys.ChannelPublishing] = false }));
        Assert.Equal("feature_dependency_unmet", disabling.Code);
        Assert.Equal(FeatureFlagKeys.ChannelCaptionSync, disabling.Details["flag"]);
    }

    [Fact]
    public async Task Update_Persists_AndIsScopedToTheCallersOwnShop()
    {
        await using var db = CreateDb();
        await SeedTenantAsync(db, _tenantId, "{}");
        await SeedTenantAsync(db, _otherTenantId, "{}");

        var mine = CreateService(db, _tenantId, MemberRole.MerchantOwner);
        var updated = await mine.UpdateAsync(new Dictionary<string, bool> { [FeatureFlagKeys.OrdersBulkAtomic] = true });
        Assert.True(updated.IsEnabled(FeatureFlagKeys.OrdersBulkAtomic));

        // A second context proves the write hit the row (not just the per-request cache).
        var stored = await db.Tenants.AsNoTracking().SingleAsync(t => t.Id == _tenantId);
        Assert.True(
            TenantFeatureFlags.FromJson(stored.FeatureFlags).IsEnabled(FeatureFlagKeys.OrdersBulkAtomic));

        // The neighbour is untouched, and a service bound to it cannot see — let alone keep — the flag.
        var neighbours = CreateService(db, _otherTenantId, MemberRole.MerchantOwner);
        Assert.False(await neighbours.IsEnabledAsync(FeatureFlagKeys.OrdersBulkAtomic));

        var neighbouringRow = await db.Tenants.AsNoTracking().SingleAsync(t => t.Id == _otherTenantId);
        Assert.Equal("{}", neighbouringRow.FeatureFlags);
    }

    [Fact]
    public async Task Update_RequiresTheOwnerRole()
    {
        await using var db = CreateDb();
        await SeedTenantAsync(db, _tenantId, "{}");

        var anonymous = new[] { MemberRole.MerchantStaff.ToString(), null };
        foreach (var role in anonymous)
        {
            var service = CreateService(db, _tenantId, role);
            var thrown = await Assert.ThrowsAsync<DomainException>(
                () => service.UpdateAsync(new Dictionary<string, bool> { [FeatureFlagKeys.OrdersQuickTable] = true }));
            Assert.Equal("forbidden_role", thrown.Code);
        }
    }

    private static CrmDbContext CreateDb()
    {
        var tenantContext = new TenantContext();
        tenantContext.SetTenant(_tenantId);
        var options = new DbContextOptionsBuilder<CrmDbContext>()
            .UseInMemoryDatabase($"v040-feature-flags-{Guid.NewGuid()}")
            .AddInterceptors(new TenantGuardInterceptor(tenantContext))
            .Options;

        return new CrmDbContext(options, tenantContext);
    }

    private static async Task SeedTenantAsync(CrmDbContext db, Guid tenantId, string featureFlags)
    {
        db.Tenants.Add(new Tenant
        {
            Id = tenantId,
            Slug = $"shop-{tenantId:N}"[..20],
            Name = "Shop",
            FeatureFlags = featureFlags,
            CreatedAt = DateTimeOffset.UtcNow,
            UpdatedAt = DateTimeOffset.UtcNow,
        });

        await db.SaveChangesAsync();
    }

    private static FeatureFlagService CreateService(
        CrmDbContext db,
        Guid tenantId,
        MemberRole role,
        FeaturesOptions? options = null) => CreateService(db, tenantId, role.ToString(), options);

    private static FeatureFlagService CreateService(
        CrmDbContext db,
        Guid tenantId,
        string? role,
        FeaturesOptions? options = null)
    {
        var tenantContext = new TenantContext();
        tenantContext.SetTenant(tenantId);

        return new FeatureFlagService(
            db,
            tenantContext,
            new StubCurrentUser(role),
            new SystemClock(),
            options ?? new FeaturesOptions());
    }

    private sealed class StubCurrentUser(string? role) : ICurrentUser
    {
        public Guid? UserId => Guid.NewGuid();

        public long? TelegramUserId => 1;

        public string? Role => role;

        public bool IsAuthenticated => true;
    }
}
