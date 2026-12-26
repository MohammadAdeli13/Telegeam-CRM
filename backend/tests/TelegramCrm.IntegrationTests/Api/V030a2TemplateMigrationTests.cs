using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

public sealed class V030a2TemplateMigrationTests
{
    private const string _previous = "20261207074813_AddCategoryHierarchyProductSpecSheetAndLowStockThreshold";
    private const string _migration = "20261207153410_AddCategorySpecificationTemplate";

    [PostgresFact]
    public async Task Migration_IsAdditive_UpTwiceDown_ConstraintsAndSnapshotAreExact()
    {
        var connectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable)!;
        var name = $"crm_a2_migration_{Guid.NewGuid():N}";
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
            var schemaBefore = await SchemaAsync(db);
            await db.Database.ExecuteSqlAsync($"""
                INSERT INTO "Tenants" ("Id", "Slug", "Name", "DefaultLanguage", "Currency", "IsActive", "CreatedAt", "UpdatedAt")
                VALUES ({tenantId}, 'a2-migration', 'Legacy shop', 'fa', 'IRT', true, now(), now());
                INSERT INTO "Categories" ("Id", "TenantId", "Name", "Slug", "SortOrder", "IsActive", "CreatedAt", "UpdatedAt")
                VALUES ({categoryId}, {tenantId}, 'Legacy category', 'legacy', 0, true, now(), now());
                """);
            var script = migrator.GenerateScript(_previous, _migration);
            Assert.Contains("ADD \"SpecificationTemplateJson\" jsonb NOT NULL DEFAULT '[]'", script, StringComparison.Ordinal);
            Assert.Contains("CK_Categories_SpecificationTemplate", script, StringComparison.Ordinal);
            Assert.DoesNotContain("UPDATE ", script, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("Products", script, StringComparison.Ordinal);
            await migrator.MigrateAsync(_migration);
            var schemaAfter = await SchemaAsync(db);
            var applied = (await db.Database.GetAppliedMigrationsAsync()).ToArray();
            await migrator.MigrateAsync(_migration);
            Assert.Equal(applied, await db.Database.GetAppliedMigrationsAsync());
            Assert.Equal(schemaAfter, await SchemaAsync(db));
            var template = await db.Database.SqlQueryRaw<string>("""
                SELECT "SpecificationTemplateJson"::text AS "Value"
                FROM "Categories" WHERE "Id" = {0}
                """, categoryId).SingleAsync();
            Assert.Equal("[]", template);
            var column = await db.Database.SqlQueryRaw<string>("""
                SELECT data_type || ':' || is_nullable || ':' || column_default AS "Value"
                FROM information_schema.columns WHERE table_name = 'Categories' AND column_name = 'SpecificationTemplateJson'
                """).SingleAsync();
            Assert.Equal("jsonb:NO:'[]'::jsonb", column);
            foreach (var json in new[] { "{}", "null", "123", "\"not-array\"", "[" + string.Join(',', Enumerable.Repeat("\"key\"", 31)) + "]" })
            {
                var error = await Assert.ThrowsAsync<PostgresException>(() => db.Database.ExecuteSqlAsync($"""
                    UPDATE "Categories" SET "SpecificationTemplateJson" = CAST({json} AS jsonb) WHERE "Id" = {categoryId}
                    """));
                Assert.Equal(PostgresErrorCodes.CheckViolation, error.SqlState);
                Assert.Equal("CK_Categories_SpecificationTemplate", error.ConstraintName);
            }
            var valid = "[" + string.Join(',', Enumerable.Range(0, 30).Select(i => $"\"Key {i}\"")) + "]";
            await db.Database.ExecuteSqlAsync($"""
                UPDATE "Categories" SET "SpecificationTemplateJson" = CAST({valid} AS jsonb) WHERE "Id" = {categoryId}
                """);
            var down = migrator.GenerateScript(_migration, _previous);
            Assert.True(down.IndexOf("DROP CONSTRAINT", StringComparison.Ordinal) < down.IndexOf("DROP COLUMN", StringComparison.Ordinal));
            await migrator.MigrateAsync(_previous);
            Assert.Equal(schemaBefore, await SchemaAsync(db));
            Assert.Equal(1, await db.Database.SqlQueryRaw<int>("""
                SELECT count(*)::int AS "Value" FROM "Categories"
                """).SingleAsync());
        }
        finally
        {
            await using var drop = new NpgsqlCommand($"DROP DATABASE \"{name}\" WITH (FORCE)", admin);
            await drop.ExecuteNonQueryAsync();
        }
    }

    private static Task<string> SchemaAsync(CrmDbContext db) => db.Database.SqlQueryRaw<string>("""
        SELECT string_agg(definition, E'\n' ORDER BY definition) AS "Value" FROM (
          SELECT table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, '') AS definition
          FROM information_schema.columns WHERE table_schema = 'public'
          UNION ALL
          SELECT rel.relname || '.' || con.conname || ':' || pg_get_constraintdef(con.oid)
          FROM pg_constraint con JOIN pg_class rel ON rel.oid = con.conrelid
          JOIN pg_namespace ns ON ns.oid = rel.relnamespace WHERE ns.nspname = 'public'
          UNION ALL
          SELECT tablename || '.' || indexname || ':' || indexdef FROM pg_indexes WHERE schemaname = 'public'
        ) definitions
        """).SingleAsync();
}
