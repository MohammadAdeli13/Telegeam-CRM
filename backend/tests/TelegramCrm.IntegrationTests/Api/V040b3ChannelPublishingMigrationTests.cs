using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// ADR-0017 D7: <c>AddV040ChannelPublishing</c> is additive — it adds <c>Products.ChannelRevision</c>,
/// <c>OutboxMessages.NextAttemptAt</c> and the <c>ChannelPosts</c> table on a database upgraded from B2, keeps
/// existing products and outbox rows intact, applies twice as a history no-op, and its Down removes only the
/// objects it created (v0.4.0-contract §8).
/// </summary>
public sealed class V040b3ChannelPublishingMigrationTests
{
    private const string _previous = "20261211221519_AddV040ChannelIngestion";
    private const string _migration = "20261211233521_AddV040ChannelPublishing";

    [PostgresFact]
    public async Task Migration_IsAdditive_Idempotent_AndDownIsScoped()
    {
        var connectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable)!;
        var name = $"crm_b3_migration_{Guid.NewGuid():N}";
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
            var productId = Guid.NewGuid();
            var outboxId = Guid.NewGuid();
            await using var db = new CrmDbContext(options, tenant);
            var migrator = db.GetService<IMigrator>();

            await migrator.MigrateAsync(_previous);
            Assert.DoesNotContain(_migration, await db.Database.GetAppliedMigrationsAsync());

            // Data that already exists on main: a shop, a category, a published product and a queued event.
            await db.Database.ExecuteSqlAsync($"""
                INSERT INTO "Tenants" ("Id", "Slug", "Name", "DefaultLanguage", "Currency", "IsActive", "CreatedAt", "UpdatedAt", "TelegramChannel")
                VALUES ({tenantId}, 'b3-migration', 'Legacy shop', 'fa', 'IRT', true, now(), now(), '@legacy_channel');
                INSERT INTO "Categories" ("Id", "TenantId", "Name", "Slug", "SortOrder", "IsActive", "CreatedAt", "UpdatedAt", "SpecificationTemplateJson")
                VALUES ({categoryId}, {tenantId}, 'Legacy category', 'legacy', 0, true, now(), now(), '[]'::jsonb);
                INSERT INTO "Products" ("Id", "TenantId", "CategoryId", "Name", "Price", "Stock", "IsActive", "CreatedAt", "UpdatedAt")
                VALUES ({productId}, {tenantId}, {categoryId}, 'Legacy product', 120000, 7, true, now(), now());
                INSERT INTO "OutboxMessages" ("Id", "TenantId", "Type", "Payload", "OccurredAt", "Attempts", "CreatedAt", "UpdatedAt")
                VALUES ({outboxId}, {tenantId}, 'order.status_changed', 'null', now(), 0, now(), now());
                """);

            await migrator.MigrateAsync(_migration);
            var applied = (await db.Database.GetAppliedMigrationsAsync()).ToArray();
            Assert.Contains(_migration, applied);
            Assert.False(db.Database.HasPendingModelChanges());

            var tables = await db.Database.SqlQueryRaw<string>("""
                SELECT table_name AS "Value" FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name = 'ChannelPosts'
                """).ToListAsync();
            Assert.Equal("ChannelPosts", Assert.Single(tables));

            var columns = await db.Database.SqlQueryRaw<string>("""
                SELECT table_name || '.' || column_name AS "Value" FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND ((table_name = 'Products' AND column_name = 'ChannelRevision')
                    OR (table_name = 'OutboxMessages' AND column_name = 'NextAttemptAt')
                    OR (table_name = 'ChannelPosts' AND column_name IN ('MessageIds', 'MediaGroupId', 'PublishedRevision', 'CaptionHash', 'Status', 'LastError')))
                ORDER BY 1
                """).ToListAsync();
            Assert.Equal(
                "ChannelPosts.CaptionHash,ChannelPosts.LastError,ChannelPosts.MediaGroupId,ChannelPosts.MessageIds," +
                "ChannelPosts.PublishedRevision,ChannelPosts.Status,OutboxMessages.NextAttemptAt,Products.ChannelRevision",
                string.Join(',', columns));

            var indexes = await db.Database.SqlQueryRaw<string>("""
                SELECT indexname AS "Value" FROM pg_indexes
                WHERE schemaname = 'public'
                  AND ((tablename = 'ChannelPosts')
                    OR (tablename = 'OutboxMessages' AND indexname = 'IX_OutboxMessages_ProcessedAt_NextAttemptAt'))
                ORDER BY indexname
                """).ToListAsync();
            Assert.Contains("IX_ChannelPosts_TenantId_ProductId_ChatId", indexes);
            Assert.Contains("IX_OutboxMessages_ProcessedAt_NextAttemptAt", indexes);

            // Existing rows survive the upgrade; the new column backfills to 0 and the new timestamp defaults to now().
            // Read the legacy row through raw SQL: the EF model now carries columns from later migrations
            // (e.g. Product.LowStockAlertState from v0.6.0) that legitimately do not exist at this point in history.
            var legacyName = await db.Database.SqlQueryRaw<string>(
                """SELECT "Name" AS "Value" FROM "Products" """).SingleAsync();
            Assert.Equal("Legacy product", legacyName);

            var legacyPrice = await db.Database.SqlQueryRaw<decimal>(
                """SELECT "Price" AS "Value" FROM "Products" """).SingleAsync();
            Assert.Equal(120000m, legacyPrice);

            var legacyRevision = await db.Database.SqlQueryRaw<long>(
                """SELECT "ChannelRevision" AS "Value" FROM "Products" """).SingleAsync();
            Assert.Equal(0L, legacyRevision);

            var message = await db.OutboxMessages.IgnoreQueryFilters().SingleAsync();
            Assert.Equal("order.status_changed", message.Type);
            Assert.NotEqual(default, message.NextAttemptAt);
            Assert.True(message.NextAttemptAt <= DateTimeOffset.UtcNow.AddMinutes(1));

            // Second application is a history no-op.
            await migrator.MigrateAsync(_migration);
            Assert.Equal(applied, await db.Database.GetAppliedMigrationsAsync());

            // Down removes only the new objects; pre-existing data stays.
            await migrator.MigrateAsync(_previous);
            var remaining = await db.Database.SqlQueryRaw<int>("""
                SELECT count(*)::int AS "Value" FROM information_schema.tables
                WHERE table_schema = 'public' AND table_name = 'ChannelPosts'
                """).SingleAsync();
            Assert.Equal(0, remaining);

            var droppedColumns = await db.Database.SqlQueryRaw<int>("""
                SELECT count(*)::int AS "Value" FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND ((table_name = 'Products' AND column_name = 'ChannelRevision')
                    OR (table_name = 'OutboxMessages' AND column_name = 'NextAttemptAt'))
                """).SingleAsync();
            Assert.Equal(0, droppedColumns);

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
