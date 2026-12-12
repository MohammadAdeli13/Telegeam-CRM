using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// Replaces the useless plain b-tree on <c>(TenantId, CarrierName)</c> with the expression index the merchant
    /// carrier filter can actually use: the query compares <c>lower(btrim("CarrierName")) = @value</c>, which a
    /// plain column index cannot serve (it degenerates into a sequential scan of the tenant's order history).
    /// </summary>
    /// <remarks>
    /// <para>
    /// <c>CONCURRENTLY</c> is deliberately not used: EF Core runs each migration inside a transaction and
    /// <c>CREATE INDEX CONCURRENTLY</c> cannot run in one. That is acceptable here because <c>Orders</c> is a
    /// pre-production table in this release; the index build is a plain blocking build.
    /// </para>
    /// <para>
    /// The expression index is intentionally absent from <c>OrderConfigurations</c> and from the model snapshot:
    /// EF Core cannot model an expression index, and re-declaring the plain one would make the next
    /// «migrations add» bring back the index this migration drops.
    /// </para>
    /// </remarks>
    public partial class AddV040OrdersCarrierExpressionIndex : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_Orders_TenantId_CarrierName",
                table: "Orders");

            migrationBuilder.Sql(
                """
                CREATE INDEX "IX_Orders_TenantId_CarrierKey"
                ON "Orders" ("TenantId", lower(btrim("CarrierName")));
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""DROP INDEX IF EXISTS "IX_Orders_TenantId_CarrierKey";""");

            migrationBuilder.CreateIndex(
                name: "IX_Orders_TenantId_CarrierName",
                table: "Orders",
                columns: new[] { "TenantId", "CarrierName" });
        }
    }
}
