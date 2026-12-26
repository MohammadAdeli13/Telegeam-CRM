using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.Infrastructure.Persistence.Seeding;
using TelegramCrm.Infrastructure.Taxonomy;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Persistence;

/// <summary>
/// §3.8 / §6.5 item 24 — the required real-PostgreSQL v0.10.0 → v0.11.0 upgrade regression test.
/// </summary>
/// <remarks>
/// Rebuilds the legacy state a v0.10.0 database carries into the M1 DDL — the 5 removed monitor/TV
/// attribute keys with <c>ProductAttributeValues</c> rows, an unlinked product with legacy
/// <c>SpecificationsJson</c>, a structured-leaf product with legacy JSON that must NOT be copied — and
/// then runs the real sequence: M1 migration → v5.0.4 seeder → M1.0–M1.5 pipeline. Asserts zero errors,
/// <c>other-products</c> linkage, D3 clause 1/2 outcomes, removed-key deletion, <c>SET NOT NULL</c>, and
/// that a second pipeline run is a no-op.
/// </remarks>
public sealed class TaxonomyUpgradeRegressionTests
{
    private const string _preUpgradeMigration = "20261220120000_AddV010GlobalTaxonomy";

    [PostgresFact]
    public async Task V010ToV0110Upgrade_BackfillsMigratesCleansAndLocksGlobalCategoryId()
    {
        var (connectionString, databaseName) = await CreateDatabaseAsync();
        try
        {
            var options = new DbContextOptionsBuilder<CrmDbContext>().UseNpgsql(connectionString).Options;
            await using var db = new CrmDbContext(options, new TenantContext());
            var migrator = db.GetService<IMigrator>();

            // v0.10.0 schema + the legacy (v4.0.4-shaped) rows: monitors/tvs leaves at their
            // deterministic UUIDv5 ids and the 5 attributes v5.0.4 drops.
            await migrator.MigrateAsync(_preUpgradeMigration);

            var connection = (NpgsqlConnection)db.Database.GetDbConnection();
            await connection.OpenAsync();

            Guid ns = UuidV5.GlobalTaxonomyNamespace;
            Guid monitorsId = UuidV5.Create(ns, "category:monitors");
            Guid tvsId = UuidV5.Create(ns, "category:tvs");
            Guid monitorPanelId = UuidV5.Create(ns, "attribute:monitors:panel_type");
            Guid monitorRefreshId = UuidV5.Create(ns, "attribute:monitors:refresh_hz");
            Guid monitorResolutionId = UuidV5.Create(ns, "attribute:monitors:resolution");
            Guid tvPanelId = UuidV5.Create(ns, "attribute:tvs:panel_type");
            Guid tvResolutionId = UuidV5.Create(ns, "attribute:tvs:resolution");

            Guid tenantId = Guid.NewGuid();
            Guid categoryId = Guid.NewGuid();
            Guid unlinkedProductId = Guid.NewGuid();
            Guid monitorsProductId = Guid.NewGuid();
            Guid tvsProductId = Guid.NewGuid();
            Guid customerId = Guid.NewGuid();
            Guid orderId = Guid.NewGuid();
            Guid draftId = Guid.NewGuid();

            await ExecuteAsync(
                connection,
                """
                INSERT INTO "GlobalCategories" ("Id","Slug","ParentId","TitleFa","PathFa","Depth","SortOrder")
                VALUES (@monitors,'monitors',NULL,'مانیتور','مانیتور',3,0),
                       (@tvs,'tvs',NULL,'تلویزیون','تلویزیون',3,0);
                """,
                ("monitors", monitorsId),
                ("tvs", tvsId));

            await ExecuteAsync(
                connection,
                """
                INSERT INTO "GlobalCategoryAttributes"
                    ("Id","CategoryId","Code","TitleFa","GroupFa","DataType","UnitCode",
                     "IsRequired","IsFilterable","IsComparable","IsVariant","IsSpecVeto","SortOrder")
                VALUES
                    (@a1, @monitors, 'panel_type', 'نوع پنل', 'عمومی', 'select', NULL, false, false, false, false, false, 1),
                    (@a2, @monitors, 'refresh_hz', 'نرخ نوسازی', 'عمومی', 'number', NULL, false, false, false, false, false, 2),
                    (@a3, @monitors, 'resolution', 'رزولوشن', 'عمومی', 'select', NULL, false, false, false, false, false, 3),
                    (@a4, @tvs, 'panel_type', 'نوع پنل', 'عمومی', 'select', NULL, false, false, false, false, false, 1),
                    (@a5, @tvs, 'resolution', 'رزولوشن', 'عمومی', 'select', NULL, false, false, false, false, false, 2);
                """,
                ("a1", monitorPanelId),
                ("a2", monitorRefreshId),
                ("a3", monitorResolutionId),
                ("a4", tvPanelId),
                ("a5", tvResolutionId),
                ("monitors", monitorsId),
                ("tvs", tvsId));

            await ExecuteAsync(
                connection,
                """
                INSERT INTO "GlobalTaxonomySeeds"
                    ("DatasetVersion","TaxonomyChecksum","UnitsChecksum","AppliedAtUtc","MetaCounts")
                VALUES ('4.0.4','legacy-tax','legacy-units', now(), '{}'::jsonb);
                """);

            await ExecuteAsync(
                connection,
                """
                INSERT INTO "Tenants" ("Id","Slug","Name","DefaultLanguage","Currency","IsActive","FeatureFlags","CreatedAt","UpdatedAt")
                VALUES (@tenant,@slug,'Legacy tenant','fa','IRT',true,'{}',now(),now());
                INSERT INTO "Categories" ("Id","TenantId","Name","Slug","IsActive","SpecificationTemplateJson","CreatedAt","UpdatedAt")
                VALUES (@category,@tenant,'Legacy category','legacy-category',true,'[]',now(),now());
                """,
                ("tenant", tenantId),
                ("slug", $"lgu-{tenantId:N}"[..24]),
                ("category", categoryId));

            // Product A — unlinked (GlobalCategoryId NULL) with legacy SpecificationsJson.
            // The JSON is a mix of valid rows, malformed/blank/overflow rows and duplicate titles, plus
            // a title equal to a real attribute code (proving no attribute-code filter applies).
            string validFirst = "{\"key\":\"  جنس  \",\"value\":\"  پنبه  \"}";
            string blankKey = "{\"key\":\"   \",\"value\":\"بدون عنوان\"}";
            string blankValue = "{\"key\":\"سایز\",\"value\":\"   \"}";
            string longTitle = "{\"key\":\"" + new string('ت', 81) + "\",\"value\":\"x\"}";
            string longValue = "{\"key\":\"توضیح\",\"value\":\"" + new string('م', 501) + "\"}";
            string duplicateTitle = "{\"key\":\"جنس\",\"value\":\"دوم\"}";
            string malformed = "\"not-an-object\"";
            string attributeCodeTitle = "{\"key\":\"panel_type\",\"value\":\"ips\"}";
            string extra1 = "{\"key\":\"ردیف ۹\",\"value\":\"v9\"}";

            // Ordinals 1..20 are read (ord <= 20); ordinals 21..24 are valid but overflow the cap.
            string[] firstTwenty =
            [
                validFirst, blankKey, blankValue, longTitle, longValue, duplicateTitle, malformed,
                attributeCodeTitle, extra1,
                "{\"key\":\"ردیف ۱۰\",\"value\":\"v10\"}",
                "{\"key\":\"ردیف ۱۱\",\"value\":\"v11\"}",
                "{\"key\":\"ردیف ۱۲\",\"value\":\"v12\"}",
                "{\"key\":\"ردیف ۱۳\",\"value\":\"v13\"}",
                "{\"key\":\"ردیف ۱۴\",\"value\":\"v14\"}",
                "{\"key\":\"ردیف ۱۵\",\"value\":\"v15\"}",
                "{\"key\":\"ردیف ۱۶\",\"value\":\"v16\"}",
                "{\"key\":\"ردیف ۱۷\",\"value\":\"v17\"}",
                "{\"key\":\"ردیف ۱۸\",\"value\":\"v18\"}",
                "{\"key\":\"ردیف ۱۹\",\"value\":\"v19\"}",
                "{\"key\":\"ردیف ۲۰\",\"value\":\"v20\"}",
            ];
            string overflow = "{\"key\":\"ردیف ۲۱\",\"value\":\"v21\"}";
            string unlinkedSpecs = "[" + string.Join(",", firstTwenty) + "," + overflow + "]";

            // Product B/C — linked to a structured leaf (monitors / tvs) holding PAVs on the removed
            // keys, plus legacy SpecificationsJson that D3 clause 2 says must NOT be copied.
            string structuredSpecs = "[{\"key\":\"گارانتی\",\"value\":\"۱۸ ماه\"}]";

            await ExecuteAsync(
                connection,
                """
                INSERT INTO "Products"
                    ("Id","TenantId","CategoryId","Name","Price","Stock","IsActive","SpecificationsJson","CreatedAt","UpdatedAt")
                VALUES
                    (@unlinked,@tenant,@category,'Legacy unlinked product',100,5,true,@unlinkedSpecs::jsonb,now(),now()),
                    (@monitorsProduct,@tenant,@category,'Legacy monitor product',200,5,true,@structuredSpecs::jsonb,now(),now()),
                    (@tvsProduct,@tenant,@category,'Legacy tv product',300,5,true,@structuredSpecs::jsonb,now(),now());
                UPDATE "Products" SET "GlobalCategoryId" = @monitors WHERE "Id" = @monitorsProduct;
                UPDATE "Products" SET "GlobalCategoryId" = @tvs WHERE "Id" = @tvsProduct;
                """,
                ("unlinked", unlinkedProductId),
                ("monitorsProduct", monitorsProductId),
                ("tvsProduct", tvsProductId),
                ("tenant", tenantId),
                ("category", categoryId),
                ("monitors", monitorsId),
                ("tvs", tvsId),
                ("unlinkedSpecs", unlinkedSpecs),
                ("structuredSpecs", structuredSpecs));

            await ExecuteAsync(
                connection,
                """
                INSERT INTO "Customers" ("Id","TenantId","TelegramUserId","CreatedAt","UpdatedAt")
                VALUES (@customer,@tenant,992001,now(),now());
                INSERT INTO "Orders"
                    ("Id","TenantId","CustomerId","Status","PaymentMethod","PaymentStatus",
                     "TotalAmount","Currency","PlacedAt","CreatedAt","UpdatedAt")
                VALUES
                    (@order,@tenant,@customer,'Pending','CardToCard','AwaitingReceipt',
                     1000,'IRT',now(),now(),now());
                INSERT INTO "ProductDrafts"
                    ("Id","CreatedAt","UpdatedAt","TenantId","CategoryId","SessionId","SourceChatId",
                     "SourceMessageIds","FirstMessageId","Caption","MediaJson","Title","Price","Status","ExpiresAt")
                VALUES
                    (@draft,now(),now(),@tenant,@category,@session,-5550000001,ARRAY[992001]::integer[],
                     992001,'Legacy draft','[]'::jsonb,'Legacy draft',1000,'ready',now() + interval '1 day');
                """,
                ("customer", customerId),
                ("order", orderId),
                ("draft", draftId),
                ("tenant", tenantId),
                ("category", categoryId),
                ("session", Guid.NewGuid()));

            await ExecuteAsync(
                connection,
                """
                INSERT INTO "ProductAttributeValues"
                    ("Id","TenantId","ProductId","AttributeId","DataType","OptionCode","NumberValue")
                VALUES
                    (gen_random_uuid(),@tenant,@monitorsProduct,@monitorPanel,'select','ips',NULL),
                    (gen_random_uuid(),@tenant,@monitorsProduct,@monitorRefresh,'number',NULL,144),
                    (gen_random_uuid(),@tenant,@monitorsProduct,@monitorResolution,'select','4k',NULL),
                    (gen_random_uuid(),@tenant,@tvsProduct,@tvPanel,'select','led',NULL),
                    (gen_random_uuid(),@tenant,@tvsProduct,@tvResolution,'select','4k',NULL);
                """,
                ("tenant", tenantId),
                ("monitorsProduct", monitorsProductId),
                ("tvsProduct", tvsProductId),
                ("monitorPanel", monitorPanelId),
                ("monitorRefresh", monitorRefreshId),
                ("monitorResolution", monitorResolutionId),
                ("tvPanel", tvPanelId),
                ("tvResolution", tvResolutionId));

            // Legacy state proven before the upgrade: 5 removed-key PAVs, NULL link on product A.
            Assert.Equal(5, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"ProductAttributeValues\""));
            Assert.Equal(1, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"Products\" WHERE \"GlobalCategoryId\" IS NULL"));

            // The pipeline owns its connection for the session advisory lock; release the test's handle.
            await connection.CloseAsync();

            // M1 migration (DDL only) → pipeline in the locked order
            // (M1.0 delete removed-key PAVs → seed 5.0.4 → M1.3 → M1.4 → M1.5), exactly the production path.
            await migrator.MigrateAsync("20261223014618_AddV0110CustomSpecificationsAndGlobalCategoryBackfill");
            var seeder = new GlobalTaxonomySeeder(db, NullLogger<GlobalTaxonomySeeder>.Instance);
            var pipeline = new TaxonomyBackfillPipeline(db, seeder, NullLogger<TaxonomyBackfillPipeline>.Instance);
            await pipeline.RunAsync();
            await migrator.MigrateAsync();

            // H4 proof: M1.0 ran BEFORE the seeder and deleted the 5 seeded removed-key rows itself.
            // Had the seed run first, FK_ProductAttributeValues_Attribute ON DELETE CASCADE would
            // already have removed them and M1.0 would have reported 0.
            Assert.Equal(5, pipeline.RemovedAttributeValueCount);

            await connection.OpenAsync();

            Guid otherProductsId = await ScalarAsync<Guid>(
                connection,
                "SELECT \"Id\" FROM \"GlobalCategories\" WHERE \"Slug\" = 'other-products'");

            // M1.3 — every formerly-NULL product is linked to other-products.
            Assert.Equal(otherProductsId, await ScalarAsync<Guid>(
                connection,
                $"SELECT \"GlobalCategoryId\" FROM \"Products\" WHERE \"Id\" = '{unlinkedProductId}'"));
            Assert.Equal(otherProductsId, await ScalarAsync<Guid>(
                connection,
                "SELECT \"GlobalCategoryId\" FROM \"Products\" WHERE \"Name\" = 'Legacy unlinked product'"));

            // M1.0 — all 5 removed-key PAVs are gone; the structured products keep their leaf link.
            Assert.Equal(0, await ScalarAsync<int>(
                connection,
                "SELECT count(*) FROM \"ProductAttributeValues\""));
            Assert.Equal(monitorsId, await ScalarAsync<Guid>(
                connection,
                $"SELECT \"GlobalCategoryId\" FROM \"Products\" WHERE \"Id\" = '{monitorsProductId}'"));
            Assert.Equal(tvsId, await ScalarAsync<Guid>(
                connection,
                $"SELECT \"GlobalCategoryId\" FROM \"Products\" WHERE \"Id\" = '{tvsProductId}'"));

            // The 5 legacy attributes themselves are removed by the v5.0.4 seeder cleanup.
            Assert.Equal(0, await ScalarAsync<int>(
                connection,
                "SELECT count(*) FROM \"GlobalCategoryAttributes\" WHERE \"Code\" IN ('panel_type','refresh_hz','resolution')"));

            // M1.4 — D3 clause 1: 14 valid rows survive (ord ≤ 20, malformed/blank/overflow dropped,
            // duplicate title keeps the first occurrence), in array order, trimmed, dense 0..13.
            Assert.Equal(14, await ScalarAsync<int>(
                connection,
                $"SELECT count(*) FROM \"ProductCustomSpecifications\" WHERE \"ProductId\" = '{unlinkedProductId}'"));
            Assert.Equal(0, await ScalarAsync<int>(
                connection,
                "SELECT count(*) FROM \"ProductCustomSpecifications\" WHERE \"Position\" >= 20 " +
                "OR char_length(\"Title\") NOT BETWEEN 1 AND 80 OR char_length(\"Value\") > 500"));

            await using (var reader = await new NpgsqlCommand(
                $"SELECT \"Title\", \"Value\", \"Position\" FROM \"ProductCustomSpecifications\" " +
                $"WHERE \"ProductId\" = '{unlinkedProductId}' ORDER BY \"Position\"", connection).ExecuteReaderAsync())
            {
                var rows = new List<(string Title, string Value, int Position)>();
                while (await reader.ReadAsync())
                {
                    rows.Add((reader.GetString(0), reader.GetString(1), reader.GetInt32(2)));
                }

                Assert.Equal(14, rows.Count);
                Assert.Equal(("جنس", "پنبه", 0), rows[0]);
                Assert.Equal(("panel_type", "ips", 1), rows[1]);
                Assert.Equal(("ردیف ۹", "v9", 2), rows[2]);
                Assert.Equal(("ردیف ۱۰", "v10", 3), rows[3]);
                Assert.Equal(("ردیف ۱۱", "v11", 4), rows[4]);
                Assert.Equal(("ردیف ۱۲", "v12", 5), rows[5]);
                Assert.Equal(("ردیف ۱۳", "v13", 6), rows[6]);
                Assert.Equal(("ردیف ۱۴", "v14", 7), rows[7]);
                Assert.Equal(("ردیف ۱۵", "v15", 8), rows[8]);
                Assert.Equal(("ردیف ۱۶", "v16", 9), rows[9]);
                Assert.Equal(("ردیف ۱۷", "v17", 10), rows[10]);
                Assert.Equal(("ردیف ۱۸", "v18", 11), rows[11]);
                Assert.Equal(("ردیف ۱۹", "v19", 12), rows[12]);
                Assert.Equal(("ردیف ۲۰", "v20", 13), rows[13]);

                Assert.DoesNotContain(rows, r => r.Title == "ردیف ۲۱");
                Assert.DoesNotContain(rows, r => r.Value == "دوم");
                Assert.All(rows, r => Assert.Equal(r.Title.Trim(), r.Title));
                Assert.All(rows, r => Assert.Equal(r.Value.Trim(), r.Value));
            }

            // D3 clause 2: structured-leaf products never get custom specs from legacy JSON.
            Assert.Equal(0, await ScalarAsync<int>(
                connection,
                $"SELECT count(*) FROM \"ProductCustomSpecifications\" WHERE \"ProductId\" IN ('{monitorsProductId}','{tvsProductId}')"));

            // M2 — GlobalCategoryId stays NOT NULL and legacy columns/table are physically gone.
            Assert.Equal("NO", await ScalarAsync<string>(
                connection,
                "SELECT is_nullable FROM information_schema.columns " +
                "WHERE table_schema = 'public' AND table_name = 'Products' AND column_name = 'GlobalCategoryId'"));
            Assert.Equal(0, await ScalarAsync<int>(
                connection,
                "SELECT count(*) FROM information_schema.columns " +
                "WHERE table_schema = 'public' AND table_name = 'Products' AND column_name IN ('CategoryId','SpecificationsJson')"));
            Assert.Equal(0, await ScalarAsync<int>(
                connection,
                "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'Categories'"));

            // Existing orders and drafts survive the destructive drops with their data and links intact.
            Assert.Equal(1, await ScalarAsync<int>(
                connection,
                $"SELECT count(*) FROM \"Orders\" WHERE \"Id\" = '{orderId}' AND \"TenantId\" = '{tenantId}' AND \"TotalAmount\" = 1000"));
            Assert.Equal(1, await ScalarAsync<int>(
                connection,
                $"SELECT count(*) FROM \"ProductDrafts\" WHERE \"Id\" = '{draftId}' AND \"TenantId\" = '{tenantId}' AND \"Title\" = 'Legacy draft' AND \"Price\" = 1000 AND \"GlobalCategoryId\" IS NULL"));
            Assert.Equal(3, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"Products\""));
            Assert.Equal(0, await ScalarAsync<int>(
                connection,
                "SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ProductDrafts' AND column_name = 'CategoryId'"));
            Assert.Equal(14, await ScalarAsync<int>(
                connection,
                "SELECT count(*) FROM \"ProductCustomSpecifications\" WHERE \"ProductId\" = '" + unlinkedProductId + "'"));

            // The v5.0.4 seed proof row exists and the dataset counts hold.
            Assert.Equal(1, await ScalarAsync<int>(
                connection,
                "SELECT count(*) FROM \"GlobalTaxonomySeeds\" WHERE \"DatasetVersion\" = '5.0.4'"));
            Assert.Equal(294, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalCategories\""));
            Assert.Equal(1463, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalCategoryAttributes\""));
            Assert.Equal(9512, await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalAttributeOptions\""));

            // A second pipeline run is a no-op (idempotent on the 2nd boot; nothing left to delete).
            int[] before =
            [
                await ScalarAsync<int>(connection, "SELECT count(*) FROM \"ProductCustomSpecifications\""),
                await ScalarAsync<int>(connection, "SELECT count(*) FROM \"ProductAttributeValues\""),
                await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalCategories\""),
            ];

            await connection.CloseAsync();
            await pipeline.RunAsync();

            await connection.OpenAsync();
            Assert.Equal(0, pipeline.RemovedAttributeValueCount);

            int[] after =
            [
                await ScalarAsync<int>(connection, "SELECT count(*) FROM \"ProductCustomSpecifications\""),
                await ScalarAsync<int>(connection, "SELECT count(*) FROM \"ProductAttributeValues\""),
                await ScalarAsync<int>(connection, "SELECT count(*) FROM \"GlobalCategories\""),
            ];
            Assert.Equal(before, after);
            await connection.CloseAsync();
        }
        finally
        {
            await DropDatabaseAsync(databaseName);
        }
    }

    [PostgresFact]
    public async Task M2_FreshUp_Down_RestoresLegacyShape_AndUpAgainDropsIt()
    {
        var (connectionString, databaseName) = await CreateDatabaseAsync();
        try
        {
            var options = new DbContextOptionsBuilder<CrmDbContext>().UseNpgsql(connectionString).Options;
            await using var db = new CrmDbContext(options, new TenantContext());
            var migrator = db.GetService<IMigrator>();

            await migrator.MigrateAsync();
            await AssertM2ShapeAsync(db, dropped: true);

            await migrator.MigrateAsync("20261223120000_MakeProductCategoryIdNullable");
            await AssertM2ShapeAsync(db, dropped: false);

            await migrator.MigrateAsync();
            await AssertM2ShapeAsync(db, dropped: true);
        }
        finally
        {
            await DropDatabaseAsync(databaseName);
        }
    }

    private static async Task AssertM2ShapeAsync(CrmDbContext db, bool dropped)
    {
        var connection = (NpgsqlConnection)db.Database.GetDbConnection();
        await connection.OpenAsync();
        try
        {
            Assert.Equal(
                dropped ? 0 : 1,
                await ScalarAsync<int>(
                    connection,
                    "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'Categories'"));
            Assert.Equal(
                dropped ? 0 : 2,
                await ScalarAsync<int>(
                    connection,
                    "SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'Products' AND column_name IN ('CategoryId','SpecificationsJson')"));
            Assert.Equal(
                dropped ? 0 : 1,
                await ScalarAsync<int>(
                    connection,
                    "SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ProductDrafts' AND column_name = 'CategoryId'"));
            Assert.Equal(
                dropped ? "NO" : "YES",
                await ScalarAsync<string>(
                    connection,
                    "SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'Products' AND column_name = 'GlobalCategoryId'"));
        }
        finally
        {
            await connection.CloseAsync();
        }
    }

    private static async Task ExecuteAsync(NpgsqlConnection connection, string sql, params (string Name, object Value)[] parameters)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        foreach ((string name, object value) in parameters)
        {
            command.Parameters.AddWithValue(name, value);
        }

        await command.ExecuteNonQueryAsync();
    }

    private static async Task<T> ScalarAsync<T>(NpgsqlConnection connection, string sql)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        object? value = await command.ExecuteScalarAsync();
        return value is T typed ? typed : (T)Convert.ChangeType(value!, typeof(T), System.Globalization.CultureInfo.InvariantCulture);
    }

    private static async Task<(string ConnectionString, string DatabaseName)> CreateDatabaseAsync()
    {
        var builder = new NpgsqlConnectionStringBuilder(Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable));
        var databaseName = $"crm_taxupg_{Guid.NewGuid():N}"[..27];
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
}
