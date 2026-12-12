using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.4.0 lane B1 (contract §2.7): the <c>AddV040FeatureFlagsIdempotencyAndOrderFilterIndexes</c> migration —
/// additive-only on a database that already holds a shop, a customer and an order, idempotent re-apply, and a
/// <c>Down</c> that removes exactly the new objects and nothing else.
/// </summary>
/// <remarks>
/// The upgrade path is exercised on a real PostgreSQL 16 database migrated to the previous migration first, so a
/// destructive <c>AddColumn</c> (drop/recreate), a table rebuild or a lost row would fail here rather than in
/// production.
/// </remarks>
public sealed class V040b1MigrationTests
{
    private const string _previous = "20261211094646_AddAllowPublicWebCatalog";
    private const string _migration = "20261211185123_AddV040FeatureFlagsIdempotencyAndOrderFilterIndexes";

    [PostgresFact]
    public async Task Migration_IsAdditive_ReappliesAsANoOp_AndDownRemovesOnlyTheNewObjects()
    {
        var connectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable)!;
        var name = $"crm_v040_migration_{Guid.NewGuid():N}";
        var maintenance = new NpgsqlConnectionStringBuilder(connectionString) { Database = "postgres" };
        await using var admin = new NpgsqlConnection(maintenance.ConnectionString);
        await admin.OpenAsync();
        await using (var create = new NpgsqlCommand($"CREATE DATABASE \"{name}\"", admin))
        {
            await create.ExecuteNonQueryAsync();
        }

        try
        {
            var options = new DbContextOptionsBuilder<CrmDbContext>().UseNpgsql(
                new NpgsqlConnectionStringBuilder(connectionString) { Database = name }.ConnectionString).Options;
            var tenant = new TenantContext();
            var tenantId = Guid.NewGuid();
            var customerId = Guid.NewGuid();
            var orderId = Guid.NewGuid();
            tenant.SetTenant(tenantId);
            await using var db = new CrmDbContext(options, tenant);
            var migrator = db.GetService<IMigrator>();

            await migrator.MigrateAsync(_previous);
            Assert.DoesNotContain(_migration, await db.Database.GetAppliedMigrationsAsync());

            // Real rows in the pre-v0.4.0 shape: the upgrade must preserve them, not recreate the tables.
            await db.Database.ExecuteSqlAsync($"""
                INSERT INTO "Tenants" ("Id", "Slug", "Name", "DefaultLanguage", "Currency", "IsActive", "CreatedAt", "UpdatedAt")
                VALUES ({tenantId}, 'v040-migration', 'Existing shop', 'fa', 'IRT', true, now(), now());
                INSERT INTO "Customers" ("Id", "TenantId", "TelegramUserId", "DisplayName", "CreatedAt", "UpdatedAt")
                VALUES ({customerId}, {tenantId}, 998877, 'Existing customer', now(), now());
                INSERT INTO "Orders" ("Id", "TenantId", "CustomerId", "OrderNumber", "Status", "TotalAmount",
                                       "Currency", "TrackingCode", "PlacedAt", "CreatedAt", "UpdatedAt")
                VALUES ({orderId}, {tenantId}, {customerId}, 9001, 'Pending', 250000, 'IRT', 'TRK-OLD', now(), now(), now());
                """);

            await migrator.MigrateAsync(_migration);
            var applied = (await db.Database.GetAppliedMigrationsAsync()).ToArray();
            Assert.Contains(_migration, applied);
            Assert.False(db.Database.HasPendingModelChanges());

            Assert.Equal(1, await CountAsync(db, """
                SELECT count(*)::int AS "Value" FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name = 'IdempotencyRecords'
                """));
            Assert.Equal("jsonb:NO:'{}'::jsonb", await ScalarAsync(db, """
                SELECT data_type || ':' || is_nullable || ':' || column_default AS "Value"
                FROM information_schema.columns
                WHERE table_name = 'Tenants' AND column_name = 'FeatureFlags'
                """));
            Assert.Equal(3, await CountAsync(db, """
                SELECT count(*)::int AS "Value" FROM pg_indexes
                WHERE schemaname = 'public'
                  AND indexname IN ('IX_Orders_TenantId_CarrierName',
                                    'IX_Orders_TenantId_PaymentMethod',
                                    'IX_Orders_TenantId_TrackingCode')
                """));

            // The pre-existing rows survived, and the new flag column was back-filled with «everything off».
            Assert.Equal("v040-migration|{}", await ScalarAsync(db, """
                SELECT "Slug" || '|' || "FeatureFlags"::text AS "Value" FROM "Tenants" WHERE "Id" = {0}
                """, tenantId));
            Assert.Equal("9001|Pending|TRK-OLD", await ScalarAsync(db, """
                SELECT "OrderNumber" || '|' || "Status" || '|' || "TrackingCode" AS "Value"
                FROM "Orders" WHERE "Id" = {0}
                """, orderId));

            // EF history makes a second application a no-op.
            await migrator.MigrateAsync(_migration);
            Assert.Equal(applied, await db.Database.GetAppliedMigrationsAsync());

            // Down removes only the new objects; the business rows are untouched.
            await migrator.MigrateAsync(_previous);
            Assert.DoesNotContain(_migration, await db.Database.GetAppliedMigrationsAsync());
            Assert.Equal(0, await CountAsync(db, """
                SELECT count(*)::int AS "Value" FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name = 'IdempotencyRecords'
                """));
            Assert.Equal(0, await CountAsync(db, """
                SELECT count(*)::int AS "Value" FROM information_schema.columns
                WHERE table_name = 'Tenants' AND column_name = 'FeatureFlags'
                """));
            Assert.Equal(0, await CountAsync(db, """
                SELECT count(*)::int AS "Value" FROM pg_indexes
                WHERE schemaname = 'public' AND indexname = 'IX_Orders_TenantId_TrackingCode'
                """));
            Assert.Equal("v040-migration|9001|TRK-OLD", await ScalarAsync(db, """
                SELECT t."Slug" || '|' || o."OrderNumber" || '|' || o."TrackingCode" AS "Value"
                FROM "Tenants" t JOIN "Orders" o ON o."TenantId" = t."Id"
                WHERE t."Id" = {0}
                """, tenantId));

            // …and re-applying leaves the same single order, with no duplicate or lost rows.
            await migrator.MigrateAsync(_migration);
            Assert.Equal(1, await CountAsync(db, """
                SELECT count(*)::int AS "Value" FROM "Orders" WHERE "TenantId" = {0}
                """, tenantId));
            Assert.Equal("9001|TRK-OLD", await ScalarAsync(db, """
                SELECT "OrderNumber" || '|' || "TrackingCode" AS "Value" FROM "Orders" WHERE "Id" = {0}
                """, orderId));
        }
        finally
        {
            await using var drop = new NpgsqlCommand($"DROP DATABASE \"{name}\" WITH (FORCE)", admin);
            await drop.ExecuteNonQueryAsync();
        }
    }

    private static Task<int> CountAsync(CrmDbContext db, string sql, params object[] args) =>
        db.Database.SqlQueryRaw<int>(sql, args).SingleAsync();

    private static Task<string> ScalarAsync(CrmDbContext db, string sql, params object[] args) =>
        db.Database.SqlQueryRaw<string>(sql, args).SingleAsync();
}
