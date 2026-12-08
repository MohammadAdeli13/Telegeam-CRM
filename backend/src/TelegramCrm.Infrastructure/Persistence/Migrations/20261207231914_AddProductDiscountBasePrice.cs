using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// W4 — the pre-discount base price for the bulk-discount feature (ADR-0008 §4). Nullable, no default
    /// and no backfill: every existing product simply has no bulk discount active, and
    /// <c>base = DiscountBasePrice ?? Price</c> then behaves exactly like "the current price". Purely
    /// additive — no constraint, no index, no <c>UPDATE</c>, so it is safe on a live table at any size.
    /// </summary>
    public partial class AddProductDiscountBasePrice : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<decimal>(
                name: "DiscountBasePrice",
                table: "Products",
                type: "numeric(18,2)",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "DiscountBasePrice",
                table: "Products");
        }
    }
}
