using System.Data.Common;
using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.Infrastructure.Persistence.Seeding;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.7.0 migration <c>20261216010701_AddV070ProductVariants</c> proofs (contract §7.1/§7.5): full up → down →
/// up round-trip on a throwaway database, no pending model changes afterwards, and the back-in-stock
/// partial unique index's <c>NULLS NOT DISTINCT</c> semantics (two product-level waits by one customer
/// collide; a product wait and a variant wait coexist; a notified row frees the key).
/// </summary>
public sealed class V070VariantMigrationTests
{
    private const string _migrationId = "20261216010701_AddV070ProductVariants";
    private const string _pendingIndex = "UX_BackInStockSubscriptions_Tenant_Product_Variant_User_Pending";

    [PostgresFact]
    public async Task Migration_UpDownUp_RoundTrips_AndLeavesNoPendingModelChanges()
    {
        var (connectionString, databaseName) = await CreateThrowawayDatabaseAsync();
        try
        {
            var options = new DbContextOptionsBuilder<CrmDbContext>()
                .UseNpgsql(connectionString)
                .Options;

            await using var db = new CrmDbContext(options, new TenantContext());
            var migrations = db.Database.GetMigrations().ToList();
            var position = migrations.IndexOf(_migrationId);
            Assert.True(position > 0, $"{_migrationId} missing from the migration list.");
            var previous = migrations[position - 1];

            await db.Database.MigrateAsync();
            Assert.Equal(1, await ToRegClassAsync(db, "ProductVariants"));
            Assert.Equal(1, await ToRegClassAsync(db, "ProductVariantOptions"));
            Assert.Equal(1, await IndexCountAsync(db, _pendingIndex));
            Assert.Contains(
                "NULLS NOT DISTINCT",
                await IndexDefinitionAsync(db, _pendingIndex) ?? string.Empty,
                StringComparison.OrdinalIgnoreCase);

            var migrator = db.GetService<IMigrator>();
            await migrator.MigrateAsync(previous);
            Assert.Equal(0, await ToRegClassAsync(db, "ProductVariants"));
            Assert.Equal(0, await ToRegClassAsync(db, "ProductVariantOptions"));
            Assert.Equal(0, await IndexCountAsync(db, _pendingIndex));

            await db.Database.MigrateAsync();
            Assert.Equal(1, await ToRegClassAsync(db, "ProductVariants"));
            Assert.Equal(1, await IndexCountAsync(db, _pendingIndex));

            Assert.False(
                db.Database.HasPendingModelChanges(),
                "CrmDbContextModelSnapshot drifted from the entity model — regenerate the snapshot.");
        }
        finally
        {
            await DropDatabaseAsync(databaseName);
        }
    }

    [PostgresFact]
    public async Task PendingIndex_NullsNotDistinct_ProductWaitCollidesWithItself_NotWithVariantWait()
    {
        var (connectionString, databaseName) = await CreateThrowawayDatabaseAsync();
        try
        {
            var options = new DbContextOptionsBuilder<CrmDbContext>()
                .UseNpgsql(connectionString)
                .Options;

            Guid tenantId;
            Guid productId;
            Guid variantId;
            Guid userId;
            await using (var db = new CrmDbContext(options, new TenantContext()))
            {
                await db.Database.MigrateAsync();
                (tenantId, productId, variantId, userId) = await SeedChainAsync(db);
            }

            async Task<NpgsqlException?> TryInsertAsync(Guid? variantId, DateTimeOffset? notifiedAtUtc)
            {
                await using var connection = new NpgsqlConnection(connectionString);
                await connection.OpenAsync();
                var variantSql = variantId is { } id ? $"'{id}'" : "NULL";
                var notifiedSql = notifiedAtUtc is { } at
                    ? $"'{at:yyyy-MM-ddTHH:mm:sszzz}'"
                    : "NULL";
                await using var command = new NpgsqlCommand(
                    "INSERT INTO \"BackInStockSubscriptions\" " +
                    "(\"Id\", \"TenantId\", \"ProductId\", \"VariantId\", \"UserId\", \"TelegramUserId\", \"CreatedAtUtc\", \"NotifiedAtUtc\", \"CreatedAt\", \"UpdatedAt\") VALUES " +
                    $"('{Guid.NewGuid()}', '{tenantId}', '{productId}', {variantSql}, '{userId}', 424242, now(), {notifiedSql}, now(), now())",
                    connection);
                try
                {
                    await command.ExecuteNonQueryAsync();
                    return null;
                }
                catch (NpgsqlException ex)
                {
                    return ex;
                }
            }

            // First product-level wait lands; the identical pending product-level wait must collide even
            // though VariantId is NULL on both rows — that is exactly what NULLS NOT DISTINCT buys.
            Assert.Null(await TryInsertAsync(variantId: null, notifiedAtUtc: null));
            var duplicate = await TryInsertAsync(variantId: null, notifiedAtUtc: null);
            Assert.NotNull(duplicate);
            Assert.Equal("23505", duplicate!.SqlState);

            // A variant-scoped wait by the same customer is a different key and coexists.
            Assert.Null(await TryInsertAsync(variantId, notifiedAtUtc: null));
            var duplicateVariant = await TryInsertAsync(variantId, notifiedAtUtc: null);
            Assert.NotNull(duplicateVariant);
            Assert.Equal("23505", duplicateVariant!.SqlState);

            // Once the product-level wait is marked notified, the partial index frees the key.
            await using (var connection = new NpgsqlConnection(connectionString))
            {
                await connection.OpenAsync();
                await using var update = new NpgsqlCommand(
                    "UPDATE \"BackInStockSubscriptions\" SET \"NotifiedAtUtc\" = now() " +
                    $"WHERE \"ProductId\" = '{productId}' AND \"VariantId\" IS NULL",
                    connection);
                Assert.Equal(1, await update.ExecuteNonQueryAsync());
            }

            Assert.Null(await TryInsertAsync(variantId: null, notifiedAtUtc: null));
        }
        finally
        {
            await DropDatabaseAsync(databaseName);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // L3 (PR-1 residual) — Down refuses (23505) on colliding pending subscriptions, Up re-applies
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task Down_RefusesCollidingPendingSubscriptions_With23505_AndUpReappliesCleanly()
    {
        var (connectionString, databaseName) = await CreateThrowawayDatabaseAsync();
        try
        {
            var options = new DbContextOptionsBuilder<CrmDbContext>()
                .UseNpgsql(connectionString)
                .Options;

            string previous;
            await using (var db = new CrmDbContext(options, new TenantContext()))
            {
                var migrations = db.Database.GetMigrations().ToList();
                var position = migrations.IndexOf(_migrationId);
                Assert.True(position > 0, $"{_migrationId} missing from the migration list.");
                previous = migrations[position - 1];

                await db.Database.MigrateAsync(_migrationId);
                await SeedCollidingPendingSubscriptionsAsync(db);
            }

            // One customer, one product, two different variants: legal under the v0.7.0 index, a
            // duplicate on the original (TenantId, ProductId, UserId) key the moment VariantId drops.
            await using (var db = new CrmDbContext(options, new TenantContext()))
            {
                var migrator = db.GetService<IMigrator>();
                var failure = await Assert.ThrowsAnyAsync<Exception>(
                    () => migrator.MigrateAsync(previous));

                var postgres = FindPostgresException(failure);
                Assert.NotNull(postgres);
                Assert.Equal("23505", postgres!.SqlState);
                Assert.Contains("v0.7.0 Down refused", postgres.MessageText, StringComparison.Ordinal);
                Assert.Contains(
                    "UX_BackInStockSubscriptions_Tenant_Product_User_Pending",
                    postgres.MessageText,
                    StringComparison.Ordinal);
            }

            // The guard runs before the first DROP, so nothing was half-reverted.
            await using (var db = new CrmDbContext(options, new TenantContext()))
            {
                Assert.Equal(1, await ToRegClassAsync(db, "ProductVariants"));
                Assert.Equal(1, await ToRegClassAsync(db, "ProductVariantOptions"));
                Assert.Equal(1, await IndexCountAsync(db, _pendingIndex));
                Assert.Equal(
                    1,
                    await ScalarIntAsync(
                        db,
                        "SELECT count(*) FROM information_schema.columns " +
                        "WHERE table_name = 'BackInStockSubscriptions' AND column_name = 'VariantId'"));
            }

            // Re-applying Up on the same database succeeds: the refused migration wrote no history row.
            await using (var db = new CrmDbContext(options, new TenantContext()))
            {
                await db.Database.MigrateAsync(_migrationId);
                Assert.Equal(1, await ToRegClassAsync(db, "ProductVariants"));
                Assert.Equal(1, await ToRegClassAsync(db, "ProductVariantOptions"));
                Assert.Equal(1, await IndexCountAsync(db, _pendingIndex));
            }
        }
        finally
        {
            await DropDatabaseAsync(databaseName);
        }
    }

    /// <summary>
    /// Seeds the only shape that collides on the pre-v0.7.0 pending index: pending rows for the same
    /// tenant/product/user on two different variants of that product.
    /// </summary>
    private static async Task SeedCollidingPendingSubscriptionsAsync(CrmDbContext db)
    {
        var (tenantId, productId, firstVariantId, userId) = await SeedPreV070Async(db);
        var now = DateTimeOffset.UtcNow;

        var secondVariantId = Guid.NewGuid();
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "ProductVariants" ("Id","TenantId","ProductId","Label","Price","Stock","IsActive","CreatedAt","UpdatedAt")
            VALUES ({secondVariantId}, {tenantId}, {productId}, 'fixture variant two', 1, 1, true, {now}, {now});
            """);

        foreach (var variantId in new[] { firstVariantId, secondVariantId })
        {
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO "BackInStockSubscriptions"
                    ("Id","TenantId","ProductId","VariantId","UserId","TelegramUserId","CreatedAtUtc","NotifiedAtUtc","CreatedAt","UpdatedAt")
                VALUES
                    ({Guid.NewGuid()}, {tenantId}, {productId}, {variantId}, {userId}, 424242, {now}, NULL, {now}, {now});
                """);
        }

        // Raw SQL: this fixture context carries no tenant, so the global query filter would hide the rows
        // a LINQ Count would look for.
        var pending = await ScalarIntAsync(
            db,
            "SELECT count(*) FROM \"BackInStockSubscriptions\" " +
            $"WHERE \"ProductId\" = '{productId}' AND \"NotifiedAtUtc\" IS NULL");
        Assert.Equal(2, pending);
    }

    /// <summary>
    /// Seeds the historical v0.7.0 schema directly with raw SQL: the legacy tenancy-owned
    /// <c>Category</c> and <c>Products.CategoryId</c> columns were removed by the v0.11.0 drop
    /// migration, and rolling this database forward/back through that forward-only cutover is not
    /// what this historical variant guard is proving.
    /// </summary>
    private static async Task<(Guid TenantId, Guid ProductId, Guid VariantId, Guid UserId)> SeedPreV070Async(
        CrmDbContext db)
    {
        var now = DateTimeOffset.UtcNow;
        var tenantId = Guid.NewGuid();
        var userId = Guid.NewGuid();
        var categoryId = Guid.NewGuid();
        var productId = Guid.NewGuid();
        var variantId = Guid.NewGuid();
        const string featureFlags = "{}";

        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "Tenants" ("Id","Name","Slug","DefaultLanguage","Currency","IsActive","FeatureFlags","CreatedAt","UpdatedAt")
            VALUES ({tenantId}, 'v070 migration fixture', {$"v070-{Guid.NewGuid():N}"[..20]}, 'fa', 'IRR', true, {featureFlags}::jsonb, {now}, {now});
            """);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "Users" ("Id","TelegramUserId","CreatedAt","UpdatedAt")
            VALUES ({userId}, 424242, {now}, {now});
            """);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "Categories" ("Id","TenantId","Name","Slug","SortOrder","IsActive","CreatedAt","UpdatedAt")
            VALUES ({categoryId}, {tenantId}, 'v070 category', 'v070-category', 0, true, {now}, {now});
            """);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "Products" ("Id","TenantId","CategoryId","Name","Price","Stock","IsActive","CreatedAt","UpdatedAt")
            VALUES ({productId}, {tenantId}, {categoryId}, 'v070 product', 1, 1, true, {now}, {now});
            """);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "ProductVariants" ("Id","TenantId","ProductId","Label","Price","Stock","IsActive","CreatedAt","UpdatedAt")
            VALUES ({variantId}, {tenantId}, {productId}, 'fixture variant', 1, 1, true, {now}, {now});
            """);

        return (tenantId, productId, variantId, userId);
    }

    /// <summary>The Npgsql failure, either thrown directly or wrapped by the migrator.</summary>
    private static PostgresException? FindPostgresException(Exception exception)
    {
        for (Exception? current = exception; current is not null; current = current.InnerException)
        {
            if (current is PostgresException postgres)
            {
                return postgres;
            }
        }

        return null;
    }

    private static async Task<(Guid TenantId, Guid ProductId, Guid VariantId, Guid UserId)> SeedChainAsync(CrmDbContext db)
    {
        await new GlobalTaxonomySeeder(db, NullLogger<GlobalTaxonomySeeder>.Instance).SeedAsync();
        var now = DateTimeOffset.UtcNow;
        var tenantId = Guid.NewGuid();
        var userId = Guid.NewGuid();

        db.Tenants.Add(new Tenant
        {
            Id = tenantId,
            Name = "v070 migration fixture",
            Slug = $"v070-{Guid.NewGuid():N}"[..20],
            IsActive = true,
            CreatedAt = now,
            UpdatedAt = now,
        });
        db.Users.Add(new User
        {
            Id = userId,
            TelegramUserId = 424242,
            CreatedAt = now,
            UpdatedAt = now,
        });

        var globalCategoryId = await db.GlobalCategories
            .Where(category => category.Slug == "other-products")
            .Select(category => category.Id)
            .SingleAsync();

        var product = new Product
        {
            TenantId = tenantId,
            GlobalCategoryId = globalCategoryId,
            Name = "v070 product",
            Price = 1m,
            Stock = 1,
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.Products.Add(product);
        await db.SaveChangesAsync();

        var variant = new ProductVariant
        {
            TenantId = tenantId,
            ProductId = product.Id,
            Label = "fixture variant",
            Price = 1m,
            Stock = 1,
            IsActive = true,
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.ProductVariants.Add(variant);
        await db.SaveChangesAsync();
        return (tenantId, product.Id, variant.Id, userId);
    }

    private static async Task<int> ToRegClassAsync(CrmDbContext db, string relation) =>
        await ScalarIntAsync(db, $"SELECT count(*) FROM pg_class WHERE relname = '{relation}' AND relname != '' AND relkind = 'r'");

    private static async Task<int> IndexCountAsync(CrmDbContext db, string indexName) =>
        await ScalarIntAsync(db, $"SELECT count(*) FROM pg_indexes WHERE indexname = '{indexName}'");

    private static async Task<string?> IndexDefinitionAsync(CrmDbContext db, string indexName)
    {
        await using var command = db.Database.GetDbConnection().CreateCommand();
        command.CommandText =
            $"SELECT indexdef FROM pg_indexes WHERE indexname = '{indexName}'";
        await db.Database.OpenConnectionAsync();
        var value = await command.ExecuteScalarAsync();
        return value is DBNull or null ? null : Convert.ToString(value, CultureInfo.InvariantCulture);
    }

    private static async Task<int> ScalarIntAsync(CrmDbContext db, string sql)
    {
        await using var command = db.Database.GetDbConnection().CreateCommand();
        command.CommandText = sql;
        await db.Database.OpenConnectionAsync();
        return Convert.ToInt32(await command.ExecuteScalarAsync(), CultureInfo.InvariantCulture);
    }

    private static async Task<(string ConnectionString, string DatabaseName)> CreateThrowawayDatabaseAsync()
    {
        var maintenance = new DbConnectionStringBuilder
        {
            ConnectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable),
        };

        var databaseName = $"crm_v070_mig_{Guid.NewGuid():N}"[..28];

        await using (var connection = new NpgsqlConnection(maintenance.ConnectionString))
        {
            await connection.OpenAsync();
            await using var command = new NpgsqlCommand($"CREATE DATABASE \"{databaseName}\"", connection);
            await command.ExecuteNonQueryAsync();
        }

        maintenance["Database"] = databaseName;
        return (maintenance.ConnectionString!, databaseName);
    }

    private static async Task DropDatabaseAsync(string databaseName)
    {
        var maintenance = new DbConnectionStringBuilder
        {
            ConnectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable),
        };

        await using var connection = new NpgsqlConnection(maintenance.ConnectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand(
            $"DROP DATABASE IF EXISTS \"{databaseName}\" WITH (FORCE)", connection);
        await command.ExecuteNonQueryAsync();
    }
}
