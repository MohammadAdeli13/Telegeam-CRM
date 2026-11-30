using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddOrderCurrencySnapshot : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // Existing rows are provisionally labelled 'IRT' so the NOT NULL column can be added;
            // the accurate value is backfilled from the owning tenant immediately below.
            migrationBuilder.AddColumn<string>(
                name: "Currency",
                table: "Orders",
                type: "character varying(3)",
                maxLength: 3,
                nullable: false,
                defaultValue: "IRT");

            // Backfill the snapshot from the shop currency (ADR-0002 §3.1). Blank or missing
            // tenant values fall back to 'IRT'; the FK makes a missing tenant row unreachable.
            migrationBuilder.Sql(
                """
                UPDATE "Orders" o
                   SET "Currency" = COALESCE(NULLIF(BTRIM(t."Currency"), ''), 'IRT')
                  FROM "Tenants" t
                 WHERE t."Id" = o."TenantId";
                """);

            // Inserts must supply the snapshot: a lingering database default would hide a
            // forgotten assignment in application code.
            migrationBuilder.Sql("ALTER TABLE \"Orders\" ALTER COLUMN \"Currency\" DROP DEFAULT;");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Orders_Currency",
                table: "Orders",
                sql: "\"Currency\" IN ('IRT','IRR','USD','EUR')");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "CK_Orders_Currency",
                table: "Orders");

            migrationBuilder.DropColumn(
                name: "Currency",
                table: "Orders");
        }
    }
}
