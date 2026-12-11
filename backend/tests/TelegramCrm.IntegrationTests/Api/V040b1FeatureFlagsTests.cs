using System.Net;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Features;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.4.0 lane B1 (contract §2.1): tenant feature flags — complete all-off defaults, the dependency matrix on
/// the write path, tenant scoping, and server-side enforcement of the flags by the gated order endpoints.
/// </summary>
/// <remarks>
/// Enforcement is asserted through a real HTTP call to a gated endpoint, never by reading the flag back: a flag
/// that is stored but not enforced is exactly the defect these tests exist to catch. The kill switch runs on its
/// own host instance, because it is configuration rather than tenant state.
/// </remarks>
public sealed class V040b1FeatureFlagsTests : IClassFixture<CrmApiFactory>
{
    private static long _userSeed;

    private readonly CrmApiFactory _factory;

    public V040b1FeatureFlagsTests(CrmApiFactory factory) => _factory = factory;

    [PostgresFact]
    public async Task FreshShop_HasEveryContractFlag_PresentAndOff()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());

        using var response = await merchant.Client.GetAsync("/api/v1/merchant/features");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var flags = (await V040TestSupport.ReadJsonAsync(response)).GetProperty("flags");
        Assert.Equal(FeatureFlagKeys.All.Count, flags.EnumerateObject().Count());

        foreach (var key in FeatureFlagKeys.All)
        {
            Assert.False(flags.GetProperty(key).GetBoolean(), $"flag '{key}' must default to off");
        }
    }

    [PostgresFact]
    public async Task Update_UnknownKey_Is400FeatureUnknown_AndWritesNothing()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());

        using var response = await V040TestSupport.PutFlagsAsync(
            merchant,
            new Dictionary<string, bool>(StringComparer.Ordinal)
            {
                [FeatureFlagKeys.OrdersBulkAtomic] = true,
                ["orders.bulkAtomicTypo"] = true,
            });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await V040TestSupport.ReadJsonAsync(response);
        Assert.Equal("feature_unknown", problem.GetProperty("code").GetString());
        Assert.Equal("orders.bulkAtomicTypo", problem.GetProperty("flag").GetString());

        // The whole request is rejected: the valid key in the same body must not have been stored.
        using var read = await merchant.Client.GetAsync("/api/v1/merchant/features");
        var flags = (await V040TestSupport.ReadJsonAsync(read)).GetProperty("flags");
        Assert.False(flags.GetProperty(FeatureFlagKeys.OrdersBulkAtomic).GetBoolean());
    }

    [PostgresFact]
    public async Task Update_CaptionSyncWithoutPublishing_Is400FeatureDependencyUnmet()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());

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
        await V040TestSupport.EnableFlagsAsync(
            merchant,
            FeatureFlagKeys.ChannelIngestion,
            FeatureFlagKeys.ChannelPublishing);

        // publishing now depends on ingestion, so switching ingestion off would strand it.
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

        await V040TestSupport.EnableFlagsAsync(first, FeatureFlagKeys.OrdersBulkAtomic);

        using var firstRead = await first.Client.GetAsync("/api/v1/merchant/features");
        var firstFlags = (await V040TestSupport.ReadJsonAsync(firstRead)).GetProperty("flags");
        Assert.True(firstFlags.GetProperty(FeatureFlagKeys.OrdersBulkAtomic).GetBoolean());

        using var secondRead = await second.Client.GetAsync("/api/v1/merchant/features");
        var secondFlags = (await V040TestSupport.ReadJsonAsync(secondRead)).GetProperty("flags");
        Assert.False(secondFlags.GetProperty(FeatureFlagKeys.OrdersBulkAtomic).GetBoolean());

        // The second shop's flag row really is independent: its gated endpoint is still refused.
        var secondOrder = await V040TestSupport.SeedOrderAsync(
            _factory, second.TenantId, 7_002, OrderStatus.Pending);
        using var secondBulk = await V040TestSupport.PostBulkStatusAsync(
            second,
            new { orderIds = new[] { secondOrder }, targetStatus = "Confirmed", mode = "atomic" });
        Assert.Equal(HttpStatusCode.Forbidden, secondBulk.StatusCode);
        Assert.Equal(
            "feature_disabled",
            (await V040TestSupport.ReadJsonAsync(secondBulk)).GetProperty("code").GetString());
    }

    [PostgresFact]
    public async Task GatedEndpoints_Are403FeatureDisabled_UntilTheFlagIsOn()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());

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
        // Features:Enabled=false is the operations escape hatch: it must override tenant state at read time.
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
        Assert.False(written.GetProperty(FeatureFlagKeys.OrdersBulkAtomic).GetBoolean());

        using var read = await merchant.Client.GetAsync("/api/v1/merchant/features");
        var flags = (await V040TestSupport.ReadJsonAsync(read)).GetProperty("flags");
        Assert.All(FeatureFlagKeys.All, key => Assert.False(flags.GetProperty(key).GetBoolean()));

        // The kill switch is a read-time overlay, not a destructive edit: the tenant's intent is still there.
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var tenant = await db.Tenants.SingleAsync(t => t.Id == merchant.TenantId);
        var stored = TenantFeatureFlags.FromJson(tenant.FeatureFlags);
        Assert.True(stored.IsEnabled(FeatureFlagKeys.OrdersBulkAtomic));
    }

    private static long NextUser() => 9_100_000 + Interlocked.Increment(ref _userSeed);
}
