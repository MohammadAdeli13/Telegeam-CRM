using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddCategorySpecificationTemplate : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "SpecificationTemplateJson",
                table: "Categories",
                type: "jsonb",
                nullable: false,
                defaultValue: "[]");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Categories_SpecificationTemplate",
                table: "Categories",
                sql: "CASE WHEN jsonb_typeof(\"SpecificationTemplateJson\") = 'array' THEN jsonb_array_length(\"SpecificationTemplateJson\") <= 30 ELSE false END");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "CK_Categories_SpecificationTemplate",
                table: "Categories");

            migrationBuilder.DropColumn(
                name: "SpecificationTemplateJson",
                table: "Categories");
        }
    }
}
