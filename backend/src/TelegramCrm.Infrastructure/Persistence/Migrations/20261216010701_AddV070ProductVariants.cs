using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddV070ProductVariants : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "UX_BackInStockSubscriptions_Tenant_Product_User_Pending",
                table: "BackInStockSubscriptions");

            migrationBuilder.AddColumn<Guid>(
                name: "VariantId",
                table: "StockMovements",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "VariantId",
                table: "OrderItems",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "VariantLabelSnapshot",
                table: "OrderItems",
                type: "character varying(200)",
                maxLength: 200,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "VariantOptionsSnapshotJson",
                table: "OrderItems",
                type: "jsonb",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "VariantSkuSnapshot",
                table: "OrderItems",
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "VariantId",
                table: "BackInStockSubscriptions",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "ProductVariants",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    ProductId = table.Column<Guid>(type: "uuid", nullable: false),
                    Label = table.Column<string>(type: "character varying(120)", maxLength: 120, nullable: false),
                    Sku = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    Price = table.Column<decimal>(type: "numeric(18,2)", precision: 18, scale: 2, nullable: false),
                    CompareAtPrice = table.Column<decimal>(type: "numeric(18,2)", precision: 18, scale: 2, nullable: true),
                    DiscountBasePrice = table.Column<decimal>(type: "numeric(18,2)", precision: 18, scale: 2, nullable: true),
                    CostPrice = table.Column<decimal>(type: "numeric(18,2)", precision: 18, scale: 2, nullable: true),
                    Stock = table.Column<int>(type: "integer", nullable: false),
                    IsActive = table.Column<bool>(type: "boolean", nullable: false),
                    SortOrder = table.Column<int>(type: "integer", nullable: false, defaultValue: 0),
                    ImageId = table.Column<Guid>(type: "uuid", nullable: true),
                    LowStockAlertState = table.Column<int>(type: "integer", nullable: false, defaultValue: 0),
                    xmin = table.Column<uint>(type: "xid", rowVersion: true, nullable: false),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ProductVariants", x => x.Id);
                    table.CheckConstraint("CK_ProductVariants_CompareAtPrice", "\"CompareAtPrice\" IS NULL OR \"CompareAtPrice\" > \"Price\"");
                    table.CheckConstraint("CK_ProductVariants_CostPrice", "\"CostPrice\" IS NULL OR \"CostPrice\" >= 0");
                    table.CheckConstraint("CK_ProductVariants_Price", "\"Price\" >= 0");
                    table.CheckConstraint("CK_ProductVariants_Stock", "\"Stock\" >= 0");
                    table.ForeignKey(
                        name: "FK_ProductVariants_ProductImages_ImageId",
                        column: x => x.ImageId,
                        principalTable: "ProductImages",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.SetNull);
                    table.ForeignKey(
                        name: "FK_ProductVariants_Products_ProductId",
                        column: x => x.ProductId,
                        principalTable: "Products",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "ProductVariantOptions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    ProductVariantId = table.Column<Guid>(type: "uuid", nullable: false),
                    Name = table.Column<string>(type: "character varying(120)", maxLength: 120, nullable: false),
                    Value = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: false),
                    AttributeCode = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    OptionValueCode = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    UnitCode = table.Column<string>(type: "character varying(32)", maxLength: 32, nullable: true),
                    SortOrder = table.Column<int>(type: "integer", nullable: false, defaultValue: 0),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ProductVariantOptions", x => x.Id);
                    table.ForeignKey(
                        name: "FK_ProductVariantOptions_ProductVariants_ProductVariantId",
                        column: x => x.ProductVariantId,
                        principalTable: "ProductVariants",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_StockMovements_Tenant_Product_Variant_CreatedAtUtc",
                table: "StockMovements",
                columns: new[] { "TenantId", "ProductId", "VariantId", "CreatedAtUtc" });

            migrationBuilder.CreateIndex(
                name: "IX_StockMovements_VariantId",
                table: "StockMovements",
                column: "VariantId");

            migrationBuilder.CreateIndex(
                name: "IX_OrderItems_VariantId",
                table: "OrderItems",
                column: "VariantId");

            migrationBuilder.CreateIndex(
                name: "IX_BackInStockSubscriptions_VariantId",
                table: "BackInStockSubscriptions",
                column: "VariantId");

            migrationBuilder.CreateIndex(
                name: "UX_BackInStockSubscriptions_Tenant_Product_Variant_User_Pending",
                table: "BackInStockSubscriptions",
                columns: new[] { "TenantId", "ProductId", "VariantId", "UserId" },
                unique: true,
                filter: "\"NotifiedAtUtc\" IS NULL")
                .Annotation("Npgsql:NullsDistinct", false);

            migrationBuilder.CreateIndex(
                name: "IX_ProductVariantOptions_Tenant_Codes",
                table: "ProductVariantOptions",
                columns: new[] { "TenantId", "AttributeCode", "OptionValueCode" });

            migrationBuilder.CreateIndex(
                name: "IX_ProductVariantOptions_TenantId",
                table: "ProductVariantOptions",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "IX_ProductVariantOptions_Variant_SortOrder",
                table: "ProductVariantOptions",
                columns: new[] { "ProductVariantId", "SortOrder" });

            migrationBuilder.CreateIndex(
                name: "UX_ProductVariantOptions_Variant_AttributeCode",
                table: "ProductVariantOptions",
                columns: new[] { "ProductVariantId", "AttributeCode" },
                unique: true,
                filter: "\"AttributeCode\" IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "IX_ProductVariants_ImageId",
                table: "ProductVariants",
                column: "ImageId");

            migrationBuilder.CreateIndex(
                name: "IX_ProductVariants_Product_IsActive_Price",
                table: "ProductVariants",
                columns: new[] { "ProductId", "IsActive", "Price" });

            migrationBuilder.CreateIndex(
                name: "IX_ProductVariants_Tenant_IsActive",
                table: "ProductVariants",
                columns: new[] { "TenantId", "IsActive" });

            migrationBuilder.CreateIndex(
                name: "IX_ProductVariants_Tenant_Product_SortOrder",
                table: "ProductVariants",
                columns: new[] { "TenantId", "ProductId", "SortOrder" });

            migrationBuilder.CreateIndex(
                name: "IX_ProductVariants_TenantId",
                table: "ProductVariants",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "UX_ProductVariants_Sku",
                table: "ProductVariants",
                columns: new[] { "TenantId", "Sku" },
                unique: true,
                filter: "\"Sku\" IS NOT NULL");

            migrationBuilder.AddForeignKey(
                name: "FK_BackInStockSubscriptions_ProductVariants_VariantId",
                table: "BackInStockSubscriptions",
                column: "VariantId",
                principalTable: "ProductVariants",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);

            migrationBuilder.AddForeignKey(
                name: "FK_OrderItems_ProductVariants_VariantId",
                table: "OrderItems",
                column: "VariantId",
                principalTable: "ProductVariants",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);

            migrationBuilder.AddForeignKey(
                name: "FK_StockMovements_ProductVariants_VariantId",
                table: "StockMovements",
                column: "VariantId",
                principalTable: "ProductVariants",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // PR-1 corrective F5 — downgrade guard + documented data loss.
            //
            // This Down is inherently lossy: it drops ProductVariants/ProductVariantOptions and the
            // VariantId/VariantLabelSnapshot/VariantOptionsSnapshotJson/VariantSkuSnapshot columns, so
            // every variant row and its version history is destroyed. That is the nature of a downgrade
            // and is not guarded here.
            //
            // The one failure that must NOT surface as a raw index-build error halfway through the
            // downgrade is recreating the ORIGINAL pending unique index
            // UX_BackInStockSubscriptions_Tenant_Product_User_Pending on (TenantId, ProductId, UserId):
            // under the v0.7.0 index the same customer may legitimately hold pending rows for the
            // product AND for one of its variants (or for two variants), and the moment VariantId is
            // dropped those rows collide on the original key. Pre-v0.7.0 data can never collide (the
            // original index always enforced the key), so a duplicate pending group here necessarily
            // involves variant-scoped rows. Refuse BEFORE any object is dropped, with an actionable
            // message, instead of failing the CREATE INDEX at the end.
            migrationBuilder.Sql(
                """
                DO $guard$
                BEGIN
                    IF EXISTS (
                        SELECT 1
                        FROM "BackInStockSubscriptions"
                        WHERE "NotifiedAtUtc" IS NULL
                        GROUP BY "TenantId", "ProductId", "UserId"
                        HAVING COUNT(*) > 1
                    ) THEN
                        RAISE EXCEPTION 'v0.7.0 Down refused: pending BackInStockSubscriptions rows would violate the original UX_BackInStockSubscriptions_Tenant_Product_User_Pending unique index once VariantId is dropped (the same customer is waiting on a product and on its variant, or on two variants). Notify or delete the variant-scoped pending rows (or export them) before downgrading.'
                            USING ERRCODE = '23505';
                    END IF;
                END
                $guard$;
                """);

            migrationBuilder.DropForeignKey(
                name: "FK_BackInStockSubscriptions_ProductVariants_VariantId",
                table: "BackInStockSubscriptions");

            migrationBuilder.DropForeignKey(
                name: "FK_OrderItems_ProductVariants_VariantId",
                table: "OrderItems");

            migrationBuilder.DropForeignKey(
                name: "FK_StockMovements_ProductVariants_VariantId",
                table: "StockMovements");

            migrationBuilder.DropTable(
                name: "ProductVariantOptions");

            migrationBuilder.DropTable(
                name: "ProductVariants");

            migrationBuilder.DropIndex(
                name: "IX_StockMovements_Tenant_Product_Variant_CreatedAtUtc",
                table: "StockMovements");

            migrationBuilder.DropIndex(
                name: "IX_StockMovements_VariantId",
                table: "StockMovements");

            migrationBuilder.DropIndex(
                name: "IX_OrderItems_VariantId",
                table: "OrderItems");

            migrationBuilder.DropIndex(
                name: "IX_BackInStockSubscriptions_VariantId",
                table: "BackInStockSubscriptions");

            migrationBuilder.DropIndex(
                name: "UX_BackInStockSubscriptions_Tenant_Product_Variant_User_Pending",
                table: "BackInStockSubscriptions");

            migrationBuilder.DropColumn(
                name: "VariantId",
                table: "StockMovements");

            migrationBuilder.DropColumn(
                name: "VariantId",
                table: "OrderItems");

            migrationBuilder.DropColumn(
                name: "VariantLabelSnapshot",
                table: "OrderItems");

            migrationBuilder.DropColumn(
                name: "VariantOptionsSnapshotJson",
                table: "OrderItems");

            migrationBuilder.DropColumn(
                name: "VariantSkuSnapshot",
                table: "OrderItems");

            migrationBuilder.DropColumn(
                name: "VariantId",
                table: "BackInStockSubscriptions");

            migrationBuilder.CreateIndex(
                name: "UX_BackInStockSubscriptions_Tenant_Product_User_Pending",
                table: "BackInStockSubscriptions",
                columns: new[] { "TenantId", "ProductId", "UserId" },
                unique: true,
                filter: "\"NotifiedAtUtc\" IS NULL");
        }
    }
}
