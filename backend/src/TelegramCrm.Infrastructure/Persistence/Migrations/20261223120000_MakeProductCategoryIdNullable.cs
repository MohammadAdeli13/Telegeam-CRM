using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// PR-1b (v0.11.0 §6.2): the legacy tenant-category link on <c>Products</c> becomes optional.
    /// Additive DDL only — <c>ALTER TABLE "Products" ALTER COLUMN "CategoryId" DROP NOT NULL</c>;
    /// the existing <c>FK_Products_Category</c> foreign key and its <c>ON DELETE RESTRICT</c>
    /// behaviour are unchanged, so a category that is still referenced by a product stays
    /// undeletable. Existing rows keep their category id.
    /// </summary>
    public partial class MakeProductCategoryIdNullable : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AlterColumn<Guid>(
                name: "CategoryId",
                table: "Products",
                type: "uuid",
                nullable: true,
                oldClrType: typeof(Guid),
                oldType: "uuid");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // Restores NOT NULL without inventing a default: this FAILS by design when the table
            // still holds products with a NULL CategoryId (the PR-1b/PR-2 state). There is no
            // meaningful tenant category to backfill such rows with, so a rollback first requires
            // the operator to decide what those products belong to. Forward-only, like the rest of
            // the v0.11.0 taxonomy cutover.
            migrationBuilder.AlterColumn<Guid>(
                name: "CategoryId",
                table: "Products",
                type: "uuid",
                nullable: false,
                oldClrType: typeof(Guid),
                oldType: "uuid",
                oldNullable: true);
        }
    }
}
