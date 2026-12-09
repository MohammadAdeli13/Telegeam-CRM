using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

public sealed class CouponMigrationIdempotencyTests
{
    [PostgresFact]
    public async Task AddCoupons_MigratesTwiceAndCreatesExpectedDefaultsIndexesAndChecks()
    {
        var baseConnectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable)!;
        var databaseName = $"b4_mig_{Guid.NewGuid():N}";
        await CreateDatabaseAsync(baseConnectionString, databaseName);

        try
        {
            var options = new DbContextOptionsBuilder<CrmDbContext>()
                .UseNpgsql(WithDatabase(baseConnectionString, databaseName))
                .Options;
            var tenantContext = new TenantContext();
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.Database.MigrateAsync();
                var appliedBeforeSecondRun = (await db.Database.GetAppliedMigrationsAsync()).Count();
                await db.GetService<IMigrator>().MigrateAsync();
                Assert.Equal(appliedBeforeSecondRun, (await db.Database.GetAppliedMigrationsAsync()).Count());
            }

            await using (var db = new CrmDbContext(options, tenantContext))
            {
                var activeDefault = await db.Database.SqlQueryRaw<string>("""
                    SELECT column_default AS "Value" FROM information_schema.columns
                    WHERE table_name = 'Coupons' AND column_name = 'IsActive'
                    """).SingleAsync();
                Assert.Equal("true", activeDefault);

                var uniqueIndexCount = await db.Database.SqlQueryRaw<int>("""
                    SELECT count(*)::int AS "Value" FROM pg_indexes
                    WHERE tablename = 'Coupons' AND indexname = 'UX_Coupons_TenantId_Code' AND indexdef LIKE '%UNIQUE%'
                    """).SingleAsync();
                Assert.Equal(1, uniqueIndexCount);

                var constraintCount = await db.Database.SqlQueryRaw<int>("""
                    SELECT count(*)::int AS "Value" FROM pg_constraint
                    WHERE conname IN ('CK_Coupons_MaxDiscountAmount', 'CK_Coupons_MinOrderAmount', 'CK_Coupons_Type',
                        'CK_Coupons_UsageLimit', 'CK_Coupons_UsedCount', 'CK_Coupons_Value', 'CK_Coupons_Window',
                        'CK_Orders_CouponDiscountAmount')
                    """).SingleAsync();
                Assert.Equal(8, constraintCount);

                var duplicateObjectCount = await db.Database.SqlQueryRaw<int>("""
                    SELECT count(*)::int AS "Value" FROM pg_class
                    WHERE relname IN ('Coupons', 'UX_Coupons_TenantId_Code')
                    """).SingleAsync();
                Assert.Equal(2, duplicateObjectCount);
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
            terminate.CommandText = "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = @database AND pid <> pg_backend_pid()";
            terminate.Parameters.AddWithValue("database", databaseName);
            await terminate.ExecuteNonQueryAsync();
        }
        await using var drop = connection.CreateCommand();
        drop.CommandText = $"DROP DATABASE IF EXISTS \"{databaseName}\"";
        await drop.ExecuteNonQueryAsync();
    }
}
