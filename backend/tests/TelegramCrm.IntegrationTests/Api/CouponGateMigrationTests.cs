using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// Contract v0.3.0-c §2.5 — the coupon tag/discounted-gate migration must be idempotent on PostgreSQL 16 and
/// must give every pre-existing row the legacy behaviour without a data backfill.
/// </summary>
public sealed class CouponGateMigrationTests
{
    [PostgresFact]
    public async Task Migration_AppliesTwice_AsNoOp_AndNewBooleanDefaultsToTrue()
    {
        var baseConnectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable)!;
        var databaseName = $"b2_mig_{Guid.NewGuid():N}";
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
            }

            await using (var db = new CrmDbContext(options, tenantContext))
            {
                var column = await db.Database.SqlQueryRaw<string>("""
                    SELECT column_default || '|' || is_nullable AS "Value" FROM information_schema.columns
                    WHERE table_name = 'Coupons' AND column_name = 'AllowOnDiscountedProducts'
                    """).SingleAsync();
                Assert.Equal("true|NO", column);

                var foreignKey = await db.Database.SqlQueryRaw<string>("""
                    SELECT confdeltype::text AS "Value" FROM pg_constraint
                    WHERE conname = 'FK_Coupons_Tags_ApplicableTagId'
                    """).SingleAsync();
                Assert.Equal("n", foreignKey); // 'n' = ON DELETE SET NULL

                var indexes = await db.Database.SqlQueryRaw<int>("""
                    SELECT count(*)::int AS "Value" FROM pg_indexes
                    WHERE tablename = 'Coupons' AND indexname IN ('IX_Coupons_TenantId_ApplicableTagId', 'IX_Coupons_ApplicableTagId')
                    """).SingleAsync();
                Assert.Equal(2, indexes);

                // A row written the way a pre-v0.3.0-c insert would (new column omitted) gets TRUE from the
                // column default alone — the ALTER TABLE carried DEFAULT TRUE and needed no UPDATE backfill.
                var couponId = Guid.NewGuid();
                var tenantId = Guid.NewGuid();
                await db.Database.ExecuteSqlRawAsync("""
                    INSERT INTO "Coupons" ("Id", "TenantId", "Code", "Type", "Value", "UsedCount", "IsActive", "CreatedAt", "UpdatedAt")
                    VALUES ({0}, {1}, 'LEGACY', 'Fixed', 5, 0, true, now(), now())
                    """, couponId, tenantId);

                var legacy = await db.Database
                    .SqlQueryRaw<bool>("""SELECT "AllowOnDiscountedProducts" AS "Value" FROM "Coupons" WHERE "Id" = {0}""", couponId)
                    .SingleAsync();
                Assert.True(legacy);

                var tagIsNull = await db.Database
                    .SqlQueryRaw<bool>("""SELECT "ApplicableTagId" IS NULL AS "Value" FROM "Coupons" WHERE "Id" = {0}""", couponId)
                    .SingleAsync();
                Assert.True(tagIsNull);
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
