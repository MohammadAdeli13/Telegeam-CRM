using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using TelegramCrm.Application.Common;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// W4-2 migration semantics, proved on a throwaway PostgreSQL database rather than on the migration source:
/// a shipping method that exists <em>before</em> the column is added must come out of
/// <c>20261204103643_AddShippingMethodRequiresAddress</c> with <c>RequiresAddress = true</c>. That is exactly
/// what <c>ADD COLUMN ... NOT NULL DEFAULT true</c> does for existing rows — no <c>UPDATE</c> back-fill.
/// </summary>
public sealed class ShippingMethodRequiresAddressMigrationTests
{
    private const string _previousMigration = "20261203183740_AddShopShowStockCount";
    private const string _requiresAddressMigration = "20261204103643_AddShippingMethodRequiresAddress";

    [PostgresFact]
    public async Task PreExistingShippingMethod_GetsRequiresAddressTrue_WhenTheColumnIsAdded()
    {
        var baseConnectionString =
            Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable)!;
        var databaseName = $"crm_w4_migration_{Guid.NewGuid():N}";

        await CreateDatabaseAsync(baseConnectionString, databaseName).ConfigureAwait(false);

        try
        {
            var tenantId = Guid.NewGuid();
            var methodId = Guid.NewGuid();
            var options = new DbContextOptionsBuilder<CrmDbContext>()
                .UseNpgsql(WithDatabase(baseConnectionString, databaseName))
                .Options;
            var tenantContext = new TenantContext();

            // 1. The schema as it was before this wave: no RequiresAddress column exists.
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.GetService<IMigrator>().MigrateAsync(_previousMigration).ConfigureAwait(false);
            }

            // 2. A tenant and a delivery method written the way the old code wrote them.
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.Database.ExecuteSqlAsync($"""
                    INSERT INTO "Tenants"
                        ("Id", "Slug", "Name", "DefaultLanguage", "Currency", "IsActive", "CreatedAt", "UpdatedAt")
                    VALUES
                        ({tenantId}, {"w4-migration-shop"}, {"W4 migration shop"}, {"fa"}, {"IRT"}, true, now(), now())
                    """).ConfigureAwait(false);

                await db.Database.ExecuteSqlAsync($"""
                    INSERT INTO "ShippingMethods"
                        ("Id", "TenantId", "Name", "Description", "Price", "FreeAboveAmount", "IsPayAtDestination",
                         "EstimatedDaysText", "SortOrder", "IsActive", "CreatedAt", "UpdatedAt")
                    VALUES
                        ({methodId}, {tenantId}, {"پست پیشتاز"}, NULL, {50000m}, NULL, false,
                         NULL, 0, true, now(), now())
                    """).ConfigureAwait(false);
            }

            // 3. Apply this wave's migration to that populated schema.
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.GetService<IMigrator>().MigrateAsync(_requiresAddressMigration).ConfigureAwait(false);
            }

            // 4. The pre-existing row is physical, not `false` and not null.
            tenantContext.SetTenant(tenantId);
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                var method = await db.ShippingMethods
                    .SingleAsync(m => m.Id == methodId)
                    .ConfigureAwait(false);

                Assert.True(method.RequiresAddress);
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

        await using var connection = new Npgsql.NpgsqlConnection(builder.ConnectionString);
        await connection.OpenAsync().ConfigureAwait(false);

        await using var command = connection.CreateCommand();
        command.CommandText = $"CREATE DATABASE \"{databaseName}\"";
        await command.ExecuteNonQueryAsync().ConfigureAwait(false);
    }

    private static async Task DropDatabaseAsync(string connectionString, string databaseName)
    {
        var builder = new DbConnectionStringBuilder { ConnectionString = connectionString };
        builder["Database"] = "postgres";

        await using var connection = new Npgsql.NpgsqlConnection(builder.ConnectionString);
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
