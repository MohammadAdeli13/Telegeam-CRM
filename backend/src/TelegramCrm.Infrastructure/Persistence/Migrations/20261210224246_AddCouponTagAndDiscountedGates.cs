using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddCouponTagAndDiscountedGates : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "AllowOnDiscountedProducts",
                table: "Coupons",
                type: "boolean",
                nullable: false,
                defaultValue: true);

            migrationBuilder.AddColumn<Guid>(
                name: "ApplicableTagId",
                table: "Coupons",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_Coupons_ApplicableTagId",
                table: "Coupons",
                column: "ApplicableTagId");

            migrationBuilder.CreateIndex(
                name: "IX_Coupons_TenantId_ApplicableTagId",
                table: "Coupons",
                columns: new[] { "TenantId", "ApplicableTagId" });

            migrationBuilder.AddForeignKey(
                name: "FK_Coupons_Tags_ApplicableTagId",
                table: "Coupons",
                column: "ApplicableTagId",
                principalTable: "Tags",
                principalColumn: "Id",
                onDelete: ReferentialAction.SetNull);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_Coupons_Tags_ApplicableTagId",
                table: "Coupons");

            migrationBuilder.DropIndex(
                name: "IX_Coupons_ApplicableTagId",
                table: "Coupons");

            migrationBuilder.DropIndex(
                name: "IX_Coupons_TenantId_ApplicableTagId",
                table: "Coupons");

            migrationBuilder.DropColumn(
                name: "AllowOnDiscountedProducts",
                table: "Coupons");

            migrationBuilder.DropColumn(
                name: "ApplicableTagId",
                table: "Coupons");
        }
    }
}
