using System.Data.Common;
using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.6.0-contract §5.3 migration 1 <c>20261214120000_AddV060WishlistAndStockAlerts</c> proofs: the shape it
/// creates, that it unwinds completely, and — the one that rots first — that the EF model snapshot still agrees
/// with the entity classes. A dedicated throwaway database keeps the shared test database untouched.
/// </summary>
public sealed class V060MigrationTests
{
    private const string _migrationId = "20261214120000_AddV060WishlistAndStockAlerts";

    [PostgresFact]
    public async Task Migration_UpDownUp_RoundTrips_AndLeavesNoPendingModelChanges()
    {
        var (connectionString, databaseName) = await CreateThrowawayDatabaseAsync();
        try
        {
            var options = new DbContextOptionsBuilder<CrmDbContext>()
                .UseNpgsql(connectionString)
                .Options;

            await using (var db = new CrmDbContext(options, new TenantContext()))
            {
                var migrations = db.Database.GetMigrations().ToList();

                // Assert on position, not on being the head: any later migration would otherwise re-break this proof.
                var wishlistPosition = migrations.IndexOf(_migrationId);
                Assert.True(wishlistPosition > 0, $"{_migrationId} missing from the migration list.");
                var previous = migrations[wishlistPosition - 1];

                await db.Database.MigrateAsync();

                Assert.Equal(1, await CountConstraintAsync(db, "CK_Products_LowStockAlertState"));
                Assert.Equal("0", await ColumnDefaultAsync(db, "Products", "LowStockAlertState"));
                Assert.Equal("NO", await IsNullableAsync(db, "Products", "LowStockAlertState"));
                Assert.Equal(1, await ToRegClassAsync(db, "CustomerFavoriteProducts"));
                Assert.Equal(1, await ToRegClassAsync(db, "CustomerFavoriteShops"));
                Assert.Equal(1, await ToRegClassAsync(db, "BackInStockSubscriptions"));

                // Down: the migration must undo itself completely — otherwise a rollback leaves orphan tables.
                var migrator = db.GetService<IMigrator>();
                await migrator.MigrateAsync(previous);

                Assert.Equal(0, await CountConstraintAsync(db, "CK_Products_LowStockAlertState"));
                Assert.Equal(0, await ColumnCountAsync(db, "Products", "LowStockAlertState"));
                Assert.Equal(0, await ToRegClassAsync(db, "CustomerFavoriteProducts"));
                Assert.Equal(0, await ToRegClassAsync(db, "CustomerFavoriteShops"));
                Assert.Equal(0, await ToRegClassAsync(db, "BackInStockSubscriptions"));

                // Up again: a re-applied migration has to be as clean as the first time.
                await db.Database.MigrateAsync();
                Assert.Equal(1, await CountConstraintAsync(db, "CK_Products_LowStockAlertState"));
                Assert.Equal("0", await ColumnDefaultAsync(db, "Products", "LowStockAlertState"));

                Assert.False(
                    db.Database.HasPendingModelChanges(),
                    "CrmDbContextModelSnapshot drifted from the entity model — regenerate the snapshot.");
            }
        }
        finally
        {
            await DropDatabaseAsync(databaseName);
        }
    }

    [PostgresFact]
    public async Task LowStockAlertStateCheckConstraint_RejectsValuesOutsideTheEnum()
    {
        var (connectionString, databaseName) = await CreateThrowawayDatabaseAsync();
        try
        {
            var options = new DbContextOptionsBuilder<CrmDbContext>()
                .UseNpgsql(connectionString)
                .Options;

            await using var db = new CrmDbContext(options, new TenantContext());
            await db.Database.MigrateAsync();

            var tenantId = await SeedTenantWithProductAsync(db);

            await using (var connection = new NpgsqlConnection(connectionString))
            {
                await connection.OpenAsync();
                await using var command = new NpgsqlCommand(
                    $"UPDATE \"Products\" SET \"LowStockAlertState\" = 3 WHERE \"TenantId\" = '{tenantId}'",
                    connection);

                var violation = await Assert.ThrowsAsync<PostgresException>(() => command.ExecuteNonQueryAsync());
                Assert.Equal("23514", violation.SqlState);
                Assert.Equal("CK_Products_LowStockAlertState", violation.ConstraintName);
            }

            // The enum values themselves must stay writable — a 0..2 check that also rejected 2 would be useless.
            await using (var connection = new NpgsqlConnection(connectionString))
            {
                await connection.OpenAsync();
                await using var command = new NpgsqlCommand(
                    $"UPDATE \"Products\" SET \"LowStockAlertState\" = 2 WHERE \"TenantId\" = '{tenantId}'",
                    connection);
                Assert.Equal(1, await command.ExecuteNonQueryAsync());
            }
        }
        finally
        {
            await DropDatabaseAsync(databaseName);
        }
    }

    /// <summary>Minimal tenant + category + product chain, inserted through EF so the column contract stays in sync.</summary>
    private static async Task<Guid> SeedTenantWithProductAsync(CrmDbContext db)
    {
        var now = DateTimeOffset.UtcNow;
        var tenantId = Guid.NewGuid();

        db.Tenants.Add(new Domain.Entities.Tenant
        {
            Id = tenantId,
            Name = "check constraint fixture",
            Slug = $"ck-{Guid.NewGuid():N}"[..20],
            IsActive = true,
            CreatedAt = now,
            UpdatedAt = now,
        });

        var globalCategory = new Domain.Entities.GlobalCategory
        {
            Id = Guid.NewGuid(),
            Slug = $"ck-global-{Guid.NewGuid():N}"[..24],
            TitleFa = "ck",
            PathFa = "ck",
            Depth = 1,
            SortOrder = 0,
            AllowCustomAttributes = true,
        };

        db.GlobalCategories.Add(globalCategory);
        await db.SaveChangesAsync();

        db.Products.Add(new Domain.Entities.Product
        {
            TenantId = tenantId,
            GlobalCategoryId = globalCategory.Id,
            Name = "ck product",
            Price = 1m,
            Stock = 1,
            CreatedAt = now,
            UpdatedAt = now,
        });

        await db.SaveChangesAsync();
        return tenantId;
    }

    private static async Task<int> CountConstraintAsync(CrmDbContext db, string name) =>
        await ScalarIntAsync(db, $"SELECT count(*) FROM pg_constraint WHERE conname = '{name}'");

    private static async Task<int> ColumnCountAsync(CrmDbContext db, string table, string column) =>
        await ScalarIntAsync(
            db,
            "SELECT count(*) FROM information_schema.columns " +
            $"WHERE table_name = '{table}' AND column_name = '{column}'");

    private static async Task<int> ToRegClassAsync(CrmDbContext db, string relation) =>
        await ScalarIntAsync(db, $"SELECT count(*) FROM pg_class WHERE relname = '{relation}' AND relkind = 'r'");

    private static async Task<string?> ColumnDefaultAsync(CrmDbContext db, string table, string column) =>
        await ScalarStringAsync(
            db,
            "SELECT column_default FROM information_schema.columns " +
            $"WHERE table_name = '{table}' AND column_name = '{column}'");

    private static async Task<string?> IsNullableAsync(CrmDbContext db, string table, string column) =>
        await ScalarStringAsync(
            db,
            "SELECT is_nullable FROM information_schema.columns " +
            $"WHERE table_name = '{table}' AND column_name = '{column}'");

    private static async Task<int> ScalarIntAsync(CrmDbContext db, string sql)
    {
        await using var command = db.Database.GetDbConnection().CreateCommand();
        command.CommandText = sql;
        await db.Database.OpenConnectionAsync();
        return Convert.ToInt32(await command.ExecuteScalarAsync(), CultureInfo.InvariantCulture);
    }

    private static async Task<string?> ScalarStringAsync(CrmDbContext db, string sql)
    {
        await using var command = db.Database.GetDbConnection().CreateCommand();
        command.CommandText = sql;
        await db.Database.OpenConnectionAsync();
        var value = await command.ExecuteScalarAsync();
        return value is DBNull or null ? null : Convert.ToString(value, CultureInfo.InvariantCulture);
    }

    private static async Task<(string ConnectionString, string DatabaseName)> CreateThrowawayDatabaseAsync()
    {
        var maintenance = new DbConnectionStringBuilder
        {
            ConnectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable),
        };

        var databaseName = $"crm_v060_mig_{Guid.NewGuid():N}"[..28];

        await using (var connection = new NpgsqlConnection(maintenance.ConnectionString))
        {
            await connection.OpenAsync();
            await using var command = new NpgsqlCommand($"CREATE DATABASE \"{databaseName}\"", connection);
            await command.ExecuteNonQueryAsync();
        }

        maintenance["Database"] = databaseName;
        return (maintenance.ConnectionString!, databaseName);
    }

    private static async Task DropDatabaseAsync(string databaseName)
    {
        var maintenance = new DbConnectionStringBuilder
        {
            ConnectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable),
        };

        await using var connection = new NpgsqlConnection(maintenance.ConnectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand($"DROP DATABASE IF EXISTS \"{databaseName}\" WITH (FORCE)", connection);
        await command.ExecuteNonQueryAsync();
    }
}
