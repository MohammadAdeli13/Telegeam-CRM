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
/// v0.6.0-contract §8.2: the digital-delivery migration must be reversible and must match the model exactly. Reversibility
/// is proved by actually rolling the real database back and forward again — reading the Down() method is not proof.
/// </summary>
public sealed class V060DigitalMigrationTests
{
    private static string DigitalMigration => "20261214120500_AddV060DigitalDelivery";

    [PostgresFact]
    public async Task DigitalDeliveryMigration_UpDownUp_LeavesTheContractShapeIntact()
    {
        var (connectionString, databaseName) = await CreateThrowawayDatabaseAsync();
        try
        {
            var options = new DbContextOptionsBuilder<CrmDbContext>()
                .UseNpgsql(connectionString)
                .Options;

            await using var db = new CrmDbContext(options, new TenantContext());
            await db.Database.MigrateAsync();

            Assert.Equal(1, await RelationCountAsync(db, "ProductDigitalConfigs"));
            Assert.Equal(1, await RelationCountAsync(db, "ProductDigitalCodes"));
            Assert.Equal(1, await RelationCountAsync(db, "OrderDigitalDeliveries"));

            // Uniqueness and claim-scan indexes are the safety net under the concurrent claim; prove they exist verbatim.
            Assert.Equal(1, await IndexCountAsync(db, "UX_ProductDigitalCodes_TenantProductCode"));
            Assert.Equal(1, await IndexCountAsync(db, "UX_OrderDigitalDeliveries_TenantOrderItem"));
            Assert.Equal(1, await ConstraintCountAsync(db, "CK_ProductDigitalConfigs_DeliveryType"));
            Assert.Equal(1, await ConstraintCountAsync(db, "CK_ProductDigitalConfigs_FileAsset"));
            Assert.Equal(1, await IndexCountAsync(db, "IX_ProductDigitalCodes_FreeClaim"));
            Assert.Equal(1, await IndexCountAsync(db, "IX_OrderDigitalDeliveries_TenantStatus"));
            Assert.Equal(1, await IndexCountAsync(db, "IX_OrderDigitalDeliveries_TenantOrder"));
            Assert.Equal("jsonb", await ColumnTypeAsync(db, "OrderDigitalDeliveries", "DeliveredItemsJson"));

            var migrations = db.Database.GetMigrations().ToList();
            var position = migrations.IndexOf(DigitalMigration);
            Assert.True(position > 0, $"{DigitalMigration} missing from the migration list.");
            var previousMigration = migrations[position - 1];

            var migrator = db.Database.GetService<IMigrator>();
            await migrator.MigrateAsync(previousMigration);
            Assert.Equal(0, await RelationCountAsync(db, "ProductDigitalConfigs"));
            Assert.Equal(0, await RelationCountAsync(db, "ProductDigitalCodes"));
            Assert.Equal(0, await RelationCountAsync(db, "OrderDigitalDeliveries"));

            await db.Database.MigrateAsync();
            Assert.Equal(1, await RelationCountAsync(db, "OrderDigitalDeliveries"));
            Assert.Equal(1, await IndexCountAsync(db, "UX_ProductDigitalCodes_TenantProductCode"));

            Assert.False(
                db.Database.HasPendingModelChanges(),
                "CrmDbContextModelSnapshot drifted from the entity model — regenerate the snapshot.");
        }
        finally
        {
            await DropDatabaseAsync(databaseName);
        }
    }

    private static async Task<int> RelationCountAsync(CrmDbContext db, string relation) =>
        await ScalarIntAsync(db, $"SELECT count(*) FROM pg_class WHERE relname = '{relation}' AND relkind = 'r'");

    private static async Task<int> ConstraintCountAsync(CrmDbContext db, string name) =>
        await ScalarIntAsync(db, $"SELECT count(*) FROM pg_constraint WHERE conname = '{name}'");

    private static async Task<int> IndexCountAsync(CrmDbContext db, string name) =>
        await ScalarIntAsync(
            db,
            "SELECT count(*) FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid " +
            $"WHERE c.relname = '{name}'");

    private static async Task<string?> ColumnTypeAsync(CrmDbContext db, string table, string column) =>
        await ScalarStringAsync(
            db,
            "SELECT data_type FROM information_schema.columns " +
            $"WHERE table_name = '{table}' AND column_name = '{column}'");

    private static async Task<string?> ScalarStringAsync(CrmDbContext db, string sql)
    {
        await using var command = db.Database.GetDbConnection().CreateCommand();
        command.CommandText = sql;
        await db.Database.OpenConnectionAsync();
        return Convert.ToString(await command.ExecuteScalarAsync(), CultureInfo.InvariantCulture);
    }

    private static async Task<int> ScalarIntAsync(CrmDbContext db, string sql)
    {
        await using var command = db.Database.GetDbConnection().CreateCommand();
        command.CommandText = sql;
        await db.Database.OpenConnectionAsync();
        return Convert.ToInt32(await command.ExecuteScalarAsync(), CultureInfo.InvariantCulture);
    }

    private static async Task<(string ConnectionString, string DatabaseName)> CreateThrowawayDatabaseAsync()
    {
        var maintenance = new DbConnectionStringBuilder
        {
            ConnectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable),
        };

        var databaseName = $"crm_v060_dig_{Guid.NewGuid():N}"[..28];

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
