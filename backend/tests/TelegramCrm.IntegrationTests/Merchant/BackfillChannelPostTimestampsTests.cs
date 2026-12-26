using Microsoft.EntityFrameworkCore;
using Npgsql;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Merchant;

/// <summary>
/// Verifies the data-only migration <c>20261214130000_BackfillChannelPostTimestamps</c> against real PostgreSQL 16:
/// up repairs the zero timestamps deterministically, down is a documented no-op, and re-running up changes nothing.
/// </summary>
public sealed class BackfillChannelPostTimestampsTests
{
    private const string _previousMigration = "20261214121500_AddV060CampaignRecipientLease";
    private const string _timestampsMigration = "20261214130000_BackfillChannelPostTimestamps";

    [PostgresFact]
    public async Task Up_BackfillsFromThePublishEvent_ThenNow_AndDownKeepsTheRepairedData()
    {
        var baseConnectionString = Environment.GetEnvironmentVariable("TEST_POSTGRES_CONNECTION_STRING");
        Assert.False(string.IsNullOrWhiteSpace(baseConnectionString));

        var databaseName = $"crm_test_backfill_{Guid.NewGuid():N}";
        await CreateDatabaseAsync(baseConnectionString!, databaseName);

        try
        {
            var connectionString = WithDatabase(baseConnectionString!, databaseName);
            var tenantId = Guid.NewGuid();
            var categoryId = Guid.NewGuid();
            var productWithEvent = Guid.NewGuid();
            var productWithoutEvent = Guid.NewGuid();
            var publishAt = new DateTimeOffset(2026, 11, 2, 8, 15, 0, TimeSpan.Zero);

            await using (var db = CreateContext(connectionString))
            {
                await db.Database.MigrateAsync(_previousMigration);
                await SeedAsync(connectionString, tenantId, categoryId, productWithEvent, productWithoutEvent, publishAt);
            }

            var startedAt = DateTimeOffset.UtcNow.AddSeconds(-5);

            await using (var db = CreateContext(connectionString))
            {
                await db.Database.MigrateAsync(_timestampsMigration);
            }

            await using var connection = new NpgsqlConnection(connectionString);
            await connection.OpenAsync();

            // 1. A post whose publish event predates the defect gets the real posting instant back.
            var (createdWithEvent, updatedWithEvent) = await ReadStampsAsync(connection, productWithEvent);
            Assert.Equal(publishAt, createdWithEvent);
            Assert.Equal(publishAt, updatedWithEvent);

            // 2. A post with nothing to derive from gets the migration instant — never 0001-01-01.
            var (createdWithoutEvent, updatedWithoutEvent) = await ReadStampsAsync(connection, productWithoutEvent);
            Assert.True(createdWithoutEvent >= startedAt, $"created_at was {createdWithoutEvent:O}");
            Assert.True(updatedWithoutEvent >= startedAt, $"updated_at was {updatedWithoutEvent:O}");

            // 3. Down is a no-op: the rows and the repaired values survive, only the migration record is removed.
            await using (var db = CreateContext(connectionString))
            {
                await db.Database.MigrateAsync(_previousMigration);
            }

            Assert.Equal(publishAt, (await ReadStampsAsync(connection, productWithEvent)).Created);
            Assert.Equal(
                0,
                await CountAsync(
                    connection,
                    "SELECT count(*) FROM \"__EFMigrationsHistory\" WHERE \"MigrationId\" = '20261214130000_BackfillChannelPostTimestamps'"));

            // 4. Re-running up over already-repaired rows leaves them untouched: the WHERE clause only matches zeros.
            await using (var db = CreateContext(connectionString))
            {
                await db.Database.MigrateAsync(_timestampsMigration);
            }

            Assert.Equal(publishAt, (await ReadStampsAsync(connection, productWithEvent)).Created);
            Assert.True((await ReadStampsAsync(connection, productWithoutEvent)).Created >= startedAt);
        }
        finally
        {
            await DropDatabaseAsync(baseConnectionString!, databaseName);
        }
    }

    private static CrmDbContext CreateContext(string connectionString)
    {
        var options = new DbContextOptionsBuilder<CrmDbContext>()
            .UseNpgsql(connectionString)
            .Options;
        return new CrmDbContext(options, new TelegramCrm.Application.Common.TenantContext());
    }

    private static async Task SeedAsync(
        string connectionString,
        Guid tenantId,
        Guid categoryId,
        Guid productWithEvent,
        Guid productWithoutEvent,
        DateTimeOffset publishAt)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();

        // Built as JSON, not as SQL: a raw interpolated string cannot carry literal braces.
        var payload = new System.Text.Json.Nodes.JsonObject
        {
            ["productId"] = productWithEvent.ToString(),
        }.ToJsonString();

        await using var command = connection.CreateCommand();
        command.CommandText = $"""
            INSERT INTO "Tenants" ("Id", "Slug", "Name", "DefaultLanguage", "Currency", "IsActive", "CreatedAt", "UpdatedAt")
            VALUES ('{tenantId}', substr('backfill-{tenantId:N}', 1, 12), 'فروشگاه', 'fa', 'IRT', true, '{publishAt:O}', '{publishAt:O}');

            INSERT INTO "Categories" ("Id", "TenantId", "Name", "Slug", "SortOrder", "IsActive", "SpecificationTemplateJson", "CreatedAt", "UpdatedAt")
            VALUES ('{categoryId}', '{tenantId}', 'پوشاک', substr('cat-{categoryId:N}', 1, 12), 0, true, '[]', '{publishAt:O}', '{publishAt:O}');

            INSERT INTO "Products" ("Id", "TenantId", "CategoryId", "Name", "Price", "Stock", "IsActive", "SpecificationsJson", "ChannelRevision", "CreatedAt", "UpdatedAt")
            VALUES ('{productWithEvent}', '{tenantId}', '{categoryId}', 'کتان سفید', 500000, 5, true, '[]', 1, '{publishAt:O}', '{publishAt:O}');

            INSERT INTO "Products" ("Id", "TenantId", "CategoryId", "Name", "Price", "Stock", "IsActive", "SpecificationsJson", "ChannelRevision", "CreatedAt", "UpdatedAt")
            VALUES ('{productWithoutEvent}', '{tenantId}', '{categoryId}', 'کتان کرم', 400000, 3, true, '[]', 1, '{publishAt:O}', '{publishAt:O}');

            -- The defect: rows written without any timestamp at all.
            INSERT INTO "ChannelPosts" ("Id", "TenantId", "ProductId", "ChatId", "MessageIds", "PublishedRevision", "CaptionHash", "Status", "CreatedAt", "UpdatedAt")
            VALUES ('{Guid.NewGuid()}', '{tenantId}', '{productWithEvent}', -1001234567890, ARRAY[11], 1, '{new string('a', 64)}', 'published', '0001-01-01 00:00:00+00', '0001-01-01 00:00:00+00');

            INSERT INTO "ChannelPosts" ("Id", "TenantId", "ProductId", "ChatId", "MessageIds", "PublishedRevision", "CaptionHash", "Status", "CreatedAt", "UpdatedAt")
            VALUES ('{Guid.NewGuid()}', '{tenantId}', '{productWithoutEvent}', -1001234567890, ARRAY[12], 1, '{new string('b', 64)}', 'published', '0001-01-01 00:00:00+00', '0001-01-01 00:00:00+00');

            -- The earliest publish attempt for the first product is the only deterministic evidence available.
            INSERT INTO "OutboxMessages" ("Id", "Type", "Payload", "OccurredAt", "Attempts", "NextAttemptAt", "TenantId", "CreatedAt", "UpdatedAt")
            VALUES ('{Guid.NewGuid()}', 'channel.post.publish', '{payload}'::jsonb, '{publishAt:O}', 1, '{publishAt:O}', '{tenantId}', '{publishAt:O}', '{publishAt:O}');
            """;
        await command.ExecuteNonQueryAsync();
    }

    private static async Task<(DateTimeOffset Created, DateTimeOffset Updated)> ReadStampsAsync(
        NpgsqlConnection connection,
        Guid productId)
    {
        await using var command = connection.CreateCommand();
        command.CommandText = """
            SELECT "CreatedAt", "UpdatedAt" FROM "ChannelPosts" WHERE "ProductId" = @productId
            """;
        command.Parameters.AddWithValue("productId", productId);
        await using var reader = await command.ExecuteReaderAsync();
        Assert.True(await reader.ReadAsync());
        return (reader.GetFieldValue<DateTimeOffset>(0), reader.GetFieldValue<DateTimeOffset>(1));
    }

    private static async Task<long> CountAsync(NpgsqlConnection connection, string sql)
    {
        await using var command = connection.CreateCommand();
        command.CommandText = sql;
        return (long)(await command.ExecuteScalarAsync())!;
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
            terminate.CommandText =
                "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = @database AND pid <> pg_backend_pid()";
            terminate.Parameters.AddWithValue("database", databaseName);
            await terminate.ExecuteNonQueryAsync();
        }
        await using var drop = connection.CreateCommand();
        drop.CommandText = $"DROP DATABASE IF EXISTS \"{databaseName}\"";
        await drop.ExecuteNonQueryAsync();
    }
}
