using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.3.5-a §B1: <c>Tenants.AllowPublicWebCatalog</c> must be addable, re-appliable and revertible on
/// PostgreSQL 16 without touching existing rows.
/// </summary>
public sealed class V035aPublicCatalogMigrationTests
{
    private const string _previousMigration = "20261210224246_AddCouponTagAndDiscountedGates";
    private const string _catalogMigration = "20261211094646_AddAllowPublicWebCatalog";

    [PostgresFact]
    public async Task Migration_AppliesTwice_AsNoOp_DefaultsToFalse_AndDownReverts()
    {
        var baseConnectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable)!;
        var databaseName = $"v035a_mig_{Guid.NewGuid():N}";
        await CreateDatabaseAsync(baseConnectionString, databaseName);

        try
        {
            var options = new DbContextOptionsBuilder<CrmDbContext>()
                .UseNpgsql(WithDatabase(baseConnectionString, databaseName))
                .Options;
            var tenantContext = new TenantContext();

            int appliedBeforeSecondRun;
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.Database.MigrateAsync();
                appliedBeforeSecondRun = (await db.Database.GetAppliedMigrationsAsync()).Count();
                await db.GetService<IMigrator>().MigrateAsync();
                Assert.Equal(appliedBeforeSecondRun, (await db.Database.GetAppliedMigrationsAsync()).Count());
                Assert.Contains(_catalogMigration, await db.Database.GetAppliedMigrationsAsync());
            }

            await using (var db = new CrmDbContext(options, tenantContext))
            {
                var column = await db.Database.SqlQueryRaw<string>("""
                    SELECT column_default || '|' || is_nullable || '|' || data_type AS "Value"
                    FROM information_schema.columns
                    WHERE table_name = 'Tenants' AND column_name = 'AllowPublicWebCatalog'
                    """).SingleAsync();
                Assert.Equal("false|NO|boolean", column);

                // A row written the way a pre-v0.3.5-a insert would gets FALSE from the column default alone.
                var tenantId = Guid.NewGuid();
                await db.Database.ExecuteSqlRawAsync("""
                    INSERT INTO "Tenants" ("Id", "Slug", "Name", "DefaultLanguage", "Currency", "IsActive", "CreatedAt", "UpdatedAt")
                    VALUES ({0}, {1}, 'Legacy shop', 'fa', 'IRR', true, now(), now())
                    """, tenantId, $"legacy-{tenantId:N}"[..20]);

                var legacyFlag = await db.Database
                    .SqlQueryRaw<bool>("""SELECT "AllowPublicWebCatalog" AS "Value" FROM "Tenants" WHERE "Id" = {0}""", tenantId)
                    .SingleAsync();
                Assert.False(legacyFlag);
            }

            // Down: step back to the previous migration, the column must disappear…
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.GetService<IMigrator>().MigrateAsync(_previousMigration);
                Assert.DoesNotContain(_catalogMigration, await db.Database.GetAppliedMigrationsAsync());
            }

            await using (var db = new CrmDbContext(options, tenantContext))
            {
                var remaining = await db.Database.SqlQueryRaw<int>("""
                    SELECT count(*)::int AS "Value" FROM information_schema.columns
                    WHERE table_name = 'Tenants' AND column_name = 'AllowPublicWebCatalog'
                    """).SingleAsync();
                Assert.Equal(0, remaining);

                // …and Up again, so the hand-written SQL is proven re-entrant both ways.
                await db.GetService<IMigrator>().MigrateAsync();
                var restored = await db.Database.SqlQueryRaw<int>("""
                    SELECT count(*)::int AS "Value" FROM information_schema.columns
                    WHERE table_name = 'Tenants' AND column_name = 'AllowPublicWebCatalog'
                    """).SingleAsync();
                Assert.Equal(1, restored);
            }
        }
        finally
        {
            await DropDatabaseAsync(baseConnectionString, databaseName);
        }
    }

    private static string WithDatabase(string connectionString, string databaseName)
    {
        var builder = new NpgsqlConnectionStringBuilder(connectionString) { Database = databaseName };
        return builder.ConnectionString;
    }

    private static async Task CreateDatabaseAsync(string connectionString, string databaseName)
    {
        var builder = new NpgsqlConnectionStringBuilder(connectionString) { Database = "postgres" };
        await using var connection = new NpgsqlConnection(builder.ConnectionString);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = $"CREATE DATABASE \"{databaseName}\"";
        await command.ExecuteNonQueryAsync();
    }

    private static async Task DropDatabaseAsync(string connectionString, string databaseName)
    {
        var builder = new NpgsqlConnectionStringBuilder(connectionString) { Database = "postgres" };
        await using var connection = new NpgsqlConnection(builder.ConnectionString);
        await connection.OpenAsync();
        await using (var terminate = connection.CreateCommand())
        {
            terminate.CommandText =
                "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = @database AND pid <> pg_backend_pid()";
            terminate.Parameters.AddWithValue("database", databaseName);
            await terminate.ExecuteNonQueryAsync();
        }

        await using var drop = connection.CreateCommand();
        drop.CommandText = $"DROP DATABASE IF EXISTS \"{databaseName}\"";
        await drop.ExecuteNonQueryAsync();
    }
}

/// <summary>
/// v0.3.5-a §B5 (ADR-0015 §3.3): the <c>AllowPublicWebCatalog</c> flag is the only way for an anonymous
/// browser to read a shop — exactly the four storefront GETs, exactly for an active opted-in shop.
/// </summary>
public sealed class V035aPublicCatalogTests : IClassFixture<TmaEnforcedApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly TmaEnforcedApiFactory _factory;

    public V035aPublicCatalogTests(TmaEnforcedApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task AnonymousStorefrontGets_AreRefused_WhenTheFlagIsOff()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_200_001);
        var productId = await SeedProductAsync(merchant.TenantId);

        using var anonymous = _factory.CreateClient();

        foreach (var path in StorefrontPaths(merchant.Slug, productId))
        {
            var denied = await anonymous.GetAsync(new Uri(path, UriKind.Relative));
            Assert.Equal(HttpStatusCode.Unauthorized, denied.StatusCode);
            Assert.Equal("telegram_auth_required", await ReadCodeAsync(denied));
        }
    }

    [PostgresFact]
    public async Task AnonymousStorefrontGets_AreAllowed_WhenTheFlagIsOn()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_200_004);
        var productId = await SeedProductAsync(merchant.TenantId);

        // Flip before the first anonymous read: a denial is cached for 60 s by design (ADR-0015 §3.3).
        var enable = await merchant.Client.PatchAsJsonAsync(
            new Uri("/api/v1/merchant/shop", UriKind.Relative),
            new { allowPublicWebCatalog = true },
            _json);
        Assert.Equal(HttpStatusCode.OK, enable.StatusCode);
        Assert.True((await ReadCodeLessJsonAsync(enable)).GetProperty("allowPublicWebCatalog").GetBoolean());

        using var anonymous = _factory.CreateClient();

        foreach (var path in StorefrontPaths(merchant.Slug, productId))
        {
            var allowed = await anonymous.GetAsync(new Uri(path, UriKind.Relative));
            Assert.Equal(HttpStatusCode.OK, allowed.StatusCode);
        }

        // The shop itself now advertises the flag to its own Mini App clients.
        var shop = await ReadCodeLessJsonAsync(
            await merchant.Client.GetAsync(new Uri("/api/v1/merchant/shop", UriKind.Relative)));
        Assert.True(shop.GetProperty("allowPublicWebCatalog").GetBoolean());
    }

    [PostgresFact]
    public async Task InactiveShop_StaysRefused_EvenWithTheFlagOn()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_200_002);
        var productId = await SeedProductAsync(merchant.TenantId);

        await merchant.Client.PatchAsJsonAsync(
            new Uri("/api/v1/merchant/shop", UriKind.Relative),
            new { allowPublicWebCatalog = true },
            _json);

        await DeactivateAsync(merchant.TenantId);

        using var anonymous = _factory.CreateClient();
        foreach (var path in StorefrontPaths(merchant.Slug, productId))
        {
            var response = await anonymous.GetAsync(new Uri(path, UriKind.Relative));
            Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
            Assert.Equal("telegram_auth_required", await ReadCodeAsync(response));
        }
    }

    [PostgresFact]
    public async Task UnknownSlug_IsRefused_AndNeverLeaksExistence()
    {
        using var anonymous = _factory.CreateClient();

        var response = await anonymous.GetAsync(new Uri($"/api/v1/storefront/no-such-{Guid.NewGuid():N}"[..48], UriKind.Relative));

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.Equal("telegram_auth_required", await ReadCodeAsync(response));
    }

    [PostgresFact]
    public async Task WritesAndMerchantRoutes_StayRefused_EvenForAnOptedInShop()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_200_003);
        var productId = await SeedProductAsync(merchant.TenantId);

        await merchant.Client.PatchAsJsonAsync(
            new Uri("/api/v1/merchant/shop", UriKind.Relative),
            new { allowPublicWebCatalog = true },
            _json);

        using var anonymous = _factory.CreateClient();
        var basePath = $"/api/v1/storefront/{merchant.Slug}";

        var writes = new (string Method, string Path)[]
        {
            ("POST", $"{basePath}/cart/validate"),
            ("POST", $"{basePath}/coupons/validate"),
            ("POST", $"{basePath}/orders"),
            ("POST", $"{basePath}/addresses"),
            ("POST", $"{basePath}/addresses/{Guid.NewGuid()}/default"),
            ("PATCH", $"{basePath}/addresses/{Guid.NewGuid()}"),
            ("DELETE", $"{basePath}/addresses/{Guid.NewGuid()}"),
            ("POST", $"{basePath}/orders/{Guid.NewGuid()}/cancel"),
            ("GET", $"{basePath}/orders"),
            ("GET", $"{basePath}/orders/{Guid.NewGuid()}"),
            ("GET", $"{basePath}/addresses"),
            ("GET", $"{basePath}/shipping-methods"),
        };

        foreach (var (method, path) in writes)
        {
            using var request = new HttpRequestMessage(new HttpMethod(method), new Uri(path, UriKind.Relative));
            if (method is "POST" or "PATCH")
            {
                request.Content = JsonContent.Create(new { }, options: _json);
            }

            var response = await anonymous.SendAsync(request);
            Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
            Assert.Equal("telegram_auth_required", await ReadCodeAsync(response));
        }

        foreach (var path in new[] { "/api/v1/merchant/shop", "/api/v1/merchant/orders", "/api/v1/merchants" })
        {
            var response = await anonymous.GetAsync(new Uri(path, UriKind.Relative));
            Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
            Assert.Equal("telegram_auth_required", await ReadCodeAsync(response));
        }
    }

    private static string[] StorefrontPaths(string slug, Guid productId) =>
    [
        $"/api/v1/storefront/{slug}",
        $"/api/v1/storefront/{slug}/categories",
        $"/api/v1/storefront/{slug}/products",
        $"/api/v1/storefront/{slug}/products/{productId}",
    ];

    private static async Task<JsonElement> ReadCodeLessJsonAsync(HttpResponseMessage response) =>
        JsonDocument.Parse(await response.Content.ReadAsStringAsync()).RootElement.Clone();

    private static async Task<string> ReadCodeAsync(HttpResponseMessage response)
    {
        var problem = JsonDocument.Parse(await response.Content.ReadAsStringAsync()).RootElement;
        return problem.GetProperty("code").GetString()!;
    }

    private async Task<Guid> SeedProductAsync(Guid tenantId)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var now = DateTimeOffset.UtcNow;
        var category = new Category
        {
            TenantId = tenantId,
            Name = "دسته آزمایشی",
            Slug = $"cat-{Guid.NewGuid():N}"[..16],
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.Categories.Add(category);

        var product = new Product
        {
            TenantId = tenantId,
            CategoryId = category.Id,
            Name = "کالای ویترین",
            Price = 120_000m,
            Stock = 10,
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.Products.Add(product);

        await db.SaveChangesAsync();
        return product.Id;
    }

    private async Task DeactivateAsync(Guid tenantId)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var tenant = await db.Tenants.SingleAsync(t => t.Id == tenantId);
        tenant.IsActive = false;
        await db.SaveChangesAsync();
    }
}
