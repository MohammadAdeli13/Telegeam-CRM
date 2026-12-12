using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Features;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.5.0 item 1: the <c>DefaultFeatureFlagsOn</c> migration — the column default becomes the all-on object, every
/// existing row is backfilled by a jsonb <em>merge</em> (so a key this build does not know survives), the migration
/// is safe to apply twice, and <c>Down</c> restores the pre-wave default while leaving rows alone.
/// </summary>
/// <remarks>
/// Run against a real PostgreSQL 16 database migrated to the previous migration first: the jsonb merge, its
/// idempotency guard (<c>IS DISTINCT FROM</c>) and the non-object branch are SQL semantics, not EF behaviour, so a
/// unit test with an in-memory provider would prove nothing.
/// </remarks>
public sealed class V050aFeatureFlagsMigrationTests
{
    private const string _previous = "20261212123000_AddV040OrdersCarrierExpressionIndex";
    private const string _migration = "20261212164306_DefaultFeatureFlagsOn";

    [PostgresFact]
    public async Task Migration_SeedsAllOn_BackfillsByMerge_ReappliesAsANoOp_AndDownKeepsRows()
    {
        var connectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable)!;
        var name = $"crm_v050_flags_migration_{Guid.NewGuid():N}";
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
            var tenantContext = new TenantContext();
            var plainId = Guid.NewGuid();
            var customId = Guid.NewGuid();
            tenantContext.SetTenant(plainId);
            await using var db = new CrmDbContext(options, tenantContext);
            var migrator = db.GetService<IMigrator>();

            await migrator.MigrateAsync(_previous);
            Assert.DoesNotContain(_migration, await db.Database.GetAppliedMigrationsAsync());

            // Two pre-wave shops: one on the old "{}" seed, one carrying a merchant-set value and a key this build
            // has never heard of (the "future flag" the merge must not drop).
            var customFlags = """{"orders.bulkAtomic": false, "legacy.experiment": true}""";
            await db.Database.ExecuteSqlAsync($"""
                INSERT INTO "Tenants" ("Id", "Slug", "Name", "DefaultLanguage", "Currency", "IsActive", "CreatedAt", "UpdatedAt")
                VALUES ({plainId}, 'v050-plain', 'Plain shop', 'fa', 'IRT', true, now(), now()),
                       ({customId}, 'v050-custom', 'Custom shop', 'fa', 'IRT', true, now(), now());
                UPDATE "Tenants" SET "FeatureFlags" = {customFlags}::jsonb
                WHERE "Id" = {customId};
                """);

            Assert.Equal("{}", await ScalarAsync(db, """
                SELECT "FeatureFlags"::text AS "Value" FROM "Tenants" WHERE "Id" = {0}
                """, plainId));

            await migrator.MigrateAsync(_migration);
            Assert.Contains(_migration, await db.Database.GetAppliedMigrationsAsync());
            Assert.False(db.Database.HasPendingModelChanges());

            // 1) The default seed: a tenant inserted without the column now comes up all-on.
            var freshId = Guid.NewGuid();
            await db.Database.ExecuteSqlAsync($"""
                INSERT INTO "Tenants" ("Id", "Slug", "Name", "DefaultLanguage", "Currency", "IsActive", "CreatedAt", "UpdatedAt")
                VALUES ({freshId}, 'v050-fresh', 'Fresh shop', 'fa', 'IRT', true, now(), now());
                """);
            var fresh = TenantFeatureFlags.FromJson(await ScalarAsync(db, """
                SELECT "FeatureFlags"::text AS "Value" FROM "Tenants" WHERE "Id" = {0}
                """, freshId));
            Assert.All(FeatureFlagKeys.All, key => Assert.True(fresh.IsEnabled(key), $"fresh default '{key}' must be on"));

            // 2) The backfill switched the old "{}" row on, and did not touch any other row.
            Assert.Equal(3, await CountAsync(db, """SELECT count(*)::int AS "Value" FROM "Tenants" WHERE "Slug" LIKE 'v050-%'"""));
            var plain = TenantFeatureFlags.FromJson(await ScalarAsync(db, """
                SELECT "FeatureFlags"::text AS "Value" FROM "Tenants" WHERE "Id" = {0}
                """, plainId));
            Assert.All(FeatureFlagKeys.All, key => Assert.True(plain.IsEnabled(key), $"backfilled flag '{key}' must be on"));

            // 3) The merge kept the unknown key while setting the six known ones true.
            Assert.Equal("true", await ScalarAsync(db, """
                SELECT "FeatureFlags" ->> 'legacy.experiment' AS "Value" FROM "Tenants" WHERE "Id" = {0}
                """, customId));
            var custom = TenantFeatureFlags.FromJson(await ScalarAsync(db, """
                SELECT "FeatureFlags"::text AS "Value" FROM "Tenants" WHERE "Id" = {0}
                """, customId));
            Assert.All(FeatureFlagKeys.All, key => Assert.True(custom.IsEnabled(key), $"merged flag '{key}' must be on"));

            // 4) EF history makes a second application a no-op, and the merge guard means it rewrites nothing.
            var before = await ScalarAsync(db, """
                SELECT string_agg("Id"::text || '=' || "FeatureFlags"::text, ',' ORDER BY "Slug") AS "Value" FROM "Tenants"
                """);
            await migrator.MigrateAsync(_migration);
            Assert.Equal(before, await ScalarAsync(db, """
                SELECT string_agg("Id"::text || '=' || "FeatureFlags"::text, ',' ORDER BY "Slug") AS "Value" FROM "Tenants"
                """));
            Assert.Equal(3, await CountAsync(db, """SELECT count(*)::int AS "Value" FROM "Tenants" """));

            // 5) Down restores the pre-wave default and deliberately leaves the rows all-on (no shop is switched
            //    off mid-flight, and the pre-wave per-key values are not recoverable anyway).
            await migrator.MigrateAsync(_previous);
            Assert.DoesNotContain(_migration, await db.Database.GetAppliedMigrationsAsync());
            var afterDown = Guid.NewGuid();
            await db.Database.ExecuteSqlAsync($"""
                INSERT INTO "Tenants" ("Id", "Slug", "Name", "DefaultLanguage", "Currency", "IsActive", "CreatedAt", "UpdatedAt")
                VALUES ({afterDown}, 'v050-after-down', 'After down', 'fa', 'IRT', true, now(), now());
                """);
            Assert.Equal("{}", await ScalarAsync(db, """
                SELECT "FeatureFlags"::text AS "Value" FROM "Tenants" WHERE "Id" = {0}
                """, afterDown));
            var kept = TenantFeatureFlags.FromJson(await ScalarAsync(db, """
                SELECT "FeatureFlags"::text AS "Value" FROM "Tenants" WHERE "Id" = {0}
                """, plainId));
            Assert.All(FeatureFlagKeys.All, key => Assert.True(kept.IsEnabled(key), "Down must not switch a shop off"));

            // 6) Up again on a database that already holds all-on rows: still converges, still no duplicates.
            await migrator.MigrateAsync(_migration);
            Assert.Equal(4, await CountAsync(db, """SELECT count(*)::int AS "Value" FROM "Tenants" WHERE "Slug" LIKE 'v050-%'"""));
            Assert.Equal("true", await ScalarAsync(db, """
                SELECT "FeatureFlags" ->> 'legacy.experiment' AS "Value" FROM "Tenants" WHERE "Id" = {0}
                """, customId));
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
