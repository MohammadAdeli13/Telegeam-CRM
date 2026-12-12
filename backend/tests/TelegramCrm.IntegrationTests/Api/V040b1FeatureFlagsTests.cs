using System.Net;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Features;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.4.0 lane B1 (contract §2.1) under the v0.5.0 default-on wave: tenant feature flags — every shop starts with
/// the full feature set on, the dependency matrix still guards the write path, flags stay tenant-scoped, and the
/// gated order endpoints still refuse a manually disabled flag.
/// </summary>
/// <remarks>
/// Enforcement is asserted through a real HTTP call to a gated endpoint, never by reading the flag back: a flag
/// that is stored but not enforced is exactly the defect these tests exist to catch. The kill switch runs on its
/// own host instance, because it is configuration rather than tenant state. Since v0.5.0 a fresh shop is all-on,
/// so every "off" case here is created explicitly through <c>PUT /merchant/features</c>.
/// </remarks>
public sealed class V040b1FeatureFlagsTests : IClassFixture<CrmApiFactory>
{
    private static long _userSeed;

    private readonly CrmApiFactory _factory;

    public V040b1FeatureFlagsTests(CrmApiFactory factory) => _factory = factory;

    [PostgresFact]
    public async Task FreshShop_HasEveryContractFlag_PresentAndOn()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());

        var flags = await ReadFlagsAsync(merchant);

        Assert.Equal(FeatureFlagKeys.All.Count, flags.EnumerateObject().Count());
        foreach (var key in FeatureFlagKeys.All)
        {
            Assert.True(flags.GetProperty(key).GetBoolean(), $"flag '{key}' must default to on for a new shop");
        }

        // …and the row really holds those values, not just the read-time default: another shop created by a
        // different code path must not read as all-off because the column seed was "{}".
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var tenant = await db.Tenants.AsNoTracking().SingleAsync(t => t.Id == merchant.TenantId);
        var stored = TenantFeatureFlags.FromJson(tenant.FeatureFlags);
        Assert.All(FeatureFlagKeys.All, key => Assert.True(stored.IsEnabled(key), $"stored flag '{key}' must be on"));
    }

    /// <summary>
    /// The all-on seed is a default, not a floor: a row that lost its flags must fail closed.
    /// </summary>
    /// <remarks>
    /// Three shapes reach production in practice — a pre-wave <c>{}</c> row that escaped the backfill, a
    /// hand-edited column, and a partial restore — and every one of them has to read as all-off rather than
    /// silently enabling six behaviours. The gate is asserted through a real endpoint, because a flag store that
    /// reads wrong and is not enforced is the same defect.
    /// </remarks>
    [PostgresFact]
    public async Task StoredEmptyOrCorruptFlags_ReadAsAllOff_AndTheGateFollows()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());

        var unreadable = new[]
        {
            "{}",
            "\"flags\"",
            "[]",
            """{"orders.bulkAtomic": "yes", "channel.ingestion": 1}""",
        };

        foreach (var stored in unreadable)
        {
            await StoreRawFlagsAsync(merchant.TenantId, stored);

            var flags = await ReadFlagsAsync(merchant);
            Assert.Equal(FeatureFlagKeys.All.Count, flags.EnumerateObject().Count());
            foreach (var key in FeatureFlagKeys.All)
            {
                Assert.False(flags.GetProperty(key).GetBoolean(), $"'{key}' must read as off when the row is {stored}");
            }
        }

        using (var gated = await merchant.Client.GetAsync("/api/v1/merchant/channel"))
        {
            Assert.Equal(HttpStatusCode.Forbidden, gated.StatusCode);
            Assert.Equal(
                "feature_disabled",
                (await V040TestSupport.ReadJsonAsync(gated)).GetProperty("code").GetString());
        }

        // A normal write repairs the row: the shop never needs a database fix to come back.
        await SetFlagsAsync(
            merchant,
            new Dictionary<string, bool>(StringComparer.Ordinal)
            {
                [FeatureFlagKeys.ChannelIngestion] = true,
                [FeatureFlagKeys.ChannelPublishing] = true,
                [FeatureFlagKeys.ChannelCaptionSync] = true,
            });

        using var repaired = await merchant.Client.GetAsync("/api/v1/merchant/channel");
        Assert.NotEqual(HttpStatusCode.Forbidden, repaired.StatusCode);
    }

    [PostgresFact]
    public async Task Update_UnknownKey_Is400FeatureUnknown_AndWritesNothing()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());

        using var response = await V040TestSupport.PutFlagsAsync(
            merchant,
            new Dictionary<string, bool>(StringComparer.Ordinal)
            {
                [FeatureFlagKeys.OrdersBulkAtomic] = false,
                ["orders.bulkAtomicTypo"] = true,
            });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await V040TestSupport.ReadJsonAsync(response);
        Assert.Equal("feature_unknown", problem.GetProperty("code").GetString());
        Assert.Equal("orders.bulkAtomicTypo", problem.GetProperty("flag").GetString());

        // The whole request is rejected: the valid key in the same body must not have been stored either. The shop
        // is still all-on, so a false in the rejected body is visible as a difference.
        var flags = await ReadFlagsAsync(merchant);
        Assert.True(flags.GetProperty(FeatureFlagKeys.OrdersBulkAtomic).GetBoolean());
    }

    [PostgresFact]
    public async Task Update_EnablingCaptionSyncWithoutPublishing_Is400FeatureDependencyUnmet()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());

        // Turn the publishing branch off first (captionSync has to go with it, or the intermediate map is invalid).
        await SetFlagsAsync(
            merchant,
            new Dictionary<string, bool>(StringComparer.Ordinal)
            {
                [FeatureFlagKeys.ChannelCaptionSync] = false,
                [FeatureFlagKeys.ChannelPublishing] = false,
            });

        using var response = await V040TestSupport.PutFlagsAsync(
            merchant,
            new Dictionary<string, bool>(StringComparer.Ordinal)
            {
                [FeatureFlagKeys.ChannelCaptionSync] = true,
            });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await V040TestSupport.ReadJsonAsync(response);
        Assert.Equal("feature_dependency_unmet", problem.GetProperty("code").GetString());
        Assert.Equal(FeatureFlagKeys.ChannelCaptionSync, problem.GetProperty("flag").GetString());
        Assert.Equal(FeatureFlagKeys.ChannelPublishing, problem.GetProperty("requires").GetString());
    }

    [PostgresFact]
    public async Task Update_RemovingADependency_IsRejected_SoNoReachableMapIsBroken()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());

        // publishing now depends on ingestion, so switching ingestion off would strand it — the fresh shop already
        // has both on, which is exactly the state this guard has to protect.
        using var response = await V040TestSupport.PutFlagsAsync(
            merchant,
            new Dictionary<string, bool>(StringComparer.Ordinal)
            {
                [FeatureFlagKeys.ChannelIngestion] = false,
            });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await V040TestSupport.ReadJsonAsync(response);
        Assert.Equal("feature_dependency_unmet", problem.GetProperty("code").GetString());
        Assert.Equal(FeatureFlagKeys.ChannelPublishing, problem.GetProperty("flag").GetString());
        Assert.Equal(FeatureFlagKeys.ChannelIngestion, problem.GetProperty("requires").GetString());
    }

    [PostgresFact]
    public async Task Flags_AreTenantScoped_AndDoNotGateAnotherShop()
    {
        var first = await MerchantTestClient.CreateAsync(_factory, NextUser());
        var second = await MerchantTestClient.CreateAsync(_factory, NextUser());

        await SetFlagsAsync(
            second,
            new Dictionary<string, bool>(StringComparer.Ordinal) { [FeatureFlagKeys.OrdersBulkAtomic] = false });

        var firstFlags = await ReadFlagsAsync(first);
        Assert.True(firstFlags.GetProperty(FeatureFlagKeys.OrdersBulkAtomic).GetBoolean());

        var secondFlags = await ReadFlagsAsync(second);
        Assert.False(secondFlags.GetProperty(FeatureFlagKeys.OrdersBulkAtomic).GetBoolean());

        // The second shop's flag row really is independent: its gated endpoint is refused while the first shop's
        // passes the gate and fails on the next, unrelated validation instead.
        var secondOrder = await V040TestSupport.SeedOrderAsync(
            _factory, second.TenantId, 7_002, OrderStatus.Pending);
        using var secondBulk = await V040TestSupport.PostBulkStatusAsync(
            second,
            new { orderIds = new[] { secondOrder }, targetStatus = "Confirmed", mode = "atomic" });
        Assert.Equal(HttpStatusCode.Forbidden, secondBulk.StatusCode);
        Assert.Equal(
            "feature_disabled",
            (await V040TestSupport.ReadJsonAsync(secondBulk)).GetProperty("code").GetString());

        var firstOrder = await V040TestSupport.SeedOrderAsync(
            _factory, first.TenantId, 7_003, OrderStatus.Pending);
        using var firstBulk = await V040TestSupport.PostBulkStatusAsync(
            first,
            new { orderIds = new[] { firstOrder }, targetStatus = "Confirmed", mode = "atomic" });
        Assert.Equal(HttpStatusCode.BadRequest, firstBulk.StatusCode);
        Assert.Equal(
            "idempotency_key_required",
            (await V040TestSupport.ReadJsonAsync(firstBulk)).GetProperty("code").GetString());
    }

    [PostgresFact]
    public async Task GatedEndpoints_Are403FeatureDisabled_UntilTheFlagIsOn()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());

        // Manual opt-out of the default-on flags: the gated endpoints must refuse with feature_disabled. Tracking
        // edits are accepted under either the import or the Quick Table flag, so both have to go off.
        await SetFlagsAsync(
            merchant,
            new Dictionary<string, bool>(StringComparer.Ordinal)
            {
                [FeatureFlagKeys.OrdersTrackingImport] = false,
                [FeatureFlagKeys.OrdersQuickTable] = false,
            });

        using var previewDenied = await V040TestSupport.PostImportAsync(
            merchant,
            V040TestSupport.Csv("9999,TRK-9999\r\n"),
            path: "tracking-import/preview");
        Assert.Equal(HttpStatusCode.Forbidden, previewDenied.StatusCode);
        Assert.Equal(
            "feature_disabled",
            (await V040TestSupport.ReadJsonAsync(previewDenied)).GetProperty("code").GetString());

        using var patchDenied = await V040TestSupport.PatchTrackingAsync(
            merchant,
            Guid.NewGuid(),
            new { trackingCode = "TRK-1", rowVersion = 1u });
        Assert.Equal(HttpStatusCode.Forbidden, patchDenied.StatusCode);

        await V040TestSupport.EnableFlagsAsync(merchant, FeatureFlagKeys.OrdersTrackingImport);

        using var previewAllowed = await V040TestSupport.PostImportAsync(
            merchant,
            V040TestSupport.Csv("9999,TRK-9999\r\n"),
            path: "tracking-import/preview");
        Assert.Equal(HttpStatusCode.OK, previewAllowed.StatusCode);

        var report = await V040TestSupport.ReadJsonAsync(previewAllowed);
        Assert.Equal(1, report.GetProperty("counts").GetProperty("total").GetInt32());
        Assert.Equal(1, report.GetProperty("counts").GetProperty("notFound").GetInt32());
    }

    [PostgresFact]
    public async Task AtomicBulk_Is403WhenOff_And400WithoutAnIdempotencyKeyWhenOn()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());
        var orderId = await V040TestSupport.SeedOrderAsync(
            _factory, merchant.TenantId, 7_001, OrderStatus.Pending);

        await SetFlagsAsync(
            merchant,
            new Dictionary<string, bool>(StringComparer.Ordinal) { [FeatureFlagKeys.OrdersBulkAtomic] = false });

        using var off = await V040TestSupport.PostBulkStatusAsync(
            merchant,
            new { orderIds = new[] { orderId }, targetStatus = "Confirmed", mode = "atomic" });
        Assert.Equal(HttpStatusCode.Forbidden, off.StatusCode);

        await V040TestSupport.EnableFlagsAsync(merchant, FeatureFlagKeys.OrdersBulkAtomic);

        using var on = await V040TestSupport.PostBulkStatusAsync(
            merchant,
            new { orderIds = new[] { orderId }, targetStatus = "Confirmed", mode = "atomic" });
        Assert.Equal(HttpStatusCode.BadRequest, on.StatusCode);
        Assert.Equal(
            "idempotency_key_required",
            (await V040TestSupport.ReadJsonAsync(on)).GetProperty("code").GetString());
    }

    [PostgresFact]
    public async Task KillSwitch_ReadsEveryFlagAsOff_WithoutRewritingTheStoredRow()
    {
        // Features:Enabled=false is the operations escape hatch: it must override tenant state at read time, even
        // though a v0.5.0 shop stores every flag as true.
        using var factory = new CrmApiFactory(
            new Dictionary<string, string?>(StringComparer.Ordinal) { ["Features:Enabled"] = "false" });

        var merchant = await MerchantTestClient.CreateAsync(factory, NextUser());

        using var update = await V040TestSupport.PutFlagsAsync(
            merchant,
            new Dictionary<string, bool>(StringComparer.Ordinal)
            {
                [FeatureFlagKeys.OrdersBulkAtomic] = true,
            });

        Assert.Equal(HttpStatusCode.OK, update.StatusCode);
        var written = (await V040TestSupport.ReadJsonAsync(update)).GetProperty("flags");
        Assert.All(FeatureFlagKeys.All, key => Assert.False(written.GetProperty(key).GetBoolean()));

        using var read = await merchant.Client.GetAsync("/api/v1/merchant/features");
        var flags = (await V040TestSupport.ReadJsonAsync(read)).GetProperty("flags");
        Assert.All(FeatureFlagKeys.All, key => Assert.False(flags.GetProperty(key).GetBoolean()));

        // The kill switch is a read-time overlay, not a destructive edit: the tenant's stored all-on intent is
        // still there, so turning Features:Enabled back on restores the shop without a data fix.
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var tenant = await db.Tenants.SingleAsync(t => t.Id == merchant.TenantId);
        var stored = TenantFeatureFlags.FromJson(tenant.FeatureFlags);
        Assert.All(FeatureFlagKeys.All, key => Assert.True(stored.IsEnabled(key), $"stored flag '{key}' must be on"));
    }

    private static async Task<JsonElement> ReadFlagsAsync(MerchantTestClient merchant)
    {
        using var response = await merchant.Client.GetAsync("/api/v1/merchant/features");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await V040TestSupport.ReadJsonAsync(response)).GetProperty("flags");
    }

    private static async Task SetFlagsAsync(MerchantTestClient merchant, IReadOnlyDictionary<string, bool> flags)
    {
        using var response = await V040TestSupport.PutFlagsAsync(merchant, flags);
        Assert.True(
            response.StatusCode == HttpStatusCode.OK,
            $"setting flags failed: {await V040TestSupport.DescribeAsync(response)}");
    }

    private async Task StoreRawFlagsAsync(Guid tenantId, string json)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        await db.Database.ExecuteSqlAsync(
            $"UPDATE \"Tenants\" SET \"FeatureFlags\" = {json}::jsonb WHERE \"Id\" = {tenantId}");
    }

    private static long NextUser() => 9_100_000 + Interlocked.Increment(ref _userSeed);
}
