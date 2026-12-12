using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// v0.5.0 item 5 — a card-to-card order no longer expires on a clock.
    /// </summary>
    /// <remarks>
    /// <para>
    /// <c>StorefrontService.PlaceOrderAsync</c> stopped writing <c>PaymentExpiresAt</c> for new orders, so all this
    /// migration has to do is drain the deadlines already stored by v0.4.0 and earlier: every order that is still
    /// <c>Pending</c> and was placed with <c>PaymentMethod = 'CardToCard'</c> loses its deadline. The buyer pays,
    /// uploads a receipt and the order waits in the merchant's review queue; an unpaid one is cancelled by the
    /// merchant, never by a timer.
    /// </para>
    /// <para>
    /// Orders in any other status are deliberately untouched: a <c>Cancelled</c> or <c>Delivered</c> row's deadline is
    /// historical data the merchant's timeline may still read, and nothing sweeps it any more. Rows whose deadline is
    /// already <c>NULL</c> do not match, so re-applying the statement is a no-op (idempotent by predicate).
    /// </para>
    /// <para>
    /// Why the column stays: <c>PaymentExpiresAt</c> is not dropped. It is nullable, already indexed by
    /// <c>IX_Orders_PaymentExpiresAt_Pending</c>, and removing it would be a destructive schema change that outlives
    /// the wave (a rollback could not restore it). The expiring code path also keeps its
    /// <c>PaymentExpiresAt IS NOT NULL</c> guards, so a legacy deadline that somehow survives — a row inserted by an
    /// old replica mid-rollout — still cannot cancel an order whose buyer uploaded a receipt. The column simply stops
    /// being written.
    /// </para>
    /// <para>
    /// Blast radius: one <c>UPDATE</c> over the <c>Orders</c> table matching the partial index above. It takes row
    /// locks on the matched pending card-to-card rows only, runs inside the migration transaction (so it is atomic —
    /// no half-cleared table), and performs no DDL, so there is no table rewrite and no <c>ACCESS EXCLUSIVE</c> beyond
    /// the transaction's own. In a shop with a very large open order book this can hold the migration lock for a
    /// while; it is still a single set-based statement, not a per-row loop.
    /// </para>
    /// <para>
    /// <c>Down</c> is intentionally a no-op. The cleared values are minutes-from-placement deadlines that cannot be
    /// reconstructed from the row (the pre-wave <c>Tenants.PaymentExpiryMinutes</c> setting is gone from the DTOs and
    /// was per-shop mutable, so a re-derivation would invent deadlines that never existed). More importantly,
    /// re-arming them on rollback would hand live orders back to the auto-cancel sweep — exactly the behaviour the
    /// owner removed. Rolling back the code while leaving the deadlines cleared is the safe direction.
    /// </para>
    /// </remarks>
    public partial class ClearLegacyCardToCardDeadlines : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                UPDATE "Orders"
                SET "PaymentExpiresAt" = NULL
                WHERE "Status" = 'Pending'
                  AND "PaymentMethod" = 'CardToCard'
                  AND "PaymentExpiresAt" IS NOT NULL;
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // Intentionally empty — see the type remarks: the old deadlines are unrecoverable and re-arming them
            // would re-enable the auto-cancel sweep the owner removed.
        }
    }
}
