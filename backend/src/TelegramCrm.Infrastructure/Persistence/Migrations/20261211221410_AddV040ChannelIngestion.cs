using System;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql.EntityFrameworkCore.PostgreSQL.Metadata;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddV040ChannelIngestion : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "CategoryId",
                table: "ProductDrafts",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<long>(
                name: "Seq",
                table: "ProductDrafts",
                type: "bigint",
                nullable: false,
                defaultValue: 0L)
                .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityAlwaysColumn);

            migrationBuilder.CreateIndex(
                name: "IX_ProductDrafts_TenantId_Seq",
                table: "ProductDrafts",
                columns: new[] { "TenantId", "Seq" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_ProductDrafts_TenantId_Seq",
                table: "ProductDrafts");

            migrationBuilder.DropColumn(
                name: "CategoryId",
                table: "ProductDrafts");

            migrationBuilder.DropColumn(
                name: "Seq",
                table: "ProductDrafts");
        }
    }
}
