using System.Data;
using System.Diagnostics;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Npgsql;
using NpgsqlTypes;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Infrastructure.Persistence.Seeding;

/// <summary>
/// Idempotent v5.0.4 global taxonomy seeder (v0.11.0 contract §2). The only writer of the five global
/// tables: embedded JSON parse with SHA-256 proof, one-SELECT fast path, then a single READ COMMITTED
/// transaction guarded by a PostgreSQL advisory lock, staging mirrors filled via binary COPY, set-based
/// upserts, ordered stale cleanup (respecting the stale-leaf retention rule), post-seed assertions and
/// the proof row last.
/// </summary>
public sealed partial class GlobalTaxonomySeeder : IGlobalTaxonomySeeder
{
    /// <summary>Locked dataset version from both seed files' <c>meta.version</c>.</summary>
    public const string DatasetVersion = "5.0.4";

    private const string _seedLockKey = "telegram-crm:global-taxonomy-seed";
    private const string _advisoryLockSql = "SELECT pg_advisory_xact_lock(hashtext('" + _seedLockKey + "'))";
    private const string _taxonomyResourceName = "TelegramCrm.Infrastructure.Persistence.SeedData.taxonomy.clean.json";
    private const string _unitsResourceName = "TelegramCrm.Infrastructure.Persistence.SeedData.units.clean.json";

    private readonly CrmDbContext _db;
    private readonly ILogger<GlobalTaxonomySeeder> _logger;

    public GlobalTaxonomySeeder(CrmDbContext db, ILogger<GlobalTaxonomySeeder> logger)
    {
        _db = db;
        _logger = logger;
    }

    /// <inheritdoc />
    public async Task SeedAsync(CancellationToken cancellationToken = default)
    {
        long started = Stopwatch.GetTimestamp();
        ParsedDataset dataset = LoadDataset();

        if (await IsAppliedAsync(dataset, cancellationToken).ConfigureAwait(false))
        {
            Log.AlreadyApplied(_logger, dataset.Version, dataset.TaxonomyChecksum, dataset.UnitsChecksum);
            return;
        }

        await using var transaction = await _db.Database
            .BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken)
            .ConfigureAwait(false);

        // First statement of the write transaction: serialize concurrent replica startups (§2-4).
        await _db.Database.ExecuteSqlRawAsync(_advisoryLockSql, cancellationToken).ConfigureAwait(false);

        // Double-checked: a replica that lost the race sees the applied proof row and no-ops.
        if (await IsAppliedAsync(dataset, cancellationToken).ConfigureAwait(false))
        {
            await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
            Log.SkippedAfterLock(_logger, dataset.Version);
            return;
        }

        await ApplyAsync(dataset, cancellationToken).ConfigureAwait(false);
        await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);

        double elapsedMs = Stopwatch.GetElapsedTime(started).TotalMilliseconds;
        Log.Seeded(
            _logger,
            dataset.Version,
            dataset.Units.Count,
            dataset.Categories.Count,
            dataset.Attributes.Count,
            dataset.Options.Count,
            elapsedMs);
    }

    private Task<bool> IsAppliedAsync(ParsedDataset dataset, CancellationToken cancellationToken) =>
        _db.Database.SqlQuery<bool>($"""
            SELECT EXISTS (
                SELECT 1
                FROM "GlobalTaxonomySeeds"
                WHERE "DatasetVersion" = {dataset.Version}
                  AND "TaxonomyChecksum" = {dataset.TaxonomyChecksum}
                  AND "UnitsChecksum" = {dataset.UnitsChecksum}
            ) AS "Value"
            """).SingleAsync(cancellationToken);

    private async Task ApplyAsync(ParsedDataset dataset, CancellationToken cancellationToken)
    {
        await _db.Database.ExecuteSqlRawAsync(_createStagingSql, cancellationToken).ConfigureAwait(false);

        var connection = (NpgsqlConnection)_db.Database.GetDbConnection();
        await CopyUnitsAsync(connection, dataset.Units, cancellationToken).ConfigureAwait(false);
        await CopyCategoriesAsync(connection, dataset.Categories, cancellationToken).ConfigureAwait(false);
        await CopyAttributesAsync(connection, dataset.Attributes, cancellationToken).ConfigureAwait(false);
        await CopyOptionsAsync(connection, dataset.Options, cancellationToken).ConfigureAwait(false);

        await _db.Database.ExecuteSqlRawAsync(_upsertSql, cancellationToken).ConfigureAwait(false);
        await _db.Database.ExecuteSqlRawAsync(_cleanupSql, cancellationToken).ConfigureAwait(false);

        // §2.4 post-seed assertions run INSIDE the transaction: an unproven dataset never gets its
        // proof row, so the seed rolls back and the host aborts with seeder_checksum_mismatch.
        await AssertAppliedAsync(dataset, cancellationToken).ConfigureAwait(false);

        await _db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "GlobalTaxonomySeeds" ("DatasetVersion", "TaxonomyChecksum", "UnitsChecksum", "AppliedAtUtc", "MetaCounts")
            VALUES ({dataset.Version}, {dataset.TaxonomyChecksum}, {dataset.UnitsChecksum}, now(), CAST({dataset.MetaCountsJson} AS jsonb))
            ON CONFLICT ("DatasetVersion") DO UPDATE SET
                "TaxonomyChecksum" = EXCLUDED."TaxonomyChecksum",
                "UnitsChecksum" = EXCLUDED."UnitsChecksum",
                "AppliedAtUtc" = now(),
                "MetaCounts" = EXCLUDED."MetaCounts"
            """, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// §2.4 proof: every dataset row must be visible in the database before the proof row is written.
    /// Counts are scoped to the staged dataset, so a retained stale leaf (contract §3.1) cannot trip them.
    /// </summary>
    private async Task AssertAppliedAsync(ParsedDataset dataset, CancellationToken cancellationToken)
    {
        int expectedLeaves = dataset.Categories.Count(category =>
            !dataset.Categories.Any(other => other.ParentId == category.Id));

        (string Label, int Expected, string Sql)[] checks =
        [
            ("units", dataset.Units.Count, """
                SELECT count(*) AS "Value" FROM "GlobalUnits" u
                WHERE EXISTS (SELECT 1 FROM staging_units s WHERE s."Code" = u."Code")
                """),
            ("categories", dataset.Categories.Count, """
                SELECT count(*) AS "Value" FROM "GlobalCategories" c
                WHERE EXISTS (SELECT 1 FROM staging_categories s WHERE s."Slug" = c."Slug")
                """),
            ("childless leaves", expectedLeaves, """
                SELECT count(*) AS "Value" FROM "GlobalCategories" c
                WHERE EXISTS (SELECT 1 FROM staging_categories s WHERE s."Slug" = c."Slug")
                  AND NOT EXISTS (SELECT 1 FROM "GlobalCategories" child WHERE child."ParentId" = c."Id")
                """),
            ("attributes", dataset.Attributes.Count, """
                SELECT count(*) AS "Value" FROM "GlobalCategoryAttributes" a
                WHERE EXISTS (SELECT 1 FROM staging_attributes s WHERE s."Id" = a."Id")
                """),
            ("options", dataset.Options.Count, """
                SELECT count(*) AS "Value" FROM "GlobalAttributeOptions" o
                WHERE EXISTS (SELECT 1 FROM staging_options s WHERE s."Id" = o."Id")
                """),
            ("allow-custom attributes", dataset.Attributes.Count(a => a.AllowCustom), """
                SELECT count(*) AS "Value" FROM "GlobalCategoryAttributes" a
                WHERE a."AllowCustom"
                  AND EXISTS (SELECT 1 FROM staging_attributes s WHERE s."Id" = a."Id")
                """),
            ("allow-custom-attributes categories", dataset.Categories.Count(c => c.AllowCustomAttributes), """
                SELECT count(*) AS "Value" FROM "GlobalCategories" c
                WHERE c."AllowCustomAttributes"
                  AND EXISTS (SELECT 1 FROM staging_categories s WHERE s."Slug" = c."Slug")
                """),
        ];

        // §6.5 item 5: the allow-custom catch-all leaf never gains children, whatever a retained stale
        // row says. Checked on every seed run and BEFORE the checksum counts, so a leftover child row
        // reports the specific `global_category_parent_not_allowed` code instead of a generic mismatch.
        int childrenOfAllowCustomLeaf = await _db.Database
            .SqlQueryRaw<int>(
                """
                SELECT count(*) AS "Value"
                  FROM "GlobalCategories" child
                  JOIN "GlobalCategories" parent ON parent."Id" = child."ParentId"
                 WHERE parent."AllowCustomAttributes"
                   AND EXISTS (SELECT 1 FROM staging_categories s WHERE s."Slug" = parent."Slug")
                """)
            .SingleAsync(cancellationToken)
            .ConfigureAwait(false);
        if (childrenOfAllowCustomLeaf != 0)
        {
            Log.AssertionFailed(_logger, dataset.Version, "children of the allow-custom leaf", childrenOfAllowCustomLeaf, 0);
            throw new DomainException(
                "global_category_parent_not_allowed",
                $"dataset v{dataset.Version}: the allow-custom leaf has {childrenOfAllowCustomLeaf} child row(s).");
        }

        foreach ((string label, int expected, string sql) in checks)
        {
            int actual = await _db.Database
                .SqlQueryRaw<int>(sql)
                .SingleAsync(cancellationToken)
                .ConfigureAwait(false);
            if (actual == expected)
            {
                continue;
            }

            Log.AssertionFailed(_logger, dataset.Version, label, actual, expected);
            throw new TaxonomySeedChecksumMismatchException(
                $"dataset v{dataset.Version} expects {expected} {label} row(s) after apply, the database proves {actual}.");
        }
    }

    private const string _createStagingSql = """
        CREATE TEMP TABLE staging_units (LIKE "GlobalUnits") ON COMMIT DROP;
        CREATE TEMP TABLE staging_categories (LIKE "GlobalCategories") ON COMMIT DROP;
        CREATE TEMP TABLE staging_attributes (LIKE "GlobalCategoryAttributes") ON COMMIT DROP;
        CREATE TEMP TABLE staging_options (LIKE "GlobalAttributeOptions") ON COMMIT DROP;
        """;

    private const string _upsertSql = """
        INSERT INTO "GlobalUnits" ("Id", "Code", "TitleFa", "Symbol", "TaxOfficialCode")
        SELECT "Id", "Code", "TitleFa", "Symbol", "TaxOfficialCode"
        FROM staging_units
        ON CONFLICT ("Code") DO UPDATE SET
            "TitleFa" = EXCLUDED."TitleFa",
            "Symbol" = EXCLUDED."Symbol",
            "TaxOfficialCode" = EXCLUDED."TaxOfficialCode";

        INSERT INTO "GlobalCategories" ("Id", "Slug", "ParentId", "TitleFa", "PathFa", "Depth", "SortOrder", "AllowCustomAttributes")
        SELECT "Id", "Slug", "ParentId", "TitleFa", "PathFa", "Depth", "SortOrder", "AllowCustomAttributes"
        FROM staging_categories
        ORDER BY "Depth"
        ON CONFLICT ("Slug") DO UPDATE SET
            "ParentId" = EXCLUDED."ParentId",
            "TitleFa" = EXCLUDED."TitleFa",
            "PathFa" = EXCLUDED."PathFa",
            "Depth" = EXCLUDED."Depth",
            "SortOrder" = EXCLUDED."SortOrder",
            "AllowCustomAttributes" = EXCLUDED."AllowCustomAttributes";

        INSERT INTO "GlobalCategoryAttributes"
            ("Id", "CategoryId", "Code", "TitleFa", "GroupFa", "DataType", "UnitCode",
             "IsRequired", "IsFilterable", "IsComparable", "IsVariant", "IsSpecVeto", "SortOrder", "AllowCustom")
        SELECT "Id", "CategoryId", "Code", "TitleFa", "GroupFa", "DataType", "UnitCode",
               "IsRequired", "IsFilterable", "IsComparable", "IsVariant", "IsSpecVeto", "SortOrder", "AllowCustom"
        FROM staging_attributes
        ON CONFLICT ("CategoryId", "Code") DO UPDATE SET
            "TitleFa" = EXCLUDED."TitleFa",
            "GroupFa" = EXCLUDED."GroupFa",
            "DataType" = EXCLUDED."DataType",
            "UnitCode" = EXCLUDED."UnitCode",
            "IsRequired" = EXCLUDED."IsRequired",
            "IsFilterable" = EXCLUDED."IsFilterable",
            "IsComparable" = EXCLUDED."IsComparable",
            "IsVariant" = EXCLUDED."IsVariant",
            "IsSpecVeto" = EXCLUDED."IsSpecVeto",
            "SortOrder" = EXCLUDED."SortOrder",
            "AllowCustom" = EXCLUDED."AllowCustom";

        INSERT INTO "GlobalAttributeOptions" ("Id", "AttributeId", "Code", "LabelFa", "SortOrder")
        SELECT "Id", "AttributeId", "Code", "LabelFa", "SortOrder"
        FROM staging_options
        ON CONFLICT ("AttributeId", "Code") DO UPDATE SET
            "LabelFa" = EXCLUDED."LabelFa",
            "SortOrder" = EXCLUDED."SortOrder";
        """;

    private const string _cleanupSql = """
        DELETE FROM "GlobalAttributeOptions" o
        WHERE NOT EXISTS (
            SELECT 1 FROM staging_options s
            WHERE s."AttributeId" = o."AttributeId" AND s."Code" = o."Code");

        DELETE FROM "GlobalCategoryAttributes" a
        WHERE NOT EXISTS (
            SELECT 1 FROM staging_attributes s
            WHERE s."CategoryId" = a."CategoryId" AND s."Code" = a."Code");

        DELETE FROM "GlobalUnits" u
        WHERE NOT EXISTS (
            SELECT 1 FROM staging_units s
            WHERE s."Code" = u."Code");

        -- Stale leaves referenced by a product are retained (contract §3.1 stale-leaf retention); their
        -- attributes were already deleted above, so the products keep working without structured specs.
        -- v0.11.0 §0.3: "leaf" is CHILDLESS now, not Depth = 3.
        DELETE FROM "GlobalCategories" c
        WHERE c."Depth" = 3
          AND NOT EXISTS (SELECT 1 FROM staging_categories s WHERE s."Slug" = c."Slug")
          AND NOT EXISTS (SELECT 1 FROM "GlobalCategories" child WHERE child."ParentId" = c."Id")
          AND NOT EXISTS (SELECT 1 FROM "Products" p WHERE p."GlobalCategoryId" = c."Id");

        -- A retained child keeps its ancestor chain alive because the self-FK is RESTRICT.
        DELETE FROM "GlobalCategories" c
        WHERE c."Depth" = 2
          AND NOT EXISTS (SELECT 1 FROM staging_categories s WHERE s."Slug" = c."Slug")
          AND NOT EXISTS (SELECT 1 FROM "GlobalCategories" child WHERE child."ParentId" = c."Id")
          AND NOT EXISTS (SELECT 1 FROM "Products" p WHERE p."GlobalCategoryId" = c."Id");

        DELETE FROM "GlobalCategories" c
        WHERE c."Depth" = 1
          AND NOT EXISTS (SELECT 1 FROM staging_categories s WHERE s."Slug" = c."Slug")
          AND NOT EXISTS (SELECT 1 FROM "GlobalCategories" child WHERE child."ParentId" = c."Id")
          AND NOT EXISTS (SELECT 1 FROM "Products" p WHERE p."GlobalCategoryId" = c."Id");
        """;

    private static async Task CopyUnitsAsync(NpgsqlConnection connection, IReadOnlyList<UnitRow> rows, CancellationToken cancellationToken)
    {
        await using var importer = await connection.BeginBinaryImportAsync(
            "COPY staging_units (\"Id\", \"Code\", \"TitleFa\", \"Symbol\", \"TaxOfficialCode\") FROM STDIN (FORMAT BINARY)",
            cancellationToken).ConfigureAwait(false);

        foreach (UnitRow row in rows)
        {
            await importer.StartRowAsync(cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.Id, NpgsqlDbType.Uuid, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.Code, NpgsqlDbType.Text, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.TitleFa, NpgsqlDbType.Text, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.Symbol, NpgsqlDbType.Text, cancellationToken).ConfigureAwait(false);
            if (row.TaxOfficialCode is null)
            {
                await importer.WriteNullAsync(cancellationToken).ConfigureAwait(false);
            }
            else
            {
                await importer.WriteAsync(row.TaxOfficialCode, NpgsqlDbType.Text, cancellationToken).ConfigureAwait(false);
            }
        }

        await importer.CompleteAsync(cancellationToken).ConfigureAwait(false);
    }

    private static async Task CopyCategoriesAsync(NpgsqlConnection connection, IReadOnlyList<CategoryRow> rows, CancellationToken cancellationToken)
    {
        await using var importer = await connection.BeginBinaryImportAsync(
            "COPY staging_categories (\"Id\", \"Slug\", \"ParentId\", \"TitleFa\", \"PathFa\", \"Depth\", \"SortOrder\", " +
            "\"AllowCustomAttributes\") FROM STDIN (FORMAT BINARY)",
            cancellationToken).ConfigureAwait(false);

        foreach (CategoryRow row in rows)
        {
            await importer.StartRowAsync(cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.Id, NpgsqlDbType.Uuid, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.Slug, NpgsqlDbType.Text, cancellationToken).ConfigureAwait(false);
            if (row.ParentId is null)
            {
                await importer.WriteNullAsync(cancellationToken).ConfigureAwait(false);
            }
            else
            {
                await importer.WriteAsync(row.ParentId.Value, NpgsqlDbType.Uuid, cancellationToken).ConfigureAwait(false);
            }

            await importer.WriteAsync(row.TitleFa, NpgsqlDbType.Text, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.PathFa, NpgsqlDbType.Text, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.Depth, NpgsqlDbType.Smallint, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.SortOrder, NpgsqlDbType.Integer, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.AllowCustomAttributes, NpgsqlDbType.Boolean, cancellationToken).ConfigureAwait(false);
        }

        await importer.CompleteAsync(cancellationToken).ConfigureAwait(false);
    }

    private static async Task CopyAttributesAsync(NpgsqlConnection connection, IReadOnlyList<AttributeRow> rows, CancellationToken cancellationToken)
    {
        await using var importer = await connection.BeginBinaryImportAsync(
            "COPY staging_attributes (\"Id\", \"CategoryId\", \"Code\", \"TitleFa\", \"GroupFa\", \"DataType\", \"UnitCode\", " +
            "\"IsRequired\", \"IsFilterable\", \"IsComparable\", \"IsVariant\", \"IsSpecVeto\", \"SortOrder\", \"AllowCustom\") " +
            "FROM STDIN (FORMAT BINARY)",
            cancellationToken).ConfigureAwait(false);

        foreach (AttributeRow row in rows)
        {
            await importer.StartRowAsync(cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.Id, NpgsqlDbType.Uuid, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.CategoryId, NpgsqlDbType.Uuid, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.Code, NpgsqlDbType.Text, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.TitleFa, NpgsqlDbType.Text, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.GroupFa, NpgsqlDbType.Text, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.DataType, NpgsqlDbType.Text, cancellationToken).ConfigureAwait(false);
            if (row.UnitCode is null)
            {
                await importer.WriteNullAsync(cancellationToken).ConfigureAwait(false);
            }
            else
            {
                await importer.WriteAsync(row.UnitCode, NpgsqlDbType.Text, cancellationToken).ConfigureAwait(false);
            }

            await importer.WriteAsync(row.IsRequired, NpgsqlDbType.Boolean, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.IsFilterable, NpgsqlDbType.Boolean, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.IsComparable, NpgsqlDbType.Boolean, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.IsVariant, NpgsqlDbType.Boolean, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.IsSpecVeto, NpgsqlDbType.Boolean, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.SortOrder, NpgsqlDbType.Integer, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.AllowCustom, NpgsqlDbType.Boolean, cancellationToken).ConfigureAwait(false);
        }

        await importer.CompleteAsync(cancellationToken).ConfigureAwait(false);
    }

    private static async Task CopyOptionsAsync(NpgsqlConnection connection, IReadOnlyList<OptionRow> rows, CancellationToken cancellationToken)
    {
        await using var importer = await connection.BeginBinaryImportAsync(
            "COPY staging_options (\"Id\", \"AttributeId\", \"Code\", \"LabelFa\", \"SortOrder\") FROM STDIN (FORMAT BINARY)",
            cancellationToken).ConfigureAwait(false);

        foreach (OptionRow row in rows)
        {
            await importer.StartRowAsync(cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.Id, NpgsqlDbType.Uuid, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.AttributeId, NpgsqlDbType.Uuid, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.Code, NpgsqlDbType.Text, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.LabelFa, NpgsqlDbType.Text, cancellationToken).ConfigureAwait(false);
            await importer.WriteAsync(row.SortOrder, NpgsqlDbType.Integer, cancellationToken).ConfigureAwait(false);
        }

        await importer.CompleteAsync(cancellationToken).ConfigureAwait(false);
    }

    private ParsedDataset LoadDataset()
    {
        byte[] taxonomyBytes = ReadEmbeddedResource(_taxonomyResourceName);
        byte[] unitsBytes = ReadEmbeddedResource(_unitsResourceName);

        string taxonomyChecksum = Sha256Hex(taxonomyBytes);
        string unitsChecksum = Sha256Hex(unitsBytes);

        using JsonDocument taxonomyDoc = JsonDocument.Parse(taxonomyBytes);
        using JsonDocument unitsDoc = JsonDocument.Parse(unitsBytes);

        JsonElement taxonomyRoot = taxonomyDoc.RootElement;
        JsonElement unitsRoot = unitsDoc.RootElement;
        JsonElement taxonomyMeta = taxonomyRoot.GetProperty("meta");
        JsonElement unitsMeta = unitsRoot.GetProperty("meta");

        string taxonomyVersion = taxonomyMeta.GetProperty("version").GetString() ?? string.Empty;
        string unitsVersion = unitsMeta.GetProperty("version").GetString() ?? string.Empty;
        if (!string.Equals(taxonomyVersion, unitsVersion, StringComparison.Ordinal) ||
            !string.Equals(taxonomyVersion, DatasetVersion, StringComparison.Ordinal))
        {
            Log.ChecksumMismatch(_logger, taxonomyVersion, unitsVersion, taxonomyChecksum, unitsChecksum);
            throw new TaxonomySeedChecksumMismatchException(taxonomyVersion, unitsVersion, taxonomyChecksum, unitsChecksum);
        }

        Guid ns = UuidV5.GlobalTaxonomyNamespace;

        var unitRows = new List<UnitRow>();
        foreach (JsonElement unit in unitsRoot.GetProperty("units").EnumerateArray())
        {
            string code = RequiredString(unit, "code");
            unitRows.Add(new UnitRow(
                UuidV5.Create(ns, $"unit:{code}"),
                code,
                RequiredString(unit, "title_fa"),
                RequiredString(unit, "symbol"),
                NullableString(unit, "tax_official_code")));
        }

        var categoriesElement = taxonomyRoot.GetProperty("categories");
        var slugToId = new Dictionary<string, Guid>(StringComparer.Ordinal);
        foreach (JsonElement category in categoriesElement.EnumerateArray())
        {
            string slug = RequiredString(category, "slug");
            slugToId[slug] = UuidV5.Create(ns, $"category:{slug}");
        }

        var categoryRows = new List<CategoryRow>();
        var allowCustomSlugs = new HashSet<string>(StringComparer.Ordinal);
        foreach (JsonElement category in categoriesElement.EnumerateArray())
        {
            if (OptionalBoolean(category, "allow_custom_attributes"))
            {
                allowCustomSlugs.Add(RequiredString(category, "slug"));
            }
        }

        int sortOrder = 0;
        foreach (JsonElement category in categoriesElement.EnumerateArray())
        {
            string slug = RequiredString(category, "slug");
            string? parentSlug = NullableString(category, "parent_slug");
            if (parentSlug is not null && allowCustomSlugs.Contains(parentSlug))
            {
                // §6.3 global_category_parent_not_allowed: the allow-custom catch-all leaf (other-products)
                // is a leaf forever — the dataset may never give it children.
                throw new DomainException(
                    "global_category_parent_not_allowed",
                    $"Dataset v{taxonomyVersion}: category '{slug}' declares allow-custom leaf '{parentSlug}' as its parent.");
            }

            Guid? parentId = parentSlug is null ? null : ResolveSlug(slugToId, parentSlug, slug);
            categoryRows.Add(new CategoryRow(
                slugToId[slug],
                slug,
                parentId,
                RequiredString(category, "title_fa"),
                RequiredString(category, "path_fa"),
                checked((short)category.GetProperty("depth").GetInt32()),
                sortOrder++,
                OptionalBoolean(category, "allow_custom_attributes")));
        }

        var attributeRows = new List<AttributeRow>();
        var optionRows = new List<OptionRow>();
        foreach (JsonElement attribute in taxonomyRoot.GetProperty("attributes").EnumerateArray())
        {
            string categorySlug = RequiredString(attribute, "category_slug");
            string attributeCode = RequiredString(attribute, "code");
            Guid categoryId = ResolveSlug(slugToId, categorySlug, attributeCode);
            Guid attributeId = UuidV5.Create(ns, $"attribute:{categorySlug}:{attributeCode}");

            attributeRows.Add(new AttributeRow(
                attributeId,
                categoryId,
                attributeCode,
                RequiredString(attribute, "title_fa"),
                RequiredString(attribute, "group_fa"),
                RequiredString(attribute, "data_type"),
                NullableString(attribute, "unit_code"),
                attribute.GetProperty("is_required").GetBoolean(),
                attribute.GetProperty("is_filterable").GetBoolean(),
                attribute.GetProperty("is_comparable").GetBoolean(),
                attribute.GetProperty("is_variant").GetBoolean(),
                attribute.GetProperty("is_spec_veto").GetBoolean(),
                attribute.GetProperty("sort_order").GetInt32(),
                OptionalBoolean(attribute, "allow_custom")));

            foreach (JsonElement option in attribute.GetProperty("options").EnumerateArray())
            {
                string optionCode = RequiredString(option, "code");
                optionRows.Add(new OptionRow(
                    UuidV5.Create(ns, $"option:{categorySlug}:{attributeCode}:{optionCode}"),
                    attributeId,
                    optionCode,
                    RequiredString(option, "label_fa"),
                    option.GetProperty("sort_order").GetInt32()));
            }
        }

        var metaObject = JsonNode.Parse(taxonomyMeta.GetRawText())!.AsObject();
        int unitsCount = unitsMeta.TryGetProperty("units_count", out JsonElement countElement)
            ? countElement.GetInt32()
            : unitRows.Count;
        metaObject["units_count"] = unitsCount;

        return new ParsedDataset(
            taxonomyVersion,
            taxonomyChecksum,
            unitsChecksum,
            metaObject.ToJsonString(),
            unitRows,
            categoryRows,
            attributeRows,
            optionRows);
    }

    private static byte[] ReadEmbeddedResource(string resourceName)
    {
        Assembly assembly = typeof(GlobalTaxonomySeeder).Assembly;
        Stream? stream = assembly.GetManifestResourceStream(resourceName);
        if (stream is null)
        {
            throw new InvalidOperationException(
                $"Embedded taxonomy seed resource '{resourceName}' was not found in {assembly.GetName().Name}.");
        }

        using (stream)
        using (var buffer = new MemoryStream())
        {
            stream.CopyTo(buffer);
            return buffer.ToArray();
        }
    }

    private static string Sha256Hex(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();

    private static string RequiredString(JsonElement element, string propertyName) =>
        element.GetProperty(propertyName).GetString()
        ?? throw new InvalidOperationException($"Taxonomy seed field '{propertyName}' is unexpectedly null.");

    private static string? NullableString(JsonElement element, string propertyName) =>
        element.TryGetProperty(propertyName, out JsonElement value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()
            : null;

    private static bool OptionalBoolean(JsonElement element, string propertyName) =>
        element.TryGetProperty(propertyName, out JsonElement value)
        && value.ValueKind is JsonValueKind.True or JsonValueKind.False
        && value.GetBoolean();

    private static Guid ResolveSlug(Dictionary<string, Guid> slugToId, string slug, string contextKey) =>
        slugToId.TryGetValue(slug, out Guid id)
            ? id
            : throw new InvalidOperationException(
                $"Taxonomy seed references unknown category slug '{slug}' from '{contextKey}'.");

    private sealed record UnitRow(
        Guid Id,
        string Code,
        string TitleFa,
        string Symbol,
        string? TaxOfficialCode);

    private sealed record CategoryRow(
        Guid Id,
        string Slug,
        Guid? ParentId,
        string TitleFa,
        string PathFa,
        short Depth,
        int SortOrder,
        bool AllowCustomAttributes);

    private sealed record AttributeRow(
        Guid Id,
        Guid CategoryId,
        string Code,
        string TitleFa,
        string GroupFa,
        string DataType,
        string? UnitCode,
        bool IsRequired,
        bool IsFilterable,
        bool IsComparable,
        bool IsVariant,
        bool IsSpecVeto,
        int SortOrder,
        bool AllowCustom);

    private sealed record OptionRow(
        Guid Id,
        Guid AttributeId,
        string Code,
        string LabelFa,
        int SortOrder);

    private sealed record ParsedDataset(
        string Version,
        string TaxonomyChecksum,
        string UnitsChecksum,
        string MetaCountsJson,
        IReadOnlyList<UnitRow> Units,
        IReadOnlyList<CategoryRow> Categories,
        IReadOnlyList<AttributeRow> Attributes,
        IReadOnlyList<OptionRow> Options);

    private static partial class Log
    {
        [LoggerMessage(
            EventId = 6100,
            Level = LogLevel.Information,
            Message = "Global taxonomy dataset v{Version} already applied (taxonomy {TaxonomyChecksum}, units {UnitsChecksum}); skipping seed.")]
        public static partial void AlreadyApplied(ILogger logger, string version, string taxonomyChecksum, string unitsChecksum);

        [LoggerMessage(
            EventId = 6101,
            Level = LogLevel.Information,
            Message = "Skipped global taxonomy seed v{Version}: another replica applied it while waiting for the advisory lock.")]
        public static partial void SkippedAfterLock(ILogger logger, string version);

        [LoggerMessage(
            EventId = 6102,
            Level = LogLevel.Information,
            Message = "Seeded global taxonomy dataset v{Version}: {UnitCount} units, {CategoryCount} categories, {AttributeCount} attributes, {OptionCount} options in {ElapsedMs} ms.")]
        public static partial void Seeded(
            ILogger logger,
            string version,
            int unitCount,
            int categoryCount,
            int attributeCount,
            int optionCount,
            double elapsedMs);

        [LoggerMessage(
            EventId = 6103,
            Level = LogLevel.Error,
            Message = "Global taxonomy seed aborted with code seeder_checksum_mismatch: taxonomy meta.version='{TaxonomyVersion}' (sha256 {TaxonomyChecksum}), units meta.version='{UnitsVersion}' (sha256 {UnitsChecksum}).")]
        public static partial void ChecksumMismatch(
            ILogger logger,
            string taxonomyVersion,
            string unitsVersion,
            string taxonomyChecksum,
            string unitsChecksum);

        [LoggerMessage(
            EventId = 6104,
            Level = LogLevel.Error,
            Message = "Global taxonomy seed aborted with code seeder_checksum_mismatch: dataset v{Version} post-check expected {Expected} {Label} row(s) but proved {Actual}.")]
        public static partial void AssertionFailed(
            ILogger logger,
            string version,
            string label,
            int actual,
            int expected);
    }
}
