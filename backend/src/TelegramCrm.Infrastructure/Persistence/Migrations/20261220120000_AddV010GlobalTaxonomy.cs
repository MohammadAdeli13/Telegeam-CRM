using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddV010GlobalTaxonomy : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // Shared database-level extension required by the TitleFa trigram index (v0.10.0 contract §3.5).
            migrationBuilder.Sql("CREATE EXTENSION IF NOT EXISTS pg_trgm;");

            migrationBuilder.AddColumn<Guid>(
                name: "GlobalCategoryId",
                table: "Products",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "GlobalCategories",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    Slug = table.Column<string>(type: "text", nullable: false),
                    ParentId = table.Column<Guid>(type: "uuid", nullable: true),
                    TitleFa = table.Column<string>(type: "text", nullable: false),
                    PathFa = table.Column<string>(type: "text", nullable: false),
                    Depth = table.Column<short>(type: "smallint", nullable: false),
                    SortOrder = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_GlobalCategories", x => x.Id);
                    table.UniqueConstraint("UX_GlobalCategories_Slug", x => x.Slug);
                    table.CheckConstraint("CK_GlobalCategories_Depth", "\"Depth\" BETWEEN 1 AND 3");
                    table.ForeignKey(
                        name: "FK_GlobalCategories_Parent",
                        column: x => x.ParentId,
                        principalTable: "GlobalCategories",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "GlobalTaxonomySeeds",
                columns: table => new
                {
                    DatasetVersion = table.Column<string>(type: "text", nullable: false),
                    TaxonomyChecksum = table.Column<string>(type: "text", nullable: false),
                    UnitsChecksum = table.Column<string>(type: "text", nullable: false),
                    AppliedAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false, defaultValueSql: "now()"),
                    MetaCounts = table.Column<string>(type: "jsonb", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_GlobalTaxonomySeeds", x => x.DatasetVersion);
                });

            migrationBuilder.CreateTable(
                name: "GlobalUnits",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    Code = table.Column<string>(type: "text", nullable: false),
                    TitleFa = table.Column<string>(type: "text", nullable: false),
                    Symbol = table.Column<string>(type: "text", nullable: false),
                    TaxOfficialCode = table.Column<string>(type: "text", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_GlobalUnits", x => x.Id);
                    table.UniqueConstraint("UX_GlobalUnits_Code", x => x.Code);
                });

            migrationBuilder.CreateTable(
                name: "GlobalCategoryAttributes",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    CategoryId = table.Column<Guid>(type: "uuid", nullable: false),
                    Code = table.Column<string>(type: "text", nullable: false),
                    TitleFa = table.Column<string>(type: "text", nullable: false),
                    GroupFa = table.Column<string>(type: "text", nullable: false),
                    DataType = table.Column<string>(type: "text", nullable: false),
                    UnitCode = table.Column<string>(type: "text", nullable: true),
                    IsRequired = table.Column<bool>(type: "boolean", nullable: false),
                    IsFilterable = table.Column<bool>(type: "boolean", nullable: false),
                    IsComparable = table.Column<bool>(type: "boolean", nullable: false),
                    IsVariant = table.Column<bool>(type: "boolean", nullable: false),
                    IsSpecVeto = table.Column<bool>(type: "boolean", nullable: false),
                    SortOrder = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_GlobalCategoryAttributes", x => x.Id);
                    table.UniqueConstraint("UX_GlobalCategoryAttributes_Category_Code", x => new { x.CategoryId, x.Code });
                    table.CheckConstraint("CK_GlobalCategoryAttributes_DataType", "\"DataType\" IN ('select', 'number', 'boolean', 'text')");
                    table.ForeignKey(
                        name: "FK_GlobalCategoryAttributes_Category",
                        column: x => x.CategoryId,
                        principalTable: "GlobalCategories",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_GlobalCategoryAttributes_Unit",
                        column: x => x.UnitCode,
                        principalTable: "GlobalUnits",
                        principalColumn: "Code",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "GlobalAttributeOptions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    AttributeId = table.Column<Guid>(type: "uuid", nullable: false),
                    Code = table.Column<string>(type: "text", nullable: false),
                    LabelFa = table.Column<string>(type: "text", nullable: false),
                    SortOrder = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_GlobalAttributeOptions", x => x.Id);
                    table.UniqueConstraint("UX_GlobalAttributeOptions_Attribute_Code", x => new { x.AttributeId, x.Code });
                    table.ForeignKey(
                        name: "FK_GlobalAttributeOptions_Attribute",
                        column: x => x.AttributeId,
                        principalTable: "GlobalCategoryAttributes",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "ProductAttributeValues",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    ProductId = table.Column<Guid>(type: "uuid", nullable: false),
                    AttributeId = table.Column<Guid>(type: "uuid", nullable: false),
                    DataType = table.Column<string>(type: "text", nullable: false),
                    TextValue = table.Column<string>(type: "text", nullable: true),
                    NumberValue = table.Column<decimal>(type: "numeric(18,4)", precision: 18, scale: 4, nullable: true),
                    BooleanValue = table.Column<bool>(type: "boolean", nullable: true),
                    OptionCode = table.Column<string>(type: "text", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ProductAttributeValues", x => x.Id);
                    table.UniqueConstraint("UX_ProductAttributeValues_Product_Attribute", x => new { x.ProductId, x.AttributeId });
                    table.CheckConstraint("CK_ProductAttributeValues_DataType", "\"DataType\" IN ('select', 'number', 'boolean', 'text')");
                    table.CheckConstraint("CK_ProductAttributeValues_Shape_Boolean", "\"DataType\" <> 'boolean' OR (\"BooleanValue\" IS NOT NULL AND \"TextValue\" IS NULL AND \"NumberValue\" IS NULL AND \"OptionCode\" IS NULL)");
                    table.CheckConstraint("CK_ProductAttributeValues_Shape_Number", "\"DataType\" <> 'number' OR (\"NumberValue\" IS NOT NULL AND \"TextValue\" IS NULL AND \"OptionCode\" IS NULL AND \"BooleanValue\" IS NULL)");
                    table.CheckConstraint("CK_ProductAttributeValues_Shape_Select", "\"DataType\" <> 'select' OR (\"OptionCode\" IS NOT NULL AND \"TextValue\" IS NULL AND \"NumberValue\" IS NULL AND \"BooleanValue\" IS NULL)");
                    table.CheckConstraint("CK_ProductAttributeValues_Shape_Text", "\"DataType\" <> 'text' OR (\"TextValue\" IS NOT NULL AND \"OptionCode\" IS NULL AND \"NumberValue\" IS NULL AND \"BooleanValue\" IS NULL)");
                    table.ForeignKey(
                        name: "FK_ProductAttributeValues_Attribute",
                        column: x => x.AttributeId,
                        principalTable: "GlobalCategoryAttributes",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_ProductAttributeValues_Product",
                        column: x => x.ProductId,
                        principalTable: "Products",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_Products_GlobalCategoryId",
                table: "Products",
                column: "GlobalCategoryId");

            migrationBuilder.CreateIndex(
                name: "IX_GlobalAttributeOptions_Attribute_SortOrder",
                table: "GlobalAttributeOptions",
                columns: new[] { "AttributeId", "SortOrder" });

            migrationBuilder.CreateIndex(
                name: "IX_GlobalCategories_Depth",
                table: "GlobalCategories",
                column: "Depth");

            migrationBuilder.CreateIndex(
                name: "IX_GlobalCategories_Parent_SortOrder",
                table: "GlobalCategories",
                columns: new[] { "ParentId", "SortOrder" });

            migrationBuilder.CreateIndex(
                name: "IX_GlobalCategoryAttributes_Category_IsVariant",
                table: "GlobalCategoryAttributes",
                columns: new[] { "CategoryId", "SortOrder" },
                filter: "\"IsVariant\" = true");

            migrationBuilder.CreateIndex(
                name: "IX_GlobalCategoryAttributes_UnitCode",
                table: "GlobalCategoryAttributes",
                column: "UnitCode");

            migrationBuilder.CreateIndex(
                name: "IX_ProductAttributeValues_Attribute_OptionCode",
                table: "ProductAttributeValues",
                columns: new[] { "AttributeId", "OptionCode" });

            migrationBuilder.Sql(
                "CREATE INDEX \"IX_GlobalCategories_TitleFa_Trgm\" " +
                "ON \"GlobalCategories\" USING gin (\"TitleFa\" gin_trgm_ops);");

            migrationBuilder.AddForeignKey(
                name: "FK_Products_GlobalCategory",
                table: "Products",
                column: "GlobalCategoryId",
                principalTable: "GlobalCategories",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // The pg_trgm extension is shared database-level infrastructure and is deliberately kept.
            migrationBuilder.Sql("DROP INDEX IF EXISTS \"IX_GlobalCategories_TitleFa_Trgm\";");

            migrationBuilder.DropForeignKey(
                name: "FK_Products_GlobalCategory",
                table: "Products");

            migrationBuilder.DropTable(
                name: "GlobalAttributeOptions");

            migrationBuilder.DropTable(
                name: "GlobalTaxonomySeeds");

            migrationBuilder.DropTable(
                name: "ProductAttributeValues");

            migrationBuilder.DropTable(
                name: "GlobalCategoryAttributes");

            migrationBuilder.DropTable(
                name: "GlobalCategories");

            migrationBuilder.DropTable(
                name: "GlobalUnits");

            migrationBuilder.DropIndex(
                name: "IX_Products_GlobalCategoryId",
                table: "Products");

            migrationBuilder.DropColumn(
                name: "GlobalCategoryId",
                table: "Products");
        }
    }
}
