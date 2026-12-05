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
/// Wave 9 <c>20261205194058_AddProductCompareAtPrice</c>, proved on a throwaway PostgreSQL 16 database:
/// the migration is purely additive (nullable column, no default, no <c>UPDATE</c> back-fill), applying it
/// twice is a no-op, an already-existing product comes out with a <c>NULL</c> compare-at price, and the
/// <c>CK_Products_CompareAtPrice</c> check constraint refuses <c>CompareAtPrice &lt;= Price</c>.
/// </summary>
public sealed class Wave9CompareAtPriceMigrationTests
{
    private const string _previousMigration = "20261204103643_AddShippingMethodRequiresAddress";
    private const string _compareAtMigration = "20261205194058_AddProductCompareAtPrice";

    private readonly ITestOutputHelper _output;

    public Wave9CompareAtPriceMigrationTests(ITestOutputHelper output)
    {
        _output = output;
    }

    [PostgresFact]
    public async Task AddProductCompareAtPrice_IsAdditiveAndIdempotent_AndTheConstraintIsEnforced()
    {
        var baseConnectionString =
            Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable)!;
        var databaseName = $"crm_w9_migration_{Guid.NewGuid():N}";

        await CreateDatabaseAsync(baseConnectionString, databaseName).ConfigureAwait(false);

        try
        {
            var tenantId = Guid.NewGuid();
            var categoryId = Guid.NewGuid();
            var productId = Guid.NewGuid();

            var options = new DbContextOptionsBuilder<CrmDbContext>()
                .UseNpgsql(WithDatabase(baseConnectionString, databaseName))
                .Options;
            var tenantContext = new TenantContext();

            // 1. The schema as it was before this wave: no CompareAtPrice column exists.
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
                        ({tenantId}, {"w9-migration-shop"}, {"W9 migration shop"}, {"fa"}, {"IRT"}, true, now(), now())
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

            // 3. The migration SQL itself: one ADD COLUMN plus one ADD CONSTRAINT, and no UPDATE anywhere.
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                var migrator = db.GetService<IMigrator>();

                var script = migrator.GenerateScript(_previousMigration, _compareAtMigration);

                // The exact SQL is printed so a reviewer can read it without re-running the test.
                _output.WriteLine(script);

                Assert.Contains("ADD \"CompareAtPrice\"", script, StringComparison.Ordinal);
                Assert.Contains("CK_Products_CompareAtPrice", script, StringComparison.Ordinal);
                Assert.DoesNotContain("UPDATE ", script, StringComparison.OrdinalIgnoreCase);
                Assert.DoesNotContain("DEFAULT", script, StringComparison.OrdinalIgnoreCase);
            }

            // 4. Apply the migration to the populated schema, then apply it a second time (no-op).
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.GetService<IMigrator>().MigrateAsync(_compareAtMigration).ConfigureAwait(false);
            }

            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.GetService<IMigrator>().MigrateAsync().ConfigureAwait(false);
            }

            // 5. The pre-existing row survived untouched and carries a NULL compare-at price.
            tenantContext.SetTenant(tenantId);
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                var product = await db.Products
                    .SingleAsync(p => p.Id == productId)
                    .ConfigureAwait(false);

                Assert.Null(product.CompareAtPrice);
                Assert.Equal(100.00m, product.Price);
                Assert.Equal(3, product.Stock);

                // 6. The column is nullable, numeric(18,2), and has no default.
                var column = await db.Database
                    .SqlQueryRaw<string>("""
                        SELECT data_type || ':' || is_nullable || ':' || numeric_precision || ':' || numeric_scale
                               || ':' || coalesce(column_default, 'no-default') AS "Value"
                        FROM information_schema.columns
                        WHERE table_name = 'Products' AND column_name = 'CompareAtPrice'
                        """)
                    .SingleAsync()
                    .ConfigureAwait(false);

                Assert.Equal("numeric:YES:18:2:no-default", column);

                // 7. The check constraint exists with the documented shape.
                var definition = await db.Database
                    .SqlQueryRaw<string>("""
                        SELECT pg_get_constraintdef(oid) AS "Value"
                        FROM pg_constraint
                        WHERE conname = 'CK_Products_CompareAtPrice'
                        """)
                    .SingleAsync()
                    .ConfigureAwait(false);

                Assert.Contains("\"CompareAtPrice\"", definition, StringComparison.Ordinal);
                Assert.Contains("IS NULL", definition, StringComparison.Ordinal);
                Assert.Contains("\"Price\"", definition, StringComparison.Ordinal);

                // 8. The constraint refuses CompareAtPrice <= Price at the database level.
                var violation = await Assert.ThrowsAnyAsync<Exception>(() => db.Database.ExecuteSqlAsync($"""
                    UPDATE "Products" SET "CompareAtPrice" = "Price" WHERE "Id" = {productId}
                    """)).ConfigureAwait(false);

                var postgres = Assert.IsType<PostgresException>(violation);
                Assert.Equal(PostgresErrorCodes.CheckViolation, postgres.SqlState);

                // And a strictly greater value is accepted.
                await db.Database.ExecuteSqlAsync($"""
                    UPDATE "Products" SET "CompareAtPrice" = {140.00m} WHERE "Id" = {productId}
                    """).ConfigureAwait(false);

                var storedCompareAtPrice = await db.Database
                    .SqlQueryRaw<decimal?>("""
                        SELECT "CompareAtPrice" AS "Value" FROM "Products" WHERE "Id" = {0}
                        """, productId)
                    .SingleAsync()
                    .ConfigureAwait(false);

                Assert.Equal(140.00m, storedCompareAtPrice);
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
