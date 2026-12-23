using System.Data.Common;
using System.Diagnostics;
using System.Reflection;
using System.Security.Cryptography;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.Infrastructure.Persistence.Seeding;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Persistence;

public sealed class GlobalTaxonomySeederTests
{
    private const string _beforeMigration = "20261219120000_AddV090VariantsDigitalAndStaffExpiry";
    private static readonly int[] _expectedDepthCounts = [14, 56, 224];
    private static readonly int[] _expectedCounts = [62, 294, 1463, 9512];

    [PostgresFact]
    public async Task FreshFactory_SeedsExactCountsAndEmbeddedChecksums()
    {
        await using var factory = new CrmApiFactory();
        var timer = Stopwatch.StartNew();
        await TaxonomyTestSupport.EnsureSeededAsync(factory);
        timer.Stop();
        Console.WriteLine($"Global taxonomy seed/load plus factory startup observed: {timer.Elapsed.TotalMilliseconds:F1} ms (not isolated copy duration).");

        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        Assert.Equal(62, await db.GlobalUnits.CountAsync());
        Assert.Equal(294, await db.GlobalCategories.CountAsync());
        Assert.Equal(_expectedDepthCounts, await db.GlobalCategories.GroupBy(x => x.Depth).OrderBy(x => x.Key).Select(x => x.Count()).ToArrayAsync());
        Assert.Equal(1463, await db.GlobalCategoryAttributes.CountAsync());
        Assert.Equal(9512, await db.GlobalAttributeOptions.CountAsync());
        Assert.Equal(226, await db.GlobalCategoryAttributes.CountAsync(x => x.IsVariant));

        var seed = await db.GlobalTaxonomySeeds.SingleAsync();
        Assert.Equal("5.0.4", seed.DatasetVersion);
        var assembly = typeof(GlobalTaxonomySeeder).Assembly;
        Assert.Equal(Checksum(assembly, "TelegramCrm.Infrastructure.Persistence.SeedData.taxonomy.clean.json"), seed.TaxonomyChecksum);
        Assert.Equal(Checksum(assembly, "TelegramCrm.Infrastructure.Persistence.SeedData.units.clean.json"), seed.UnitsChecksum);
        using var metaCounts = System.Text.Json.JsonDocument.Parse(seed.MetaCounts);
        Assert.Equal(294, metaCounts.RootElement.GetProperty("categories_count").GetInt32());
        Assert.Equal(1463, metaCounts.RootElement.GetProperty("attributes_count").GetInt32());
        Assert.Equal(9512, metaCounts.RootElement.GetProperty("options_count").GetInt32());
        Assert.Equal(201, metaCounts.RootElement.GetProperty("brand_lists_count").GetInt32());
        Assert.Equal(62, metaCounts.RootElement.GetProperty("units_count").GetInt32());
    }

    [PostgresFact]
    public async Task AppliedSeed_SecondCallIsSingleSelectAndDoesNotWrite()
    {
        await using var factory = new CrmApiFactory();
        await TaxonomyTestSupport.EnsureSeededAsync(factory);
        var connectionString = factory.PostgresConnectionStringForTests;
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();
        var appliedAt = await ScalarAsync<DateTime>(connection, "SELECT \"AppliedAtUtc\" FROM \"GlobalTaxonomySeeds\"");

        var counter = new CommandCounter();
        var options = new DbContextOptionsBuilder<CrmDbContext>().UseNpgsql(connectionString).AddInterceptors(counter).Options;
        await using (var db = new CrmDbContext(options, new TenantContext()))
        {
            await new GlobalTaxonomySeeder(db, NullLogger<GlobalTaxonomySeeder>.Instance).SeedAsync();
        }

        Assert.Equal(1, counter.Selects);
        Assert.Equal(0, counter.Writes);
        Assert.Equal(appliedAt, await ScalarAsync<DateTime>(connection, "SELECT \"AppliedAtUtc\" FROM \"GlobalTaxonomySeeds\""));
        Assert.Equal(_expectedCounts, await TableCountsAsync(connection));
    }

    [PostgresFact]
    public async Task DeletedProofRow_ReseedKeepsUuidIdentityAndNaturalKeysUnique()
    {
        await using var factory = new CrmApiFactory();
        await TaxonomyTestSupport.EnsureSeededAsync(factory);
        var connectionString = factory.PostgresConnectionStringForTests;
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();
        var idsBefore = await RepresentativeIdsAsync(connection);
        await using (var delete = new NpgsqlCommand("DELETE FROM \"GlobalTaxonomySeeds\"", connection))
        {
            Assert.Equal(1, await delete.ExecuteNonQueryAsync());
        }

        using (var scope = factory.Services.CreateScope())
        {
            await scope.ServiceProvider.GetRequiredService<IGlobalTaxonomySeeder>().SeedAsync();
        }

        Assert.Equal(idsBefore, await RepresentativeIdsAsync(connection));
        Assert.Equal(_expectedCounts, await TableCountsAsync(connection));
        Assert.Equal(0, await ScalarAsync<int>(connection, "SELECT count(*) FROM (SELECT \"Code\" FROM \"GlobalUnits\" GROUP BY \"Code\" HAVING count(*) > 1) d"));
        Assert.Equal(0, await ScalarAsync<int>(connection, "SELECT count(*) FROM (SELECT \"Slug\" FROM \"GlobalCategories\" GROUP BY \"Slug\" HAVING count(*) > 1) d"));
        Assert.Equal(0, await ScalarAsync<int>(connection, "SELECT count(*) FROM (SELECT \"CategoryId\", \"Code\" FROM \"GlobalCategoryAttributes\" GROUP BY 1,2 HAVING count(*) > 1) d"));
        Assert.Equal(0, await ScalarAsync<int>(connection, "SELECT count(*) FROM (SELECT \"AttributeId\", \"Code\" FROM \"GlobalAttributeOptions\" GROUP BY 1,2 HAVING count(*) > 1) d"));
    }

    [PostgresFact]
    public async Task GlobalTaxonomyMigration_FreshDatabaseUpDownUpSucceeds()
    {
        var (connectionString, databaseName) = await CreateDatabaseAsync();
        try
        {
            var options = new DbContextOptionsBuilder<CrmDbContext>().UseNpgsql(connectionString).Options;
            await using var db = new CrmDbContext(options, new TenantContext());
            var migrator = db.GetService<IMigrator>();
            await migrator.MigrateAsync(_beforeMigration);
            await migrator.MigrateAsync();
            var seeder = new GlobalTaxonomySeeder(db, NullLogger<GlobalTaxonomySeeder>.Instance);
            await seeder.SeedAsync();
            Assert.Equal(1, await ScalarAsync<int>((NpgsqlConnection)db.Database.GetDbConnection(), "SELECT count(*) FROM \"GlobalTaxonomySeeds\""));
            await migrator.MigrateAsync(_beforeMigration);
            await migrator.MigrateAsync();
            await seeder.SeedAsync();
            Assert.Equal(1, await ScalarAsync<int>((NpgsqlConnection)db.Database.GetDbConnection(), "SELECT count(*) FROM \"GlobalTaxonomySeeds\""));
        }
        finally
        {
            await DropDatabaseAsync(databaseName);
        }
    }

    [PostgresFact]
    public async Task PopulatedV090Schema_UpDownUpPreservesProductAndVariantData()
    {
        await using var factory = new CrmApiFactory();
        using var scope = factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var migrator = db.GetService<IMigrator>();
        var connection = (NpgsqlConnection)db.Database.GetDbConnection();
        var tenantId = Guid.NewGuid();
        var categoryId = Guid.NewGuid();
        var productId = Guid.NewGuid();
        var variantId = Guid.NewGuid();
        var optionId = Guid.NewGuid();
        var specifications = "[{\"key\":\"material\",\"value\":\"wool\"},{\"key\":\"origin\",\"value\":\"local\"}]";

        await migrator.MigrateAsync(_beforeMigration);
        await connection.OpenAsync();
        try
        {
            await using (var command = new NpgsqlCommand(
                "INSERT INTO \"Tenants\" (\"Id\", \"Slug\", \"Name\", \"DefaultLanguage\", \"Currency\", \"IsActive\", \"FeatureFlags\", \"CreatedAt\", \"UpdatedAt\") VALUES (@id, @slug, @name, 'fa', 'IRT', true, '{}', now(), now()); " +
                "INSERT INTO \"Categories\" (\"Id\", \"TenantId\", \"Name\", \"Slug\", \"IsActive\", \"SpecificationTemplateJson\", \"CreatedAt\", \"UpdatedAt\") VALUES (@category, @id, 'Legacy category', 'legacy-category', true, '[]', now(), now()); " +
                "INSERT INTO \"Products\" (\"Id\", \"TenantId\", \"CategoryId\", \"Name\", \"Price\", \"Stock\", \"IsActive\", \"SpecificationsJson\", \"CreatedAt\", \"UpdatedAt\") VALUES (@product, @id, @category, 'Legacy product', 125.50, 17, true, @specifications::jsonb, now(), now()); " +
                "INSERT INTO \"ProductVariants\" (\"Id\", \"TenantId\", \"ProductId\", \"Label\", \"Price\", \"Stock\", \"IsActive\", \"SortOrder\", \"CreatedAt\", \"UpdatedAt\") VALUES (@variant, @id, @product, 'Legacy variant', 149.25, 6, true, 0, now(), now()); " +
                "INSERT INTO \"ProductVariantOptions\" (\"Id\", \"TenantId\", \"ProductVariantId\", \"Name\", \"Value\", \"SortOrder\", \"CreatedAt\", \"UpdatedAt\") VALUES (@option, @id, @variant, 'color', 'blue', 0, now(), now())", connection))
            {
                command.Parameters.AddWithValue("id", tenantId);
                command.Parameters.AddWithValue("slug", $"legacy-{tenantId:N}");
                command.Parameters.AddWithValue("name", "Legacy tenant");
                command.Parameters.AddWithValue("category", categoryId);
                command.Parameters.AddWithValue("product", productId);
                command.Parameters.AddWithValue("variant", variantId);
                command.Parameters.AddWithValue("option", optionId);
                command.Parameters.AddWithValue("specifications", specifications);
                Assert.Equal(5, await command.ExecuteNonQueryAsync());
            }

            specifications = await ScalarAsync<string>(connection, $"SELECT \"SpecificationsJson\" FROM \"Products\" WHERE \"Id\" = '{productId}'");
            var seeder = new GlobalTaxonomySeeder(db, NullLogger<GlobalTaxonomySeeder>.Instance);
            await migrator.MigrateAsync("20261223014618_AddV0110CustomSpecificationsAndGlobalCategoryBackfill");
            await AssertLegacyRowsAsync(connection, productId, variantId, optionId, specifications);
            await seeder.SeedAsync();
            await AssertSeededCountsAsync(connection);

            await migrator.MigrateAsync(_beforeMigration);
            await migrator.MigrateAsync("20261223014618_AddV0110CustomSpecificationsAndGlobalCategoryBackfill");
            await AssertLegacyRowsAsync(connection, productId, variantId, optionId, specifications);
            await seeder.SeedAsync();
            await AssertSeededCountsAsync(connection);
        }
        finally
        {
            await connection.CloseAsync();
        }
    }

    private static async Task AssertLegacyRowsAsync(NpgsqlConnection connection, Guid productId, Guid variantId, Guid optionId, string specifications)
    {
        await using (var command = new NpgsqlCommand(
            "SELECT \"GlobalCategoryId\" IS NULL, \"SpecificationsJson\" FROM \"Products\" WHERE \"Id\" = @product", connection))
        {
            command.Parameters.AddWithValue("product", productId);
            await using var reader = await command.ExecuteReaderAsync();
            Assert.True(await reader.ReadAsync());
            Assert.True(reader.GetBoolean(0));
            Assert.Equal(specifications, reader.GetString(1));
            Assert.False(await reader.ReadAsync());
        }

        Assert.Equal(1, await ScalarAsync<int>(connection, $"SELECT count(*) FROM \"ProductVariants\" WHERE \"Id\" = '{variantId}' AND \"Label\" = 'Legacy variant' AND \"Price\" = 149.25 AND \"Stock\" = 6"));
        Assert.Equal(1, await ScalarAsync<int>(connection, $"SELECT count(*) FROM \"ProductVariantOptions\" WHERE \"Id\" = '{optionId}' AND \"ProductVariantId\" = '{variantId}' AND \"Name\" = 'color' AND \"Value\" = 'blue'"));
    }

    private static async Task AssertSeededCountsAsync(NpgsqlConnection connection)
    {
        Assert.Equal(1, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalTaxonomySeeds\""));
        Assert.Equal(_expectedCounts, await TableCountsAsync(connection));
    }

    private static string Checksum(Assembly assembly, string name)
    {
        using var stream = assembly.GetManifestResourceStream(name)!;
        return Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant();
    }

    private static async Task<int[]> TableCountsAsync(NpgsqlConnection connection) =>
    [
        await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalUnits\""),
        await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalCategories\""),
        await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalCategoryAttributes\""),
        await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalAttributeOptions\"")
    ];

    private static async Task<Guid[]> RepresentativeIdsAsync(NpgsqlConnection connection) =>
    [
        await ScalarAsync<Guid>(connection, "SELECT \"Id\" FROM \"GlobalUnits\" ORDER BY \"Code\" LIMIT 1"),
        await ScalarAsync<Guid>(connection, "SELECT \"Id\" FROM \"GlobalCategories\" ORDER BY \"Slug\" LIMIT 1"),
        await ScalarAsync<Guid>(connection, "SELECT \"Id\" FROM \"GlobalCategoryAttributes\" ORDER BY \"Code\" LIMIT 1"),
        await ScalarAsync<Guid>(connection, "SELECT \"Id\" FROM \"GlobalAttributeOptions\" ORDER BY \"Code\" LIMIT 1")
    ];

    private static async Task<T> ScalarAsync<T>(NpgsqlConnection connection, string sql)
    {
        var openHere = connection.State != System.Data.ConnectionState.Open;
        if (openHere)
        {
            await connection.OpenAsync();
        }

        try
        {
            await using var command = new NpgsqlCommand(sql, connection);
            var value = await command.ExecuteScalarAsync();
            return value is T typed ? typed : (T)Convert.ChangeType(value!, typeof(T), System.Globalization.CultureInfo.InvariantCulture);
        }
        finally
        {
            if (openHere)
            {
                await connection.CloseAsync();
            }
        }
    }

    private static async Task<(string ConnectionString, string DatabaseName)> CreateDatabaseAsync()
    {
        var builder = new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable));
        var databaseName = $"crm_taxmig_{Guid.NewGuid():N}"[..27];
        await using var connection = new NpgsqlConnection(builder.ConnectionString);
        await connection.OpenAsync();
        await using (var command = new NpgsqlCommand($"CREATE DATABASE \"{databaseName}\"", connection))
        {
            await command.ExecuteNonQueryAsync();
        }
        builder.Database = databaseName;
        return (builder.ConnectionString, databaseName);
    }

    private static async Task DropDatabaseAsync(string databaseName)
    {
        var builder = new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable));
        await using var connection = new NpgsqlConnection(builder.ConnectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand($"DROP DATABASE IF EXISTS \"{databaseName}\" WITH (FORCE)", connection);
        await command.ExecuteNonQueryAsync();
    }

    private sealed class CommandCounter : DbCommandInterceptor
    {
        public int Selects { get; private set; }
        public int Writes { get; private set; }

        public override InterceptionResult<DbDataReader> ReaderExecuting(DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result)
        {
            Count(command.CommandText);
            return result;
        }

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            Count(command.CommandText);
            return ValueTask.FromResult(result);
        }

        private void Count(string text)
        {
            var normalized = text.TrimStart();
            if (normalized.StartsWith("SELECT", StringComparison.OrdinalIgnoreCase))
            {
                Selects++;
            }

            if (normalized.StartsWith("INSERT", StringComparison.OrdinalIgnoreCase) || normalized.StartsWith("UPDATE", StringComparison.OrdinalIgnoreCase) || normalized.StartsWith("DELETE", StringComparison.OrdinalIgnoreCase) || normalized.StartsWith("COPY", StringComparison.OrdinalIgnoreCase))
            {
                Writes++;
            }
        }
    }
}
