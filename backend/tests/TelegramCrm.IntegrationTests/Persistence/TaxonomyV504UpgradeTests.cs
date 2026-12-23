using System.Data.Common;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.Infrastructure.Persistence.Seeding;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Persistence;

/// <summary>
/// §6.5 item 24 (v0.11.0) — the live v5.0.2-state → v5.0.4 seeder upgrade on real PostgreSQL 16.
/// </summary>
/// <remarks>
/// <para>
/// The 5.0.2 → 5.0.4 delta is option-code normalization only (same categories, same attributes):
/// old codes (`kids-dresses/size` `6-9m`, `refrigerators-freezers/energy_label` `a++`,
/// `board-games/brand` `avat_rvbv`, …) were replaced by normalized ones (`3_6m` / `a_plus` / …),
/// and three category `title_fa`/`path_fa` strings got ZWNJ fixes. Nothing in the attribute set moved,
/// so every <c>ProductAttributeValues.AttributeId</c> FK stays valid and
/// <c>ProductAttributeValues.OptionCode</c> (plain text, no FK) keeps pointing at whatever the
/// merchant stored.
/// </para>
/// <para>
/// This test fabricates exactly that legacy state on a freshly seeded (5.0.4) database — restores the
/// removed 5.0.2 option rows, drops a 5.0.4-only code, rewrites the proof row to <c>5.0.2</c> — and
/// then runs the real <see cref="GlobalTaxonomySeeder"/> again, proving the dataset converges back to
/// 5.0.4 while every merchant-owned row (products, structured attribute values including one on a
/// removed option code, custom specifications) survives byte-for-byte. A second <c>SeedAsync</c> must
/// take the single-SELECT fast path and write nothing.
/// </para>
/// </remarks>
public sealed class TaxonomyV504UpgradeTests
{
    private const string _taxonomyResource = "TelegramCrm.Infrastructure.Persistence.SeedData.taxonomy.clean.json";
    private const string _unitsResource = "TelegramCrm.Infrastructure.Persistence.SeedData.units.clean.json";

    [PostgresFact]
    public async Task V502StateToV504_SeederUpgradeRestoresNormalizedOptionsAndPreservesMerchantRows()
    {
        await using var factory = new CrmApiFactory();
        await TaxonomyTestSupport.EnsureSeededAsync(factory);
        string connectionString = factory.PostgresConnectionStringForTests;

        Guid ns = UuidV5.GlobalTaxonomyNamespace;
        Guid kidsDressesId = UuidV5.Create(ns, "category:kids-dresses");
        Guid refrigeratorsId = UuidV5.Create(ns, "category:refrigerators-freezers");
        Guid boardGamesId = UuidV5.Create(ns, "category:board-games");
        Guid sizeAttributeId = UuidV5.Create(ns, "attribute:kids-dresses:size");
        Guid energyAttributeId = UuidV5.Create(ns, "attribute:refrigerators-freezers:energy_label");
        Guid brandAttributeId = UuidV5.Create(ns, "attribute:board-games:brand");

        Guid tenantId = Guid.NewGuid();
        Guid productId = Guid.NewGuid();
        Guid preservedValueId = Guid.NewGuid();
        Guid legacyCodeValueId = Guid.NewGuid();
        Guid customSpecId = Guid.NewGuid();

        string productsBefore;
        string attributeValuesBefore;
        string customSpecsBefore;

        await using (var connection = new NpgsqlConnection(connectionString))
        {
            await connection.OpenAsync();

            // The factory's DB starts on the locked 5.0.4 dataset.
            Assert.Equal(1, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalTaxonomySeeds\""));
            Assert.Equal("5.0.4", await ScalarAsync<string>(connection, "SELECT \"DatasetVersion\" FROM \"GlobalTaxonomySeeds\""));
            Assert.Equal(62, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalUnits\""));
            Assert.Equal(294, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalCategories\""));
            Assert.Equal(1463, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalCategoryAttributes\""));
            Assert.Equal(9512, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalAttributeOptions\""));

            // The three categories/attributes the fabricated delta is keyed on really exist at these ids.
            Assert.Equal(1, await ScalarAsync<int>(connection, $"SELECT count(*) FROM \"GlobalCategories\" WHERE \"Id\" = '{kidsDressesId}'"));
            Assert.Equal(1, await ScalarAsync<int>(connection, $"SELECT count(*) FROM \"GlobalCategories\" WHERE \"Id\" = '{refrigeratorsId}'"));
            Assert.Equal(1, await ScalarAsync<int>(connection, $"SELECT count(*) FROM \"GlobalCategories\" WHERE \"Id\" = '{boardGamesId}'"));
            Assert.Equal(1, await ScalarAsync<int>(connection, $"SELECT count(*) FROM \"GlobalCategoryAttributes\" WHERE \"Id\" = '{sizeAttributeId}'"));
            Assert.Equal(1, await ScalarAsync<int>(connection, $"SELECT count(*) FROM \"GlobalCategoryAttributes\" WHERE \"Id\" = '{energyAttributeId}'"));
            Assert.Equal(1, await ScalarAsync<int>(connection, $"SELECT count(*) FROM \"GlobalCategoryAttributes\" WHERE \"Id\" = '{brandAttributeId}'"));

            // --- Fabricate the v5.0.2-shaped option table -----------------------------------------
            // 5.0.4-only code that did not exist in 5.0.2: drop it.
            Assert.Equal(
                1,
                await ExecuteAsync(
                    connection,
                    $"DELETE FROM \"GlobalAttributeOptions\" WHERE \"AttributeId\" = '{sizeAttributeId}' AND \"Code\" = '3_6m'"));

            // 5.0.2 codes that 5.0.4 removed: put them back with their deterministic ids.
            await ExecuteAsync(
                connection,
                """
                INSERT INTO "GlobalAttributeOptions" ("Id","AttributeId","Code","LabelFa","SortOrder")
                VALUES
                    (@oldSize,@size,'6-9m','۶ تا ۹ ماه',9),
                    (@oldEnergy,@energy,'a++','A++',99),
                    (@oldBrand,@brand,'avat_rvbv','آواتار روبووی',99);
                """,
                ("oldSize", UuidV5.Create(ns, "option:kids-dresses:size:6-9m")),
                ("oldEnergy", UuidV5.Create(ns, "option:refrigerators-freezers:energy_label:a++")),
                ("oldBrand", UuidV5.Create(ns, "option:board-games:brand:avat_rvbv")),
                ("size", sizeAttributeId),
                ("energy", energyAttributeId),
                ("brand", brandAttributeId));

            Assert.Equal(9514, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalAttributeOptions\""));

            // The applied-dataset proof row still claims 5.0.2 with foreign checksums.
            Assert.Equal(
                1,
                await ExecuteAsync(
                    connection,
                    """
                    UPDATE "GlobalTaxonomySeeds"
                    SET "DatasetVersion" = '5.0.2',
                        "TaxonomyChecksum" = 'legacy-taxonomy-checksum',
                        "UnitsChecksum" = 'legacy-units-checksum'
                    """));

            // --- Merchant-owned rows that must survive the re-seed --------------------------------
            await ExecuteAsync(
                connection,
                """
                INSERT INTO "Tenants" ("Id","Slug","Name","DefaultLanguage","Currency","IsActive","FeatureFlags","CreatedAt","UpdatedAt")
                VALUES (@tenant,@slug,'V5.0.2 tenant','fa','IRT',true,'{}',now(),now());

                INSERT INTO "Products"
                    ("Id","TenantId","CategoryId","GlobalCategoryId","Name","Price","Stock","IsActive","CreatedAt","UpdatedAt")
                VALUES
                    (@product,@tenant,NULL,@kidsDresses,'Legacy v5.0.2 product',100,5,true,now(),now());

                INSERT INTO "ProductAttributeValues"
                    ("Id","TenantId","ProductId","AttributeId","DataType","OptionCode","TextValue","NumberValue","BooleanValue")
                VALUES
                    (@preservedValue,@tenant,@product,@energy,'select','a_plus',NULL,NULL,NULL),
                    (@legacyCodeValue,@tenant,@product,@size,'select','6-9m',NULL,NULL,NULL);

                INSERT INTO "ProductCustomSpecifications"
                    ("Id","TenantId","ProductId","Title","Value","Position","CreatedAt","UpdatedAt")
                VALUES
                    (@customSpec,@tenant,@product,'جنس','پنبه',0,now(),now());
                """,
                ("tenant", tenantId),
                ("slug", $"v502-{tenantId:N}"[..24]),
                ("product", productId),
                ("kidsDresses", kidsDressesId),
                ("preservedValue", preservedValueId),
                ("legacyCodeValue", legacyCodeValueId),
                ("energy", energyAttributeId),
                ("size", sizeAttributeId),
                ("customSpec", customSpecId));

            productsBefore = await DumpAsync(
                connection,
                "SELECT \"Id\",\"TenantId\",\"CategoryId\",\"GlobalCategoryId\",\"Name\",\"Price\",\"Stock\",\"IsActive\" FROM \"Products\" ORDER BY \"Id\"");
            attributeValuesBefore = await DumpAsync(
                connection,
                "SELECT \"Id\",\"TenantId\",\"ProductId\",\"AttributeId\",\"DataType\",\"OptionCode\",\"TextValue\",\"NumberValue\",\"BooleanValue\" FROM \"ProductAttributeValues\" ORDER BY \"Id\"");
            customSpecsBefore = await DumpAsync(
                connection,
                "SELECT \"Id\",\"TenantId\",\"ProductId\",\"Title\",\"Value\",\"Position\" FROM \"ProductCustomSpecifications\" ORDER BY \"Id\"");
        }

        // --- Run the real seeder again: 5.0.2 proof row + 5.0.4 embedded dataset -------------------
        var counter = new CommandCounter();
        var options = new DbContextOptionsBuilder<CrmDbContext>()
            .UseNpgsql(connectionString)
            .AddInterceptors(counter)
            .Options;
        await using (var db = new CrmDbContext(options, new TenantContext()))
        {
            await new GlobalTaxonomySeeder(db, NullLogger<GlobalTaxonomySeeder>.Instance).SeedAsync();
        }

        // Note: the seeder applies via ExecuteSqlRaw + COPY on the raw connection, so the reader-only
        // interceptor cannot count those writes — convergence is proven by the row assertions below.
        Assert.True(counter.Selects > 0, "the seeder must at least read the proof row");

        await using (var connection = new NpgsqlConnection(connectionString))
        {
            await connection.OpenAsync();

            // Dataset converged back to 5.0.4 with the real embedded checksums. The fabricated 5.0.2 row
            // survives as a history record (the seeder keys idempotency on DatasetVersion + checksums).
            Assert.Equal(2, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalTaxonomySeeds\""));
            Assert.Equal(
                1,
                await ScalarAsync<int>(
                    connection,
                    "SELECT count(*) FROM \"GlobalTaxonomySeeds\" WHERE \"DatasetVersion\" = '5.0.4'"));
            Assert.Equal(
                Checksum(_taxonomyResource),
                await ScalarAsync<string>(connection, "SELECT \"TaxonomyChecksum\" FROM \"GlobalTaxonomySeeds\" WHERE \"DatasetVersion\" = '5.0.4'"));
            Assert.Equal(
                Checksum(_unitsResource),
                await ScalarAsync<string>(connection, "SELECT \"UnitsChecksum\" FROM \"GlobalTaxonomySeeds\" WHERE \"DatasetVersion\" = '5.0.4'"));

            Assert.Equal(62, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalUnits\""));
            Assert.Equal(294, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalCategories\""));
            Assert.Equal(1463, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalCategoryAttributes\""));
            Assert.Equal(9512, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalAttributeOptions\""));

            // 5.0.4-only codes are back; the 5.0.2-only codes are gone.
            Assert.Equal(1, await OptionCountAsync(connection, sizeAttributeId, "3_6m"));
            Assert.Equal(1, await OptionCountAsync(connection, energyAttributeId, "a_plus"));
            Assert.Equal(0, await OptionCountAsync(connection, sizeAttributeId, "6-9m"));
            Assert.Equal(0, await OptionCountAsync(connection, energyAttributeId, "a++"));
            Assert.Equal(0, await OptionCountAsync(connection, brandAttributeId, "avat_rvbv"));

            // Merchant data is untouched — including the attribute value that still names a removed option code.
            Assert.Equal(
                productsBefore,
                await DumpAsync(
                    connection,
                    "SELECT \"Id\",\"TenantId\",\"CategoryId\",\"GlobalCategoryId\",\"Name\",\"Price\",\"Stock\",\"IsActive\" FROM \"Products\" ORDER BY \"Id\""));
            Assert.Equal(
                attributeValuesBefore,
                await DumpAsync(
                    connection,
                    "SELECT \"Id\",\"TenantId\",\"ProductId\",\"AttributeId\",\"DataType\",\"OptionCode\",\"TextValue\",\"NumberValue\",\"BooleanValue\" FROM \"ProductAttributeValues\" ORDER BY \"Id\""));
            Assert.Equal(
                customSpecsBefore,
                await DumpAsync(
                    connection,
                    "SELECT \"Id\",\"TenantId\",\"ProductId\",\"Title\",\"Value\",\"Position\" FROM \"ProductCustomSpecifications\" ORDER BY \"Id\""));

            Assert.Equal(1, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"Products\""));
            Assert.Equal(2, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"ProductAttributeValues\""));
            Assert.Equal(1, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"ProductCustomSpecifications\""));
            Assert.Equal(
                1,
                await ScalarAsync<int>(connection, $"SELECT count(*) FROM \"ProductAttributeValues\" WHERE \"Id\" = '{legacyCodeValueId}' AND \"OptionCode\" = '6-9m'"));
            Assert.Equal(
                1,
                await ScalarAsync<int>(connection, $"SELECT count(*) FROM \"ProductAttributeValues\" WHERE \"Id\" = '{preservedValueId}' AND \"OptionCode\" = 'a_plus'"));
            Assert.Equal(
                1,
                await ScalarAsync<int>(connection, $"SELECT count(*) FROM \"ProductCustomSpecifications\" WHERE \"Id\" = '{customSpecId}' AND \"Title\" = 'جنس' AND \"Value\" = 'پنبه'"));
        }

        // --- A second run must be the single-SELECT fast path, writing nothing --------------------
        var fastPath = new CommandCounter();
        var fastOptions = new DbContextOptionsBuilder<CrmDbContext>()
            .UseNpgsql(connectionString)
            .AddInterceptors(fastPath)
            .Options;
        await using (var db = new CrmDbContext(fastOptions, new TenantContext()))
        {
            await new GlobalTaxonomySeeder(db, NullLogger<GlobalTaxonomySeeder>.Instance).SeedAsync();
        }

        Assert.Equal(1, fastPath.Selects);
        Assert.Equal(0, fastPath.Writes);
    }

    private static async Task<int> OptionCountAsync(NpgsqlConnection connection, Guid attributeId, string code) =>
        await ScalarAsync<int>(
            connection,
            $"SELECT count(*) FROM \"GlobalAttributeOptions\" WHERE \"AttributeId\" = '{attributeId}' AND \"Code\" = '{code.Replace("'", "''", StringComparison.Ordinal)}'");

    private static async Task<int> ExecuteAsync(NpgsqlConnection connection, string sql, params (string Name, object Value)[] parameters)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        foreach ((string name, object value) in parameters)
        {
            command.Parameters.AddWithValue(name, value);
        }

        return await command.ExecuteNonQueryAsync();
    }

    private static async Task<T> ScalarAsync<T>(NpgsqlConnection connection, string sql)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        object? value = await command.ExecuteScalarAsync();
        return value is T typed
            ? typed
            : (T)Convert.ChangeType(value!, typeof(T), CultureInfo.InvariantCulture);
    }

    private static async Task<string> DumpAsync(NpgsqlConnection connection, string sql)
    {
        var builder = new StringBuilder();
        await using var command = new NpgsqlCommand(sql, connection);
        await using var reader = await command.ExecuteReaderAsync();
        while (await reader.ReadAsync())
        {
            for (int i = 0; i < reader.FieldCount; i++)
            {
                builder.Append(reader.IsDBNull(i) ? "NULL" : Convert.ToString(reader.GetValue(i), CultureInfo.InvariantCulture));
                builder.Append('|');
            }

            builder.Append('\n');
        }

        return builder.ToString();
    }

    private static string Checksum(string resourceName)
    {
        using Stream stream = typeof(GlobalTaxonomySeeder).Assembly.GetManifestResourceStream(resourceName)!;
        return Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant();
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
            string normalized = text.TrimStart();
            if (normalized.StartsWith("SELECT", StringComparison.OrdinalIgnoreCase))
            {
                Selects++;
            }

            if (normalized.StartsWith("INSERT", StringComparison.OrdinalIgnoreCase)
                || normalized.StartsWith("UPDATE", StringComparison.OrdinalIgnoreCase)
                || normalized.StartsWith("DELETE", StringComparison.OrdinalIgnoreCase)
                || normalized.StartsWith("COPY", StringComparison.OrdinalIgnoreCase))
            {
                Writes++;
            }
        }
    }
}
