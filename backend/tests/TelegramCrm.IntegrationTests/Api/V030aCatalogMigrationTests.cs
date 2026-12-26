using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;
using Xunit.Abstractions;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.3.0-a1 <c>20261207074813_AddCategoryHierarchyProductSpecSheetAndLowStockThreshold</c>, proved
/// on a throwaway PostgreSQL 16 database: the migration only adds columns/constraints/indexes with
/// defaults (no <c>UPDATE</c> back-fill), applying it is idempotent, an existing row comes out with
/// <c>LowStockThreshold = 5</c> and <c>SpecificationsJson = '[]'</c>, the partial unique index on
/// <c>(TenantId, Sku)</c> really exists and really refuses a duplicate, both new check constraints
/// bite, and <c>Down</c> removes everything it added without touching the data.
/// </summary>
public sealed class V030aCatalogMigrationTests
{
    private const string _previousMigration = "20261205194058_AddProductCompareAtPrice";
    private const string _catalogMigration = "20261207074813_AddCategoryHierarchyProductSpecSheetAndLowStockThreshold";

    private readonly ITestOutputHelper _output;

    public V030aCatalogMigrationTests(ITestOutputHelper output)
    {
        _output = output;
    }

    [PostgresFact]
    public async Task CatalogMigration_IsAdditiveAndIdempotent_AndItsConstraintsAreEnforced()
    {
        var baseConnectionString =
            Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable)!;
        var databaseName = $"crm_v030a_migration_{Guid.NewGuid():N}";

        await CreateDatabaseAsync(baseConnectionString, databaseName).ConfigureAwait(false);

        try
        {
            var tenantId = Guid.NewGuid();
            var otherTenantId = Guid.NewGuid();
            var categoryId = Guid.NewGuid();
            var productId = Guid.NewGuid();

            var options = new DbContextOptionsBuilder<CrmDbContext>()
                .UseNpgsql(WithDatabase(baseConnectionString, databaseName))
                .Options;
            var tenantContext = new TenantContext();

            // 1. The schema as it was before this wave.
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.GetService<IMigrator>().MigrateAsync(_previousMigration).ConfigureAwait(false);
            }

            // 2. A tenant, a category and a product written the way the old code wrote them.
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.Database.ExecuteSqlAsync($"""
                    INSERT INTO "Tenants"
                        ("Id", "Slug", "Name", "DefaultLanguage", "Currency", "IsActive", "CreatedAt", "UpdatedAt")
                    VALUES
                        ({tenantId}, {"v030a-migration-shop"}, {"V030a migration shop"}, {"fa"}, {"IRT"}, true, now(), now()),
                        ({otherTenantId}, {"v030a-migration-other"}, {"V030a other shop"}, {"fa"}, {"IRT"}, true, now(), now())
                    """).ConfigureAwait(false);

                await db.Database.ExecuteSqlAsync($"""
                    INSERT INTO "Categories"
                        ("Id", "TenantId", "Name", "Slug", "SortOrder", "IsActive", "CreatedAt", "UpdatedAt")
                    VALUES
                        ({categoryId}, {tenantId}, {"Kitchen"}, {"kitchen"}, 0, true, now(), now())
                    """).ConfigureAwait(false);

                await db.Database.ExecuteSqlAsync($"""
                    INSERT INTO "Products"
                        ("Id", "TenantId", "CategoryId", "Name", "Price", "Stock", "IsActive", "CreatedAt", "UpdatedAt")
                    VALUES
                        ({productId}, {tenantId}, {categoryId}, {"Legacy kettle"}, {100.00m}, 3, true, now(), now())
                    """).ConfigureAwait(false);
            }

            // 3. The script itself: additive columns with defaults, one partial unique index, two check
            //    constraints and a self-referencing FK — and no UPDATE back-fill anywhere.
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                var script = db.GetService<IMigrator>().GenerateScript(_previousMigration, _catalogMigration);
                _output.WriteLine(script);

                Assert.Contains("ADD \"LowStockThreshold\"", script, StringComparison.Ordinal);
                Assert.Contains("ADD \"ParentCategoryId\"", script, StringComparison.Ordinal);
                Assert.Contains("ADD \"Sku\"", script, StringComparison.Ordinal);
                Assert.Contains("ADD \"CostPrice\"", script, StringComparison.Ordinal);
                Assert.Contains("ADD \"SpecificationsJson\"", script, StringComparison.Ordinal);
                Assert.Contains("UX_Products_Sku", script, StringComparison.Ordinal);
                Assert.Contains("CK_Products_CostPrice", script, StringComparison.Ordinal);
                Assert.Contains("CK_Tenants_LowStockThreshold", script, StringComparison.Ordinal);
                Assert.Contains("FK_Categories_Categories_ParentCategoryId", script, StringComparison.Ordinal);
                Assert.DoesNotContain("UPDATE ", script, StringComparison.OrdinalIgnoreCase);
            }

            // 4. Apply the migration, then run migrations again: the second run must be a clean no-op.
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.GetService<IMigrator>().MigrateAsync(_catalogMigration).ConfigureAwait(false);
            }

            int appliedAfterFirstRun;

            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.GetService<IMigrator>().MigrateAsync(_catalogMigration).ConfigureAwait(false);
                appliedAfterFirstRun = (await db.Database.GetAppliedMigrationsAsync().ConfigureAwait(false)).Count();
            }

            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.GetService<IMigrator>().MigrateAsync(_catalogMigration).ConfigureAwait(false);
                var appliedAfterSecondRun =
                    (await db.Database.GetAppliedMigrationsAsync().ConfigureAwait(false)).Count();

                Assert.Equal(appliedAfterFirstRun, appliedAfterSecondRun);
            }

            // 5. The pre-existing row survived untouched and picked up both defaults.
            tenantContext.SetTenant(tenantId);
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                var productSummary = await db.Database
                    .SqlQueryRaw<string>("""
                        SELECT "Price"::text || ':' || "Stock"::text || ':' || coalesce("Sku", 'null') || ':' || coalesce("CostPrice"::text, 'null') AS "Value"
                        FROM "Products" WHERE "Id" = {0}
                        """, productId)
                    .SingleAsync()
                    .ConfigureAwait(false);
                Assert.Equal("100.00:3:null:null", productSummary);
                var legacySpecifications = await db.Database
                    .SqlQueryRaw<string>("""
                        SELECT "SpecificationsJson"::text AS "Value"
                        FROM "Products" WHERE "Id" = {0}
                        """, productId)
                    .SingleAsync()
                    .ConfigureAwait(false);
                Assert.Equal("[]", legacySpecifications);

                Assert.Equal(5, await db.Database
                    .SqlQueryRaw<int>("""SELECT "LowStockThreshold" AS "Value" FROM "Tenants" WHERE "Id" = {0}""", tenantId)
                    .SingleAsync()
                    .ConfigureAwait(false));

                // 6. SpecificationsJson is a NOT NULL jsonb column with a '[]' default.
                var column = await db.Database
                    .SqlQueryRaw<string>("""
                        SELECT data_type || ':' || is_nullable || ':' || coalesce(column_default, 'no-default') AS "Value"
                        FROM information_schema.columns
                        WHERE table_name = 'Products' AND column_name = 'SpecificationsJson'
                        """)
                    .SingleAsync()
                    .ConfigureAwait(false);
                Assert.Equal("jsonb:NO:'[]'::jsonb", column);

                // 7. LowStockThreshold is NOT NULL with a 5 default.
                var thresholdColumn = await db.Database
                    .SqlQueryRaw<string>("""
                        SELECT data_type || ':' || is_nullable || ':' || coalesce(column_default, 'no-default') AS "Value"
                        FROM information_schema.columns
                        WHERE table_name = 'Tenants' AND column_name = 'LowStockThreshold'
                        """)
                    .SingleAsync()
                    .ConfigureAwait(false);
                Assert.Equal("integer:NO:5", thresholdColumn);

                // 8. The partial unique index exists, is unique, and is filtered.
                var indexDefinition = await db.Database
                    .SqlQueryRaw<string>("""
                        SELECT indexdef AS "Value" FROM pg_indexes
                        WHERE schemaname = current_schema() AND indexname = 'UX_Products_Sku'
                        """)
                    .SingleAsync()
                    .ConfigureAwait(false);

                _output.WriteLine(indexDefinition);
                Assert.Contains("UNIQUE INDEX", indexDefinition, StringComparison.OrdinalIgnoreCase);
                Assert.Contains("\"TenantId\"", indexDefinition, StringComparison.Ordinal);
                Assert.Contains("\"Sku\"", indexDefinition, StringComparison.Ordinal);
                Assert.Contains("IS NOT NULL", indexDefinition, StringComparison.OrdinalIgnoreCase);

                // 9. The partial index refuses a duplicate SKU inside one shop...
                await db.Database.ExecuteSqlAsync($"""
                    UPDATE "Products" SET "Sku" = {"SKU-DUP"} WHERE "Id" = {productId}
                    """).ConfigureAwait(false);

                var duplicate = await Assert.ThrowsAnyAsync<Exception>(() => db.Database.ExecuteSqlAsync($"""
                    INSERT INTO "Products"
                        ("Id", "TenantId", "CategoryId", "Name", "Price", "Stock", "IsActive", "Sku", "CreatedAt", "UpdatedAt")
                    VALUES
                        ({Guid.NewGuid()}, {tenantId}, {categoryId}, {"Duplicate SKU"}, {10.00m}, 1, true, {"SKU-DUP"}, now(), now())
                    """)).ConfigureAwait(false);
                Assert.Equal(PostgresErrorCodes.UniqueViolation, Assert.IsType<PostgresException>(duplicate).SqlState);

                // ... allows the same SKU in another shop ...
                await db.Database.ExecuteSqlAsync($"""
                    INSERT INTO "Products"
                        ("Id", "TenantId", "CategoryId", "Name", "Price", "Stock", "IsActive", "Sku", "CreatedAt", "UpdatedAt")
                    VALUES
                        ({Guid.NewGuid()}, {otherTenantId}, {categoryId}, {"Other shop SKU"}, {10.00m}, 1, true, {"SKU-DUP"}, now(), now())
                    """).ConfigureAwait(false);

                // ... and allows any number of SKU-less products in one shop.
                await db.Database.ExecuteSqlAsync($"""
                    INSERT INTO "Products"
                        ("Id", "TenantId", "CategoryId", "Name", "Price", "Stock", "IsActive", "CreatedAt", "UpdatedAt")
                    VALUES
                        ({Guid.NewGuid()}, {tenantId}, {categoryId}, {"No SKU A"}, {10.00m}, 1, true, now(), now()),
                        ({Guid.NewGuid()}, {tenantId}, {categoryId}, {"No SKU B"}, {10.00m}, 1, true, now(), now())
                    """).ConfigureAwait(false);

                // 10. Both check constraints bite.
                var negativeCost = await Assert.ThrowsAnyAsync<Exception>(() => db.Database.ExecuteSqlAsync($"""
                    UPDATE "Products" SET "CostPrice" = {-1.00m} WHERE "Id" = {productId}
                    """)).ConfigureAwait(false);
                Assert.Equal(
                    PostgresErrorCodes.CheckViolation,
                    Assert.IsType<PostgresException>(negativeCost).SqlState);

                var thresholdOverflow = await Assert.ThrowsAnyAsync<Exception>(() => db.Database.ExecuteSqlAsync($"""
                    UPDATE "Tenants" SET "LowStockThreshold" = 1000 WHERE "Id" = {tenantId}
                    """)).ConfigureAwait(false);
                Assert.Equal(
                    PostgresErrorCodes.CheckViolation,
                    Assert.IsType<PostgresException>(thresholdOverflow).SqlState);
            }

            // 11. Down removes exactly what Up added and leaves the data in place.
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.GetService<IMigrator>().MigrateAsync(_previousMigration).ConfigureAwait(false);
            }

            await using (var db = new CrmDbContext(options, tenantContext))
            {
                var remainingColumns = await db.Database
                    .SqlQueryRaw<int>("""
                        SELECT count(*)::int AS "Value" FROM information_schema.columns
                        WHERE table_name IN ('Products', 'Categories', 'Tenants')
                          AND column_name IN ('Sku', 'CostPrice', 'SpecificationsJson', 'ParentCategoryId', 'LowStockThreshold')
                        """)
                    .SingleAsync()
                    .ConfigureAwait(false);
                Assert.Equal(0, remainingColumns);

                var remainingProducts = await db.Database
                    .SqlQueryRaw<int>("""SELECT count(*)::int AS "Value" FROM "Products" WHERE "Id" = {0}""", productId)
                    .SingleAsync()
                    .ConfigureAwait(false);
                Assert.Equal(1, remainingProducts);
            }
        }
        finally
        {
            await DropDatabaseAsync(baseConnectionString, databaseName).ConfigureAwait(false);
        }
    }

    private static string WithDatabase(string connectionString, string databaseName)
    {
        var builder = new DbConnectionStringBuilder { ConnectionString = connectionString };
        builder["Database"] = databaseName;
        return builder.ConnectionString;
    }

    private static async Task CreateDatabaseAsync(string connectionString, string databaseName)
    {
        var builder = new DbConnectionStringBuilder { ConnectionString = connectionString };
        builder["Database"] = "postgres";

        await using var connection = new NpgsqlConnection(builder.ConnectionString);
        await connection.OpenAsync().ConfigureAwait(false);

        await using var command = connection.CreateCommand();
        command.CommandText = $"CREATE DATABASE \"{databaseName}\"";
        await command.ExecuteNonQueryAsync().ConfigureAwait(false);
    }

    private static async Task DropDatabaseAsync(string connectionString, string databaseName)
    {
        var builder = new DbConnectionStringBuilder { ConnectionString = connectionString };
        builder["Database"] = "postgres";

        await using var connection = new NpgsqlConnection(builder.ConnectionString);
        await connection.OpenAsync().ConfigureAwait(false);

        await using (var terminate = connection.CreateCommand())
        {
            terminate.CommandText =
                "SELECT pg_terminate_backend(pid) FROM pg_stat_activity " +
                $"WHERE datname = '{databaseName}' AND pid <> pg_backend_pid()";
            await terminate.ExecuteNonQueryAsync().ConfigureAwait(false);
        }

        await using var drop = connection.CreateCommand();
        drop.CommandText = $"DROP DATABASE IF EXISTS \"{databaseName}\"";
        await drop.ExecuteNonQueryAsync().ConfigureAwait(false);
    }
}
