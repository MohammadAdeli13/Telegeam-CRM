using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// ADR-0017 D7: <c>AddV040ChannelIngestion</c> is additive — it creates the three channel-ingestion tables on
/// a database upgraded from the B1 migration, keeps existing tenants/products intact, applies twice as a
/// history no-op, and its Down removes only the objects it created.
/// </summary>
public sealed class V040b2ChannelIngestionMigrationTests
{
    private const string _previous = "20261211185123_AddV040FeatureFlagsIdempotencyAndOrderFilterIndexes";
    private const string _migration = "20261211221519_AddV040ChannelIngestion";

    [PostgresFact]
    public async Task Migration_IsAdditive_Idempotent_AndDownIsScoped()
    {
        var connectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable)!;
        var name = $"crm_b2_migration_{Guid.NewGuid():N}";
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
            tenant.SetTenant(tenantId);
            var categoryId = Guid.NewGuid();
            await using var db = new CrmDbContext(options, tenant);
            var migrator = db.GetService<IMigrator>();

            await migrator.MigrateAsync(_previous);
            Assert.DoesNotContain(_migration, await db.Database.GetAppliedMigrationsAsync());
            await db.Database.ExecuteSqlAsync($"""
                INSERT INTO "Tenants" ("Id", "Slug", "Name", "DefaultLanguage", "Currency", "IsActive", "CreatedAt", "UpdatedAt", "TelegramChannel")
                VALUES ({tenantId}, 'b2-migration', 'Legacy shop', 'fa', 'IRT', true, now(), now(), '@legacy_channel');
                INSERT INTO "Categories" ("Id", "TenantId", "Name", "Slug", "SortOrder", "IsActive", "CreatedAt", "UpdatedAt", "SpecificationTemplateJson")
                VALUES ({categoryId}, {tenantId}, 'Legacy category', 'legacy', 0, true, now(), now(), '[]'::jsonb);
                """);

            await migrator.MigrateAsync(_migration);
            var applied = (await db.Database.GetAppliedMigrationsAsync()).ToArray();
            Assert.Contains(_migration, applied);
            Assert.False(db.Database.HasPendingModelChanges());

            var tables = await db.Database.SqlQueryRaw<string>("""
                SELECT table_name AS "Value" FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name IN ('ChannelLinks', 'IngestionSessions', 'ProductDrafts')
                ORDER BY table_name
                """).ToListAsync();
            Assert.Equal("ChannelLinks,IngestionSessions,ProductDrafts", string.Join(',', tables));

            var draftColumns = await db.Database.SqlQueryRaw<string>("""
                SELECT column_name AS "Value" FROM information_schema.columns
                WHERE table_name = 'ProductDrafts' AND column_name IN ('CategoryId', 'Seq', 'FirstMessageId', 'DuplicateOfProductId')
                ORDER BY column_name
                """).ToListAsync();
            Assert.Equal("CategoryId,DuplicateOfProductId,FirstMessageId,Seq", string.Join(',', draftColumns));

            // Existing rows survive the upgrade untouched.
            Assert.Equal("@legacy_channel", await db.Tenants.Select(t => t.TelegramChannel).SingleAsync());
            Assert.Equal("Legacy category", await db.Database
                .SqlQueryRaw<string>("""SELECT "Name" AS "Value" FROM "Categories" """).SingleAsync());

            // Second application is a history no-op.
            await migrator.MigrateAsync(_migration);
            Assert.Equal(applied, await db.Database.GetAppliedMigrationsAsync());

            // Down removes only the new objects; pre-existing data stays.
            await migrator.MigrateAsync(_previous);
            var remaining = await db.Database.SqlQueryRaw<int>("""
                SELECT count(*)::int AS "Value" FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name IN ('ChannelLinks', 'IngestionSessions', 'ProductDrafts')
                """).SingleAsync();
            Assert.Equal(0, remaining);
            Assert.Equal("@legacy_channel", await db.Tenants.Select(t => t.TelegramChannel).SingleAsync());
            Assert.Equal("Legacy category", await db.Database
                .SqlQueryRaw<string>("""SELECT "Name" AS "Value" FROM "Categories" """).SingleAsync());
        }
        finally
        {
            await using var drop = new NpgsqlCommand($"DROP DATABASE \"{name}\" WITH (FORCE)", admin);
            await drop.ExecuteNonQueryAsync();
        }
    }
}
