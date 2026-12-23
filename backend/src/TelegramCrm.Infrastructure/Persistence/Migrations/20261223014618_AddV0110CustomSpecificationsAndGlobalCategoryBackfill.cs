using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// v0.11.0 contract §3.2 (M1): ADDITIVE DDL ONLY.
    /// </summary>
    /// <remarks>
    /// This migration never seeds a row and never runs <c>SET NOT NULL</c> on <c>Products."GlobalCategoryId"</c>:
    /// the guarded post-seed pipeline (§4) owns the backfill (M1.3/M1.4) and the zero-NULL proof that must
    /// precede the constraint (M1.5). Running the constraint here would abort every upgraded database —
    /// rows exist before the seeder has created <c>other-products</c>. The EF model does declare the
    /// property required, so the snapshot is already correct and no later migration will flap the column.
    /// </remarks>
    public partial class AddV0110CustomSpecificationsAndGlobalCategoryBackfill : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "CK_ProductAttributeValues_Shape_Select",
                table: "ProductAttributeValues");

            migrationBuilder.AddColumn<bool>(
                name: "AllowCustom",
                table: "GlobalCategoryAttributes",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<bool>(
                name: "AllowCustomAttributes",
                table: "GlobalCategories",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            // v0.11.0 §3.6: the draft's additive global leaf link (legacy CategoryId stays until PR-3).
            migrationBuilder.AddColumn<Guid>(
                name: "GlobalCategoryId",
                table: "ProductDrafts",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_ProductDrafts_GlobalCategoryId",
                table: "ProductDrafts",
                column: "GlobalCategoryId");

            migrationBuilder.AddForeignKey(
                name: "FK_ProductDrafts_GlobalCategory",
                table: "ProductDrafts",
                column: "GlobalCategoryId",
                principalTable: "GlobalCategories",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);

            migrationBuilder.CreateTable(
                name: "ProductCustomSpecifications",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    ProductId = table.Column<Guid>(type: "uuid", nullable: false),
                    Title = table.Column<string>(type: "character varying(80)", maxLength: 80, nullable: false),
                    Value = table.Column<string>(type: "character varying(500)", maxLength: 500, nullable: false),
                    Position = table.Column<int>(type: "integer", nullable: false),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false, defaultValueSql: "now()"),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false, defaultValueSql: "now()")
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ProductCustomSpecifications", x => x.Id);
                    table.CheckConstraint("CK_ProductCustomSpecifications_Position", "\"Position\" >= 0 AND \"Position\" < 20");
                    table.CheckConstraint("CK_ProductCustomSpecifications_Title", "char_length(btrim(\"Title\")) BETWEEN 1 AND 80");
                    table.CheckConstraint("CK_ProductCustomSpecifications_Value", "char_length(\"Value\") <= 500");
                    table.ForeignKey(
                        name: "FK_ProductCustomSpecifications_Products_ProductId",
                        column: x => x.ProductId,
                        principalTable: "Products",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_ProductCustomSpecifications_Tenants_TenantId",
                        column: x => x.TenantId,
                        principalTable: "Tenants",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.AddCheckConstraint(
                name: "CK_ProductAttributeValues_SelectTextLength",
                table: "ProductAttributeValues",
                sql: "\"DataType\" <> 'select' OR \"TextValue\" IS NULL OR char_length(\"TextValue\") <= 200");

            migrationBuilder.AddCheckConstraint(
                name: "CK_ProductAttributeValues_Shape_Select",
                table: "ProductAttributeValues",
                sql: "\"DataType\" <> 'select' OR ((\"OptionCode\" IS NOT NULL AND \"TextValue\" IS NULL AND \"NumberValue\" IS NULL AND \"BooleanValue\" IS NULL) OR (\"OptionCode\" IS NULL AND \"TextValue\" IS NOT NULL AND \"NumberValue\" IS NULL AND \"BooleanValue\" IS NULL))");

            migrationBuilder.AddCheckConstraint(
                name: "CK_GlobalCategoryAttributes_AllowCustom_SelectOnly",
                table: "GlobalCategoryAttributes",
                sql: "\"AllowCustom\" = false OR \"DataType\" = 'select'");

            migrationBuilder.CreateIndex(
                name: "IX_ProductCustomSpecifications_ProductId",
                table: "ProductCustomSpecifications",
                column: "ProductId");

            migrationBuilder.CreateIndex(
                name: "IX_ProductCustomSpecifications_TenantId_ProductId_Position",
                table: "ProductCustomSpecifications",
                columns: new[] { "TenantId", "ProductId", "Position" });

            // EF cannot model a functional index, so the case-insensitive title guard is raw DDL (§3.3).
            migrationBuilder.Sql(
                "CREATE UNIQUE INDEX \"UX_ProductCustomSpecifications_ProductId_Title\" " +
                "ON \"ProductCustomSpecifications\" (\"ProductId\", lower(\"Title\"));");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_ProductDrafts_GlobalCategory",
                table: "ProductDrafts");

            migrationBuilder.DropIndex(
                name: "IX_ProductDrafts_GlobalCategoryId",
                table: "ProductDrafts");

            migrationBuilder.DropColumn(
                name: "GlobalCategoryId",
                table: "ProductDrafts");

            migrationBuilder.DropTable(
                name: "ProductCustomSpecifications");

            migrationBuilder.DropCheckConstraint(
                name: "CK_ProductAttributeValues_SelectTextLength",
                table: "ProductAttributeValues");

            migrationBuilder.DropCheckConstraint(
                name: "CK_ProductAttributeValues_Shape_Select",
                table: "ProductAttributeValues");

            migrationBuilder.DropCheckConstraint(
                name: "CK_GlobalCategoryAttributes_AllowCustom_SelectOnly",
                table: "GlobalCategoryAttributes");

            migrationBuilder.DropColumn(
                name: "AllowCustom",
                table: "GlobalCategoryAttributes");

            migrationBuilder.DropColumn(
                name: "AllowCustomAttributes",
                table: "GlobalCategories");

            migrationBuilder.AddCheckConstraint(
                name: "CK_ProductAttributeValues_Shape_Select",
                table: "ProductAttributeValues",
                sql: "\"DataType\" <> 'select' OR (\"OptionCode\" IS NOT NULL AND \"TextValue\" IS NULL AND \"NumberValue\" IS NULL AND \"BooleanValue\" IS NULL)");
        }
    }
}
