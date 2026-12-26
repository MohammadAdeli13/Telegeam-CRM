using System.Data;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.Infrastructure.Persistence.Seeding;

namespace TelegramCrm.Infrastructure.Taxonomy;

/// <summary>
/// The guarded post-seed startup pipeline of v0.11.0 contract §4.1: <c>M1.0</c> → <c>M1.2</c> → <c>M1.3</c>
/// → <c>M1.4</c> → <c>M1.5</c>. It runs after the EF migration (which carries DDL only, never rows and
/// never <c>SET NOT NULL</c>) and before the host serves traffic, so no request handler ever observes a
/// NULL <c>GlobalCategoryId</c>.
/// </summary>
/// <remarks>
/// Every step is idempotent: the PAV delete is a plain delete, the two backfills are guarded by
/// <c>IS NULL</c> / <c>NOT EXISTS</c>, and <c>SET NOT NULL</c> runs only while the column is still
/// nullable. On a fresh database every step is a no-op except that guarded <c>SET NOT NULL</c>; on an
/// upgraded v0.10.0 database the pipeline runs once.
/// </remarks>
public interface ITaxonomyBackfillPipeline
{
    Task RunAsync(CancellationToken cancellationToken = default);
}

/// <inheritdoc cref="ITaxonomyBackfillPipeline" />
public sealed partial class TaxonomyBackfillPipeline : ITaxonomyBackfillPipeline
{
    /// <summary>Locked catch-all leaf that receives every unlinked product (v0.11.0 §3.4).</summary>
    private const string _otherProductsSlug = "other-products";

    private const string _lockKey = "telegram-crm:taxonomy-backfill";
    private const string _advisoryLockSql = "SELECT pg_advisory_xact_lock(hashtext('" + _lockKey + "'))";
    private const string _sessionLockSql = "SELECT pg_advisory_lock(hashtext('" + _lockKey + "'))";
    private const string _sessionUnlockSql = "SELECT pg_advisory_unlock(hashtext('" + _lockKey + "'))";

    private const string _otherProductsIdSql =
        "(SELECT g.\"Id\" FROM \"GlobalCategories\" g WHERE g.\"Slug\" = {0})";

    private static readonly (string CategorySlug, string Code)[] _removedKeys =
    [
        ("monitors", "panel_type"),
        ("monitors", "refresh_hz"),
        ("monitors", "resolution"),
        ("tvs", "panel_type"),
        ("tvs", "resolution"),
    ];

    private readonly CrmDbContext _db;
    private readonly IGlobalTaxonomySeeder _seeder;
    private readonly ILogger<TaxonomyBackfillPipeline> _logger;

    public TaxonomyBackfillPipeline(
        CrmDbContext db,
        IGlobalTaxonomySeeder seeder,
        ILogger<TaxonomyBackfillPipeline> logger)
    {
        _db = db;
        _seeder = seeder;
        _logger = logger;
    }

    /// <summary>
    /// Number of <c>ProductAttributeValues</c> rows the last <see cref="RunAsync"/> M1.0 step deleted.
    /// Exposed so the upgrade regression test can prove the delete ran before the seeder step.
    /// </summary>
    public int RemovedAttributeValueCount { get; private set; }

    /// <inheritdoc />
    public async Task RunAsync(CancellationToken cancellationToken = default)
    {
        // The whole pipeline — M1.0, the seed, M1.3/M1.4 and M1.5 — is serialized with a SESSION
        // advisory lock, so concurrent replica startups cannot interleave their steps (the seeder
        // takes its own xact lock on its own key inside the same session; advisory locks are
        // re-entrant for the same session).
        await _db.Database.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            await _db.Database.ExecuteSqlRawAsync(_sessionLockSql, cancellationToken).ConfigureAwait(false);
            try
            {
                // M1.0 — MUST precede the seeder: it removes the value rows that point at the 5
                // attribute keys v5.0.4 no longer ships (contract §3.5, §4.1). Seeding first would
                // delete those rows through FK_ProductAttributeValues_Attribute ON DELETE CASCADE
                // and this step would silently log 0.
                int removedValues = await DeleteRemovedAttributeValuesAsync(cancellationToken).ConfigureAwait(false);
                RemovedAttributeValueCount = removedValues;
                Log.RemovedAttributeValues(_logger, removedValues);

                // M1.2 — the v5.0.4 seed owns every GlobalCategories row (single writer, §0.x ordering guard).
                await _seeder.SeedAsync(cancellationToken).ConfigureAwait(false);

                // M2 removed the M1 source column and owns the NOT NULL constraint from then on.
                if (!await _db.Database.SqlQueryRaw<bool>("""
                    SELECT EXISTS (SELECT FROM information_schema.columns
                        WHERE table_schema = current_schema() AND table_name = 'Products'
                          AND column_name = 'SpecificationsJson') AS "Value"
                    """).SingleAsync(cancellationToken).ConfigureAwait(false))
                {
                    return;
                }

                await using (var transaction = await _db.Database
                    .BeginTransactionAsync(IsolationLevel.ReadCommitted, cancellationToken)
                    .ConfigureAwait(false))
                {
                    // Serialize concurrent replica startups (re-entrant with the session lock above).
                    await _db.Database.ExecuteSqlRawAsync(_advisoryLockSql, cancellationToken).ConfigureAwait(false);

                    // M1.3 + M1.4 read `other-products`, so the seed row must exist (§3.4 ordering rule).
                    await RequireSeedAsync(cancellationToken).ConfigureAwait(false);

                    int linked = await BackfillGlobalCategoryAsync(cancellationToken).ConfigureAwait(false);
                    Log.LinkedProducts(_logger, linked);

                    int migrated = await BackfillCustomSpecificationsAsync(cancellationToken).ConfigureAwait(false);

                    await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
                }

                // M1.5 — zero-NULL proof, then the constraint.
                await ApplyNotNullAsync(cancellationToken).ConfigureAwait(false);
            }
            finally
            {
                await ExecuteUnlockAsync(cancellationToken).ConfigureAwait(false);
            }
        }
        finally
        {
            await _db.Database.CloseConnectionAsync().ConfigureAwait(false);
        }
    }

    private async Task<int> DeleteRemovedAttributeValuesAsync(CancellationToken cancellationToken)
    {
        string[] slugs = _removedKeys.Select(key => key.CategorySlug).ToArray();
        string[] codes = _removedKeys.Select(key => key.Code).ToArray();

        // The (slug, code) pairs arrive as two arrays and are re-zipped by unnest — never string-built data.
        return await _db.Database.ExecuteSqlRawAsync(
            """
            DELETE FROM "ProductAttributeValues" v
            USING "GlobalCategoryAttributes" a, "GlobalCategories" c
            WHERE v."AttributeId" = a."Id"
              AND a."CategoryId" = c."Id"
              AND (c."Slug", a."Code") IN (
                  SELECT u.slug, u.code FROM unnest({0}::text[], {1}::text[]) AS u(slug, code));
            """,
            [slugs, codes],
            cancellationToken).ConfigureAwait(false);
    }

    private async Task ExecuteUnlockAsync(CancellationToken cancellationToken)
    {
        try
        {
            await _db.Database.ExecuteSqlRawAsync(_sessionUnlockSql, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            // The connection is about to be closed; closing it releases every session advisory lock
            // anyway, so a failed unlock (e.g. a cancelled token) must not mask the pipeline outcome.
            Log.UnlockFailed(_logger, exception.GetType().Name);
        }
    }

    private async Task RequireSeedAsync(CancellationToken cancellationToken)
    {
        bool seeded = await _db.Database
            .SqlQueryRaw<bool>(
                """
                SELECT EXISTS (
                    SELECT 1 FROM "GlobalTaxonomySeeds" WHERE "DatasetVersion" = {0}
                ) AS "Value"
                """,
                GlobalTaxonomySeeder.DatasetVersion)
            .SingleAsync(cancellationToken)
            .ConfigureAwait(false);

        if (seeded)
        {
            return;
        }

        Log.SeedMissing(_logger, GlobalTaxonomySeeder.DatasetVersion);
        throw new TaxonomySeedMissingException(GlobalTaxonomySeeder.DatasetVersion);
    }

    private Task<int> BackfillGlobalCategoryAsync(CancellationToken cancellationToken) =>
        _db.Database.ExecuteSqlRawAsync(
            $"""
            UPDATE "Products" p
               SET "GlobalCategoryId" = {_otherProductsIdSql}
             WHERE p."GlobalCategoryId" IS NULL;
            """,
            [_otherProductsSlug],
            cancellationToken);

    private async Task<int> BackfillCustomSpecificationsAsync(CancellationToken cancellationToken)
    {
        // Drop accounting (§3.4): every element the INSERT deliberately does not carry is counted and
        // logged, never silently truncated. Clause-2 rows (structured leaves) are counted separately.
        long rawElements = await _db.Database
            .SqlQueryRaw<long>(
                """
                SELECT count(*) AS "Value"
                  FROM "Products" p
                 CROSS JOIN LATERAL jsonb_array_elements(
                            CASE WHEN jsonb_typeof(p."SpecificationsJson"::jsonb) = 'array'
                                 THEN p."SpecificationsJson"::jsonb ELSE '[]'::jsonb END) AS e
                 WHERE p."GlobalCategoryId" = (SELECT "Id" FROM "GlobalCategories" WHERE "Slug" = {0})
                """,
                _otherProductsSlug)
            .SingleAsync(cancellationToken)
            .ConfigureAwait(false);

        long structuredLeafElements = await _db.Database
            .SqlQueryRaw<long>(
                """
                SELECT count(*) AS "Value"
                  FROM "Products" p
                 CROSS JOIN LATERAL jsonb_array_elements(
                            CASE WHEN jsonb_typeof(p."SpecificationsJson"::jsonb) = 'array'
                                 THEN p."SpecificationsJson"::jsonb ELSE '[]'::jsonb END) AS e
                 WHERE p."GlobalCategoryId" <> (SELECT "Id" FROM "GlobalCategories" WHERE "Slug" = {0})
                   AND jsonb_typeof(e) = 'object'
                   AND btrim(COALESCE(e->>'key','')) <> ''
                   AND btrim(COALESCE(e->>'value','')) <> ''
                """,
                _otherProductsSlug)
            .SingleAsync(cancellationToken)
            .ConfigureAwait(false);

        int migrated = await _db.Database.ExecuteSqlRawAsync(
            $"""
            WITH candidate AS (
              SELECT p."Id" AS product_id, p."TenantId" AS tenant_id, ord,
                     btrim(e->>'key')   AS title,
                     btrim(e->>'value') AS val
                FROM "Products" p
               CROSS JOIN LATERAL jsonb_array_elements(
                          CASE WHEN jsonb_typeof(p."SpecificationsJson"::jsonb) = 'array'
                               THEN p."SpecificationsJson"::jsonb ELSE '[]'::jsonb END)
                          WITH ORDINALITY AS t(e, ord)
               WHERE p."GlobalCategoryId" = {_otherProductsIdSql}
                 AND NOT EXISTS (SELECT 1 FROM "ProductCustomSpecifications" s WHERE s."ProductId" = p."Id")
                 AND jsonb_typeof(e) = 'object'
                 AND btrim(COALESCE(e->>'key','')) <> ''
                 AND char_length(btrim(COALESCE(e->>'key',''))) <= 80
                 AND btrim(COALESCE(e->>'value','')) <> ''
                 AND char_length(btrim(COALESCE(e->>'value',''))) <= 500
                 AND ord <= 20
            ), deduped AS (
              SELECT product_id, tenant_id, title, val, ord,
                     row_number() OVER (PARTITION BY product_id, lower(title) ORDER BY ord) AS dup_rn
                FROM candidate
            ), final AS (
              SELECT product_id, tenant_id, title, val,
                     row_number() OVER (PARTITION BY product_id ORDER BY ord) - 1 AS position
                FROM deduped WHERE dup_rn = 1
            )
            INSERT INTO "ProductCustomSpecifications"
                   ("Id","TenantId","ProductId","Title","Value","Position","CreatedAt","UpdatedAt")
            SELECT gen_random_uuid(), tenant_id, product_id, title, val, position::int, now(), now()
              FROM final
             WHERE position < 20;
            """,
            [_otherProductsSlug],
            cancellationToken).ConfigureAwait(false);

        Log.CustomSpecificationDrops(_logger, rawElements, migrated, structuredLeafElements);
        return migrated;
    }

    private async Task ApplyNotNullAsync(CancellationToken cancellationToken)
    {
        string? nullability = await _db.Database
            .SqlQueryRaw<string>(
                """
                SELECT is_nullable AS "Value"
                  FROM information_schema.columns
                 WHERE table_schema = 'public'
                   AND table_name = 'Products'
                   AND column_name = 'GlobalCategoryId'
                """)
            .SingleOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        if (string.Equals(nullability, "NO", StringComparison.Ordinal))
        {
            // Guarded: an already-constrained column means a previous startup completed M1.5.
            Log.NotNullAlreadyApplied(_logger);
            return;
        }

        long nullProducts = await CountAsync(
            """SELECT count(*) AS "Value" FROM "Products" WHERE "GlobalCategoryId" IS NULL""",
            cancellationToken).ConfigureAwait(false);
        long orphanProducts = await CountAsync(
            """
            SELECT count(*) AS "Value"
              FROM "Products" p
              LEFT JOIN "GlobalCategories" g ON g."Id" = p."GlobalCategoryId"
             WHERE g."Id" IS NULL
            """,
            cancellationToken).ConfigureAwait(false);
        long otherProductsLeaves = await CountAsync(
            """
            SELECT count(*) AS "Value"
              FROM "GlobalCategories"
             WHERE "Slug" = 'other-products' AND "AllowCustomAttributes"
            """,
            cancellationToken).ConfigureAwait(false);
        long invalidCustomSpecs = await CountAsync(
            """
            SELECT count(*) AS "Value"
              FROM "ProductCustomSpecifications"
             WHERE "Position" < 0
                OR "Position" >= 20                                    -- column is int; the CHECK owns it
                OR char_length("Title") NOT BETWEEN 1 AND 80
                OR char_length("Value") > 500
            """,
            cancellationToken).ConfigureAwait(false);

        // A value row that outlived its attribute would have been deleted by M1.0 / the FK cascade.
        long orphanAttributeValues = await CountAsync(
            """
            SELECT count(*) AS "Value"
              FROM "ProductAttributeValues" v
             WHERE NOT EXISTS (SELECT 1 FROM "GlobalCategoryAttributes" a WHERE a."Id" = v."AttributeId")
            """,
            cancellationToken).ConfigureAwait(false);

        if (nullProducts != 0
            || orphanProducts != 0
            || otherProductsLeaves != 1
            || invalidCustomSpecs != 0
            || orphanAttributeValues != 0)
        {
            Log.ProofFailed(
                _logger,
                nullProducts,
                orphanProducts,
                otherProductsLeaves,
                invalidCustomSpecs,
                orphanAttributeValues);
            throw new TaxonomyBackfillIncompleteException(
                $"null_products={nullProducts}, orphan_products={orphanProducts}, " +
                $"other_products_leaves={otherProductsLeaves}, invalid_custom_specs={invalidCustomSpecs}, " +
                $"orphan_attribute_values={orphanAttributeValues}");
        }

        await _db.Database.ExecuteSqlRawAsync(
            """ALTER TABLE "Products" ALTER COLUMN "GlobalCategoryId" SET NOT NULL;""",
            cancellationToken).ConfigureAwait(false);
        Log.NotNullApplied(_logger);
    }

    private Task<long> CountAsync(string sql, CancellationToken cancellationToken) =>
        _db.Database.SqlQueryRaw<long>(sql).SingleAsync(cancellationToken);

    private static partial class Log
    {
        [LoggerMessage(
            EventId = 6110,
            Level = LogLevel.Information,
            Message = "v0.11.0 M1.0: deleted {Count} ProductAttributeValues row(s) for the 5 removed v5.0.4 attribute keys.")]
        public static partial void RemovedAttributeValues(ILogger logger, int count);

        [LoggerMessage(
            EventId = 6111,
            Level = LogLevel.Warning,
            Message = "v0.11.0 M1.3 aborted with code taxonomy_seed_missing: dataset v{Version} has no proof row.")]
        public static partial void SeedMissing(ILogger logger, string version);

        [LoggerMessage(
            EventId = 6112,
            Level = LogLevel.Information,
            Message = "v0.11.0 M1.3: linked {Count} product(s) with a NULL GlobalCategoryId to other-products.")]
        public static partial void LinkedProducts(ILogger logger, int count);

        [LoggerMessage(
            EventId = 6113,
            Level = LogLevel.Information,
            Message = "v0.11.0 M1.4: migrated {migrated} custom specification row(s) from legacy SpecificationsJson " +
                      "({raw} element(s) on other-products, {structuredLeaf} element(s) dropped on structured leaves).")]
        public static partial void CustomSpecificationDrops(ILogger logger, long raw, int migrated, long structuredLeaf);

        [LoggerMessage(
            EventId = 6115,
            Level = LogLevel.Information,
            Message = "v0.11.0 M1.5: Products.GlobalCategoryId is already NOT NULL; proof skipped (idempotent).")]
        public static partial void NotNullAlreadyApplied(ILogger logger);

        [LoggerMessage(
            EventId = 6116,
            Level = LogLevel.Information,
            Message = "v0.11.0 M1.5: zero-NULL proof held; Products.GlobalCategoryId is now NOT NULL.")]
        public static partial void NotNullApplied(ILogger logger);

        [LoggerMessage(
            EventId = 6118,
            Level = LogLevel.Warning,
            Message = "v0.11.0 taxonomy pipeline could not release its session advisory lock ({Detail}); the closed connection releases it.")]
        public static partial void UnlockFailed(ILogger logger, string detail);

        [LoggerMessage(
            EventId = 6117,
            Level = LogLevel.Error,
            Message = "v0.11.0 M1.5 aborted with code taxonomy_backfill_incomplete: null_products={NullProducts}, " +
                      "orphan_products={OrphanProducts}, other_products_leaves={OtherProductsLeaves}, " +
                      "invalid_custom_specs={InvalidCustomSpecs}, orphan_attribute_values={OrphanAttributeValues}.")]
        public static partial void ProofFailed(
            ILogger logger,
            long nullProducts,
            long orphanProducts,
            long otherProductsLeaves,
            long invalidCustomSpecs,
            long orphanAttributeValues);
    }
}
