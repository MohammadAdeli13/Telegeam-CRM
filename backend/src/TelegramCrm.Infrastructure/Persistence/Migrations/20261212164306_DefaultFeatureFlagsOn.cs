using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// v0.5.0 item 1 — every shop ships with the full feature set on.
    /// </summary>
    /// <remarks>
    /// <para>
    /// Two independent changes, both safe to re-run:
    /// </para>
    /// <list type="number">
    ///   <item>
    ///     The <c>Tenants.FeatureFlags</c> column default becomes the all-on object instead of <c>{}</c>. In
    ///     PostgreSQL this is a catalog-only <c>ALTER COLUMN … SET DEFAULT</c>: no table rewrite, no row locks
    ///     beyond the brief <c>ACCESS EXCLUSIVE</c> the DDL itself takes, and no data touched.
    ///   </item>
    ///   <item>
    ///     Existing rows are backfilled with a <em>jsonb merge</em>
    ///     (<c>"FeatureFlags" || '&lt;all-on&gt;'::jsonb</c>) rather than an assignment, so a key this build does
    ///     not know about — a flag added by a later wave, or an operator annotation — survives the backfill. Only
    ///     the six known keys are set to <c>true</c>.
    ///   </item>
    /// </list>
    /// <para>
    /// Idempotency: the merge is guarded by <c>IS DISTINCT FROM</c>, so re-applying it matches no rows. The
    /// non-object branch is naturally idempotent — after the first pass the value is an object. A <c>jsonb</c>
    /// merge whose left operand is not an object silently produces an array, which is why malformed rows (which
    /// the application already reads as «everything off») are replaced instead of merged.
    /// </para>
    /// <para>
    /// <c>Down</c> restores only the pre-wave column default and deliberately leaves the rows alone. Undoing the
    /// backfill would switch every existing shop off mid-flight, and the per-key values from before the wave are
    /// not recoverable without a history table; keeping the flags on is the fail-safe direction.
    /// </para>
    /// </remarks>
    public partial class DefaultFeatureFlagsOn : Migration
    {
        /// <summary>The all-on seed, byte-for-byte what <c>TenantFeatureFlags.Default</c> serialises to.</summary>
        private const string _allOnJson =
            "{\"orders.quickTable\":true,\"orders.bulkAtomic\":true,\"orders.trackingImport\":true," +
            "\"channel.ingestion\":true,\"channel.publishing\":true,\"channel.captionSync\":true}";

        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AlterColumn<string>(
                name: "FeatureFlags",
                table: "Tenants",
                type: "jsonb",
                nullable: false,
                defaultValue: _allOnJson,
                oldClrType: typeof(string),
                oldType: "jsonb",
                oldDefaultValue: "{}");

            // Merge, never assign: unknown/future keys stored by another build survive this backfill.
            migrationBuilder.Sql($"""
                UPDATE "Tenants"
                SET "FeatureFlags" = "FeatureFlags" || '{_allOnJson}'::jsonb
                WHERE jsonb_typeof("FeatureFlags") = 'object'
                  AND "FeatureFlags" IS DISTINCT FROM "FeatureFlags" || '{_allOnJson}'::jsonb;
                """);

            // A non-object row is unreadable as flags (the application degrades it to all-off); replace it with the
            // seed so the shop is still usable. jsonb_typeof(NULL) is NULL, but the column is NOT NULL.
            migrationBuilder.Sql($"""
                UPDATE "Tenants"
                SET "FeatureFlags" = '{_allOnJson}'::jsonb
                WHERE jsonb_typeof("FeatureFlags") <> 'object';
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // Rows are intentionally untouched — see the type remarks above.
            migrationBuilder.AlterColumn<string>(
                name: "FeatureFlags",
                table: "Tenants",
                type: "jsonb",
                nullable: false,
                defaultValue: "{}",
                oldClrType: typeof(string),
                oldType: "jsonb",
                oldDefaultValue: _allOnJson);
        }
    }
}
