using System.Data.Common;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// Shop creation on the real HTTP surface: a second shop for a user whose token already carries a
/// tenant (the production 403 <c>tenant_isolation_violation</c>), the ten-shops-per-account rule
/// (409 <c>shop_limit_reached</c>), slug normalisation and slug collisions.
/// </summary>
public sealed class MerchantShopLimitTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public MerchantShopLimitTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [Fact]
    public async Task CreateSecondShop_ForAnOwner_Returns201_AndSwitchTenantSucceeds()
    {
        using var client = _factory.CreateClient();
        await LoginAsync(client, 61001);

        var first = await CreateShopAsync(client, UniqueSlug("first-shop"));

        // The issued token now carries first.Id as tenant_id, exactly like a one-shop user in production.
        var scopedToFirst = await SwitchTenantAsync(client, first.Id);

        Assert.NotNull(scopedToFirst.ActiveTenant);
        Assert.Equal(first.Id, scopedToFirst.ActiveTenant!.Id);

        // Previously this returned 403 tenant_isolation_violation: the new membership belongs to a
        // brand-new tenant while the token is scoped to the first shop.
        var second = await CreateShopAsync(client, UniqueSlug("second-shop"));

        var scopedToSecond = await SwitchTenantAsync(client, second.Id);

        Assert.NotNull(scopedToSecond.ActiveTenant);
        Assert.Equal(second.Id, scopedToSecond.ActiveTenant!.Id);
        Assert.Contains(scopedToSecond.Tenants, t => t.Id == first.Id && t.Role == "MerchantOwner");
        Assert.Contains(scopedToSecond.Tenants, t => t.Id == second.Id && t.Role == "MerchantOwner");
    }

    [Fact]
    public async Task CreatingTenShops_Succeeds_AndTheEleventhIsRejected_WithShopLimitReached()
    {
        using var client = _factory.CreateClient();
        await LoginAsync(client, 61002);

        for (var i = 1; i <= 10; i++)
        {
            var shop = await CreateShopAsync(client, UniqueSlug($"limit-{i}"));
            var scoped = await SwitchTenantAsync(client, shop.Id);

            Assert.Equal(shop.Id, scoped.ActiveTenant!.Id);
            Assert.Equal(i, scoped.Tenants.Count);
        }

        // The tenth switch left the token scoped to shop #10; the eleventh create must be refused.
        var eleventh = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchants", UriKind.Relative),
            new { name = "Shop Eleven", slug = UniqueSlug("limit-11"), defaultLanguage = "fa", currency = "IRR" });

        Assert.Equal(HttpStatusCode.Conflict, eleventh.StatusCode);
        Assert.NotEqual(HttpStatusCode.Forbidden, eleventh.StatusCode);

        var problem = await eleventh.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("shop_limit_reached", problem!.Code);

        // Nothing was created: the caller still belongs to exactly ten shops.
        var mine = await client.GetFromJsonAsync<List<MerchantDto>>(
            new Uri("/api/v1/merchants/mine", UriKind.Relative), _json);

        Assert.NotNull(mine);
        Assert.Equal(10, mine!.Count);
    }

    [Fact]
    public async Task MembershipsInOtherShops_DoNotCountTowardsTheLimit()
    {
        using var client = _factory.CreateClient();
        var auth = await LoginAsync(client, 61003);

        // Ten shops the caller is only a member (staff) of: ownership is what the cap counts.
        await SeedStaffMembershipsAsync(auth.User.Id, 10);

        var owned = await CreateShopAsync(client, UniqueSlug("own-first"));

        Assert.Equal("MerchantOwner", owned.Role);
    }

    [Fact]
    public async Task CreateMerchant_WithUppercaseSlug_StoresLowercase()
    {
        using var client = _factory.CreateClient();
        await LoginAsync(client, 61004);

        var submitted = $"Upper-Shop-{Guid.NewGuid():N}"[..30];
        var expectedSlug = submitted.ToLowerInvariant();

        var response = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchants", UriKind.Relative),
            new { name = "Upper Shop", slug = submitted, defaultLanguage = "fa", currency = "IRR" });

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var created = await response.Content.ReadFromJsonAsync<MerchantDto>(_json);
        Assert.Equal(expectedSlug, created!.Slug);

        var mine = await client.GetFromJsonAsync<List<MerchantDto>>(
            new Uri("/api/v1/merchants/mine", UriKind.Relative), _json);

        Assert.NotNull(mine);
        Assert.Contains(mine!, m => m.Slug == expectedSlug);
    }

    [Fact]
    public async Task CreateMerchant_WithAnExistingSlug_Returns409SlugTaken()
    {
        using var client = _factory.CreateClient();
        await LoginAsync(client, 61005);

        var slug = UniqueSlug("duplicate");
        await CreateShopAsync(client, slug);

        var duplicate = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchants", UriKind.Relative),
            new { name = "Duplicate Shop", slug, defaultLanguage = "fa", currency = "IRR" });

        Assert.Equal(HttpStatusCode.Conflict, duplicate.StatusCode);
        var problem = await duplicate.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("slug_taken", problem!.Code);
    }

    [PostgresFact]
    public async Task DuplicateTenantSlug_IsReportedAsAPostgresUniqueViolation()
    {
        // B5 depends on this provider contract: the loser of the slug race surfaces as a
        // DbUpdateException whose inner exception is a unique_violation (23505) with the Tenants
        // insert still pending — that is what MerchantService maps to `slug_taken` instead of a 500.
        var slug = UniqueSlug("race");
        await SeedTenantAsync(slug);

        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var now = DateTimeOffset.UtcNow;

        db.Tenants.Add(new Tenant
        {
            Slug = slug,
            Name = "Race Shop",
            DefaultLanguage = "fa",
            Currency = "IRR",
            IsActive = true,
            CreatedAt = now,
            UpdatedAt = now,
        });

        var failure = await Assert.ThrowsAsync<DbUpdateException>(() => db.SaveChangesAsync());

        Assert.Contains(failure.Entries, e => e.State == EntityState.Added && e.Entity is Tenant);
        Assert.Equal("23505", Assert.IsAssignableFrom<DbException>(failure.InnerException).SqlState);
    }

    private async Task SeedTenantAsync(string slug)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var now = DateTimeOffset.UtcNow;

        db.Tenants.Add(new Tenant
        {
            Slug = slug,
            Name = "Seeded Shop",
            DefaultLanguage = "fa",
            Currency = "IRR",
            IsActive = true,
            CreatedAt = now,
            UpdatedAt = now,
        });

        await db.SaveChangesAsync();
    }

    private static async Task<AuthDto> LoginAsync(HttpClient client, long telegramUserId)
    {
        var response = await client.PostAsJsonAsync(
            new Uri("/api/v1/auth/telegram", UriKind.Relative),
            new { initData = InitDataBuilder.Build(telegramUserId: telegramUserId) });

        response.EnsureSuccessStatusCode();
        var auth = await response.Content.ReadFromJsonAsync<AuthDto>(_json);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", auth!.AccessToken);
        return auth;
    }

    private static async Task<MerchantDto> CreateShopAsync(HttpClient client, string slug)
    {
        var response = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchants", UriKind.Relative),
            new { name = $"Shop {slug}", slug, defaultLanguage = "fa", currency = "IRR" });

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<MerchantDto>(_json))!;
    }

    private static async Task<AuthDto> SwitchTenantAsync(HttpClient client, Guid tenantId)
    {
        var response = await client.PostAsJsonAsync(
            new Uri("/api/v1/auth/switch-tenant", UriKind.Relative),
            new { tenantId });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var auth = (await response.Content.ReadFromJsonAsync<AuthDto>(_json))!;
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", auth.AccessToken);
        return auth;
    }

    /// <summary>
    /// Seeds shops the caller belongs to as <see cref="MemberRole.MerchantStaff"/> and therefore does
    /// not own. The tenant and its membership are inserted in one unit of work so the tenant guard's
    /// onboarding bootstrap covers them (no HTTP request ⇒ no resolved tenant in the scope).
    /// </summary>
    private async Task SeedStaffMembershipsAsync(Guid userId, int count)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        for (var i = 0; i < count; i++)
        {
            var now = DateTimeOffset.UtcNow;
            var tenant = new Tenant
            {
                Slug = UniqueSlug($"staff-{i}"),
                Name = $"Staff Shop {i}",
                DefaultLanguage = "fa",
                Currency = "IRR",
                IsActive = true,
                CreatedAt = now,
                UpdatedAt = now,
            };

            db.Tenants.Add(tenant);
            db.TenantMembers.Add(new TenantMember
            {
                TenantId = tenant.Id,
                UserId = userId,
                Role = MemberRole.MerchantStaff,
                CreatedAt = now,
                UpdatedAt = now,
            });

            await db.SaveChangesAsync();
        }
    }

    private static string UniqueSlug(string prefix)
    {
        var slug = $"{prefix}-{Guid.NewGuid():N}";
        return slug.Length <= 40 ? slug : slug[..40];
    }

    private sealed record AuthDto(
        string AccessToken,
        DateTimeOffset ExpiresAt,
        AuthUserDto User,
        List<TenantDto> Tenants,
        TenantDto? ActiveTenant);

    private sealed record AuthUserDto(Guid Id, long TelegramUserId);

    private sealed record TenantDto(Guid Id, string Slug, string Name, string Role);

    private sealed record MerchantDto(Guid Id, string Slug, string Name, string Role);

    private sealed record ProblemDto(string? Title, int? Status, string? Code);
}
