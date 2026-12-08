using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// ADR-0009 §2.1: one migration adds <c>Tenants.TelegramChannel</c> and rewrites the legacy
/// <c>string[]</c> category templates to typed objects. Applied twice on PostgreSQL 16 (EF history
/// must make the second call a no-op), then rolled back to prove the documented lossy Down.
/// </summary>
public sealed class V030b1ChannelMigrationTests
{
    private const string _previous = "20261207231914_AddProductDiscountBasePrice";
    private const string _migration = "20261208120000_AddChannelAndTypedSpecifications";

    [PostgresFact]
    public async Task Migration_AddsChannel_RewritesLegacyTemplatesOnce_AndDownIsLossy()
    {
        var connectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable)!;
        var name = $"crm_b1_migration_{Guid.NewGuid():N}";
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
                INSERT INTO "Tenants" ("Id", "Slug", "Name", "DefaultLanguage", "Currency", "IsActive", "CreatedAt", "UpdatedAt")
                VALUES ({tenantId}, 'b1-migration', 'Legacy shop', 'fa', 'IRT', true, now(), now());
                INSERT INTO "Categories" ("Id", "TenantId", "Name", "Slug", "SortOrder", "IsActive", "CreatedAt", "UpdatedAt", "SpecificationTemplateJson")
                VALUES ({categoryId}, {tenantId}, 'Legacy category', 'legacy', 0, true, now(), now(), '["Size","رنگ"]'::jsonb);
                """);

            await migrator.MigrateAsync(_migration);
            var applied = (await db.Database.GetAppliedMigrationsAsync()).ToArray();
            Assert.Contains(_migration, applied);
            Assert.False(db.Database.HasPendingModelChanges());

            var channel = await db.Database.SqlQueryRaw<string>("""
                SELECT data_type || ':' || is_nullable || ':' || coalesce(character_maximum_length::text, '') AS "Value"
                FROM information_schema.columns WHERE table_name = 'Tenants' AND column_name = 'TelegramChannel'
                """).SingleAsync();
            Assert.Equal("character varying:YES:255", channel);

            var rewritten = await db.Categories.AsNoTracking().SingleAsync();
            var definitions = CategorySpecificationTemplate.Deserialize(rewritten.SpecificationTemplateJson);
            Assert.Equal(["Size", "رنگ"], definitions.Select(definition => definition.Key));
            Assert.All(definitions, definition =>
            {
                Assert.Equal("text", definition.Type);
                Assert.Empty(definition.Options);
            });

            // The predicate leaves already-object templates alone: a second application through EF is a
            // history no-op, and a direct re-run of the rewrite is a no-op too.
            await migrator.MigrateAsync(_migration);
            Assert.Equal(applied, await db.Database.GetAppliedMigrationsAsync());
            Assert.Equal(["Size", "رنگ"],
                CategorySpecificationTemplate.Deserialize(
                        (await db.Categories.AsNoTracking().SingleAsync()).SpecificationTemplateJson)
                    .Select(definition => definition.Key));

            // Down converts every definition back to its key — type/options are lost by design.
            var choiceJson = """[{"key":"Color","type":"choice","options":["Red","Blue"]}]""";
            await db.Database.ExecuteSqlAsync($"""
                UPDATE "Categories" SET "SpecificationTemplateJson" = CAST({choiceJson} AS jsonb)
                WHERE "Id" = {categoryId}
                """);
            await migrator.MigrateAsync(_previous);
            Assert.Equal("[\"Color\"]",
                (await db.Categories.AsNoTracking().SingleAsync()).SpecificationTemplateJson);
            var droppedColumn = await db.Database.SqlQueryRaw<int>("""
                SELECT count(*)::int AS "Value" FROM information_schema.columns
                WHERE table_name = 'Tenants' AND column_name = 'TelegramChannel'
                """).SingleAsync();
            Assert.Equal(0, droppedColumn);
        }
        finally
        {
            await using var drop = new NpgsqlCommand($"DROP DATABASE \"{name}\" WITH (FORCE)", admin);
            await drop.ExecuteNonQueryAsync();
        }
    }
}
