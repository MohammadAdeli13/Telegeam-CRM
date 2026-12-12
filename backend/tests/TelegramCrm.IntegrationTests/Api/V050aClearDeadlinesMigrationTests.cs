using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.5.0 item 5: the <c>ClearLegacyCardToCardDeadlines</c> data fix — pending card-to-card orders lose their
/// stored deadline, orders in any other status keep theirs, a second application rewrites nothing, and
/// <c>Down</c> is a documented no-op (it never re-arms a deadline the owner removed).
/// </summary>
/// <remarks>
/// The behaviour under test is a predicate over real rows, so this runs against a real PostgreSQL 16 database
/// migrated to the previous migration first; an in-memory provider would only prove that EF can send an UPDATE.
/// </remarks>
public sealed class V050aClearDeadlinesMigrationTests
{
    private const string _previous = "20261212164306_DefaultFeatureFlagsOn";
    private const string _migration = "20261212173408_ClearLegacyCardToCardDeadlines";

    [PostgresFact]
    public async Task Migration_ClearsPendingCardToCardDeadlinesOnly_IsIdempotent_AndDownIsANoOp()
    {
        var connectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable)!;
        var name = $"crm_v050_deadlines_migration_{Guid.NewGuid():N}";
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
            var tenantId = Guid.NewGuid();
            tenantContext.SetTenant(tenantId);
            await using var db = new CrmDbContext(options, tenantContext);
            var migrator = db.GetService<IMigrator>();

            await migrator.MigrateAsync(_previous);
            Assert.DoesNotContain(_migration, await db.Database.GetAppliedMigrationsAsync());

            var customerId = Guid.NewGuid();
            await db.Database.ExecuteSqlAsync($"""
                INSERT INTO "Tenants" ("Id", "Slug", "Name", "DefaultLanguage", "Currency", "IsActive", "CreatedAt", "UpdatedAt")
                VALUES ({tenantId}, 'v050-deadlines', 'Deadline shop', 'fa', 'IRT', true, now(), now());

                INSERT INTO "Customers" ("Id", "TenantId", "TelegramUserId", "CreatedAt", "UpdatedAt")
                VALUES ({customerId}, {tenantId}, 991001, now(), now());

                INSERT INTO "Orders" ("Id", "TenantId", "CustomerId", "Status", "PaymentMethod", "PaymentStatus",
                                      "TotalAmount", "Currency", "PlacedAt", "CreatedAt", "UpdatedAt", "PaymentExpiresAt")
                VALUES
                    ('00000000-0000-0000-0000-00000000000a', {tenantId}, {customerId}, 'Pending', 'CardToCard',
                     'AwaitingReceipt', 100000, 'IRT', now() - interval '2 hours', now(), now(), now() - interval '1 hour'),
                    ('00000000-0000-0000-0000-00000000000b', {tenantId}, {customerId}, 'Pending', 'CardToCard',
                     'AwaitingReceipt', 100000, 'IRT', now(), now(), now(), now() + interval '30 minutes'),
                    ('00000000-0000-0000-0000-00000000000c', {tenantId}, {customerId}, 'Pending', 'PayOnDelivery',
                     'NotRequired', 100000, 'IRT', now(), now(), now(), now() + interval '30 minutes'),
                    ('00000000-0000-0000-0000-00000000000d', {tenantId}, {customerId}, 'Confirmed', 'CardToCard',
                     'AwaitingReceipt', 100000, 'IRT', now() - interval '2 hours', now(), now(), now() - interval '1 hour');
                """);

            Assert.Equal(4, await CountAsync(db, """
                SELECT count(*)::int AS "Value" FROM "Orders" WHERE "PaymentExpiresAt" IS NOT NULL
                """));

            await migrator.MigrateAsync(_migration);

            Assert.Contains(_migration, await db.Database.GetAppliedMigrationsAsync());
            Assert.False(db.Database.HasPendingModelChanges());

            // 1) Both pending card-to-card deadlines are gone (past and future alike: the clock itself is gone).
            Assert.Equal("null", await DeadlineAsync(db, "00000000-0000-0000-0000-00000000000a"));
            Assert.Equal("null", await DeadlineAsync(db, "00000000-0000-0000-0000-00000000000b"));

            // 2) A non-card-to-card method and a non-pending status keep their historical deadline untouched.
            Assert.NotEqual("null", await DeadlineAsync(db, "00000000-0000-0000-0000-00000000000c"));
            Assert.NotEqual("null", await DeadlineAsync(db, "00000000-0000-0000-0000-00000000000d"));

            // 3) The column still exists and is still nullable — no destructive schema change.
            Assert.Equal("YES", await ScalarAsync(db, """
                SELECT is_nullable AS "Value" FROM information_schema.columns
                WHERE table_name = 'Orders' AND column_name = 'PaymentExpiresAt'
                """));

            // 4) Second application is an EF no-op and the predicate writes nothing.
            var before = await FingerprintAsync(db);
            await migrator.MigrateAsync(_migration);
            Assert.Equal(before, await FingerprintAsync(db));

            // 5) Down deliberately restores nothing: rows stay cleared, a re-arm never happens.
            await migrator.MigrateAsync(_previous);
            Assert.DoesNotContain(_migration, await db.Database.GetAppliedMigrationsAsync());
            Assert.Equal("null", await DeadlineAsync(db, "00000000-0000-0000-0000-00000000000b"));
            Assert.Equal(before, await FingerprintAsync(db));

            // 6) Up again over already-cleared rows converges without touching the rows it must not touch.
            await migrator.MigrateAsync(_migration);
            Assert.Equal("null", await DeadlineAsync(db, "00000000-0000-0000-0000-00000000000a"));
            Assert.NotEqual("null", await DeadlineAsync(db, "00000000-0000-0000-0000-00000000000c"));
            Assert.NotEqual("null", await DeadlineAsync(db, "00000000-0000-0000-0000-00000000000d"));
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

    private static async Task<string> DeadlineAsync(CrmDbContext db, string orderId)
    {
        var id = Guid.Parse(orderId);
        return await db.Database
            .SqlQuery<string>(
                $"""SELECT coalesce("PaymentExpiresAt"::text, 'null') AS "Value" FROM "Orders" WHERE "Id" = {id}""")
            .SingleAsync()
            .ConfigureAwait(false);
    }

    private static Task<string> FingerprintAsync(CrmDbContext db) =>
        ScalarAsync(db, """
            SELECT string_agg("Id"::text || '=' || coalesce("PaymentExpiresAt"::text, 'null'), ',' ORDER BY "Id")
                   AS "Value"
            FROM "Orders"
            """);
}
