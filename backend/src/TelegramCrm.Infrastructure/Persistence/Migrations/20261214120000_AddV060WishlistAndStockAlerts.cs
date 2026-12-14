using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddV060WishlistAndStockAlerts : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "LowStockAlertState",
                table: "Products",
                type: "integer",
                nullable: false,
                defaultValue: 0);

            migrationBuilder.CreateTable(
                name: "BackInStockSubscriptions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    ProductId = table.Column<Guid>(type: "uuid", nullable: false),
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
                    TelegramUserId = table.Column<long>(type: "bigint", nullable: false),
                    CreatedAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    NotifiedAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_BackInStockSubscriptions", x => x.Id);
                    table.ForeignKey(
                        name: "FK_BackInStockSubscriptions_Products_ProductId",
                        column: x => x.ProductId,
                        principalTable: "Products",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "CustomerFavoriteProducts",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
                    ProductId = table.Column<Guid>(type: "uuid", nullable: false),
                    CreatedAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_CustomerFavoriteProducts", x => x.Id);
                    table.ForeignKey(
                        name: "FK_CustomerFavoriteProducts_Products_ProductId",
                        column: x => x.ProductId,
                        principalTable: "Products",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "CustomerFavoriteShops",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    CreatedAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_CustomerFavoriteShops", x => x.Id);
                });

            migrationBuilder.CreateIndex(
                name: "IX_BackInStockSubscriptions_ProductId",
                table: "BackInStockSubscriptions",
                column: "ProductId");

            migrationBuilder.CreateIndex(
                name: "IX_BackInStockSubscriptions_Tenant_Product_Pending",
                table: "BackInStockSubscriptions",
                columns: new[] { "TenantId", "ProductId" },
                filter: "\"NotifiedAtUtc\" IS NULL");

            migrationBuilder.CreateIndex(
                name: "IX_BackInStockSubscriptions_TenantId",
                table: "BackInStockSubscriptions",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "UX_BackInStockSubscriptions_Tenant_Product_User_Pending",
                table: "BackInStockSubscriptions",
                columns: new[] { "TenantId", "ProductId", "UserId" },
                unique: true,
                filter: "\"NotifiedAtUtc\" IS NULL");

            migrationBuilder.CreateIndex(
                name: "IX_CustomerFavoriteProducts_ProductId",
                table: "CustomerFavoriteProducts",
                column: "ProductId");

            migrationBuilder.CreateIndex(
                name: "IX_CustomerFavoriteProducts_Tenant_User_CreatedAtUtc",
                table: "CustomerFavoriteProducts",
                columns: new[] { "TenantId", "UserId", "CreatedAtUtc" });

            migrationBuilder.CreateIndex(
                name: "IX_CustomerFavoriteProducts_TenantId",
                table: "CustomerFavoriteProducts",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "UX_CustomerFavoriteProducts_Tenant_User_Product",
                table: "CustomerFavoriteProducts",
                columns: new[] { "TenantId", "UserId", "ProductId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_CustomerFavoriteShops_User_CreatedAtUtc",
                table: "CustomerFavoriteShops",
                columns: new[] { "UserId", "CreatedAtUtc" });

            migrationBuilder.CreateIndex(
                name: "UX_CustomerFavoriteShops_User_Tenant",
                table: "CustomerFavoriteShops",
                columns: new[] { "UserId", "TenantId" },
                unique: true);

            // v0.6.0 §4 contract rule: the alert state is a closed 0..2 range. Kept as raw SQL (not an EF model
            // constraint) so the model snapshot and `HasPendingModelChanges()` stay in sync with the generated
            // diff. No data backfill: the column default 0 already puts every existing product in None.
            migrationBuilder.Sql(
                "ALTER TABLE \"Products\" ADD CONSTRAINT \"CK_Products_LowStockAlertState\" " +
                "CHECK (\"LowStockAlertState\" >= 0 AND \"LowStockAlertState\" <= 2);");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql(
                "ALTER TABLE \"Products\" DROP CONSTRAINT IF EXISTS \"CK_Products_LowStockAlertState\";");

            migrationBuilder.DropTable(
                name: "BackInStockSubscriptions");

            migrationBuilder.DropTable(
                name: "CustomerFavoriteProducts");

            migrationBuilder.DropTable(
                name: "CustomerFavoriteShops");

            migrationBuilder.DropColumn(
                name: "LowStockAlertState",
                table: "Products");
        }
    }
}
