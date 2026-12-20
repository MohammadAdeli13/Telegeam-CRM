using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddV090VariantsDigitalAndStaffExpiry : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // ProductDigitalConfigs switches from a shared ProductId PK to its own surrogate Id (v0.9.0).
            // gen_random_uuid() backfills existing rows in the same statement; the model keeps
            // ValueGeneratedNever, so new rows are assigned by the Entity base (Guid.NewGuid()).
            migrationBuilder.DropPrimaryKey(
                name: "PK_ProductDigitalConfigs",
                table: "ProductDigitalConfigs");

            migrationBuilder.AddColumn<Guid>(
                name: "Id",
                table: "ProductDigitalConfigs",
                type: "uuid",
                nullable: false,
                defaultValueSql: "gen_random_uuid()");

            migrationBuilder.AddPrimaryKey(
                name: "PK_ProductDigitalConfigs",
                table: "ProductDigitalConfigs",
                column: "Id");

            migrationBuilder.AddColumn<Guid>(
                name: "VariantId",
                table: "ProductDigitalConfigs",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "VariantId",
                table: "ProductDigitalCodes",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "VariantId",
                table: "OrderDigitalDeliveries",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "AccessDurationDays",
                table: "TenantInvitations",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "AccessExpiresAtUtc",
                table: "TenantMembers",
                type: "timestamp with time zone",
                nullable: true);

            // Variant price becomes nullable: NULL inherits the product base price. NULL passes the existing
            // CK_ProductVariants_Price (">= 0") in SQL, which is correct.
            migrationBuilder.AlterColumn<decimal>(
                name: "Price",
                table: "ProductVariants",
                type: "numeric(18,2)",
                nullable: true,
                oldClrType: typeof(decimal),
                oldType: "numeric(18,2)",
                oldNullable: false);

            migrationBuilder.DropCheckConstraint(
                name: "CK_ProductVariants_CompareAtPrice",
                table: "ProductVariants");

            migrationBuilder.AddCheckConstraint(
                name: "CK_ProductVariants_CompareAtPrice",
                table: "ProductVariants",
                sql: "\"Price\" IS NULL OR \"CompareAtPrice\" IS NULL OR \"CompareAtPrice\" > \"Price\"");

            migrationBuilder.AddForeignKey(
                name: "FK_ProductDigitalConfigs_ProductVariants_VariantId",
                table: "ProductDigitalConfigs",
                column: "VariantId",
                principalTable: "ProductVariants",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);

            migrationBuilder.AddForeignKey(
                name: "FK_ProductDigitalCodes_ProductVariants_VariantId",
                table: "ProductDigitalCodes",
                column: "VariantId",
                principalTable: "ProductVariants",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);

            migrationBuilder.AddForeignKey(
                name: "FK_OrderDigitalDeliveries_ProductVariants_VariantId",
                table: "OrderDigitalDeliveries",
                column: "VariantId",
                principalTable: "ProductVariants",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);

            // NULLS NOT DISTINCT: product-level rows (VariantId NULL) conflict with each other exactly like
            // the old shared-PK rows did — at most one configuration per scope.
            migrationBuilder.CreateIndex(
                name: "UX_ProductDigitalConfigs_Tenant_Product_Variant",
                table: "ProductDigitalConfigs",
                columns: new[] { "TenantId", "ProductId", "VariantId" },
                unique: true)
                .Annotation("Npgsql:NullsDistinct", false);

            migrationBuilder.CreateIndex(
                name: "IX_ProductDigitalCodes_Tenant_Product_Variant_Claimed",
                table: "ProductDigitalCodes",
                columns: new[] { "TenantId", "ProductId", "VariantId", "IsClaimed" });

            migrationBuilder.AddCheckConstraint(
                name: "CK_TenantInvitations_AccessDurationDays",
                table: "TenantInvitations",
                sql: "\"AccessDurationDays\" IS NULL OR (\"AccessDurationDays\" >= 1 AND \"AccessDurationDays\" <= 3650)");

            migrationBuilder.AddCheckConstraint(
                name: "CK_TenantMembers_OwnerNeverExpires",
                table: "TenantMembers",
                sql: "\"Role\" <> 'MerchantOwner' OR \"AccessExpiresAtUtc\" IS NULL");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "CK_TenantMembers_OwnerNeverExpires",
                table: "TenantMembers");

            migrationBuilder.DropCheckConstraint(
                name: "CK_TenantInvitations_AccessDurationDays",
                table: "TenantInvitations");

            migrationBuilder.DropIndex(
                name: "IX_ProductDigitalCodes_Tenant_Product_Variant_Claimed",
                table: "ProductDigitalCodes");

            migrationBuilder.DropIndex(
                name: "UX_ProductDigitalConfigs_Tenant_Product_Variant",
                table: "ProductDigitalConfigs");

            migrationBuilder.DropForeignKey(
                name: "FK_OrderDigitalDeliveries_ProductVariants_VariantId",
                table: "OrderDigitalDeliveries");

            migrationBuilder.DropForeignKey(
                name: "FK_ProductDigitalCodes_ProductVariants_VariantId",
                table: "ProductDigitalCodes");

            migrationBuilder.DropForeignKey(
                name: "FK_ProductDigitalConfigs_ProductVariants_VariantId",
                table: "ProductDigitalConfigs");

            migrationBuilder.DropCheckConstraint(
                name: "CK_ProductVariants_CompareAtPrice",
                table: "ProductVariants");

            migrationBuilder.AddCheckConstraint(
                name: "CK_ProductVariants_CompareAtPrice",
                table: "ProductVariants",
                sql: "\"CompareAtPrice\" IS NULL OR \"CompareAtPrice\" > \"Price\"");

            migrationBuilder.AlterColumn<decimal>(
                name: "Price",
                table: "ProductVariants",
                type: "numeric(18,2)",
                nullable: false,
                oldClrType: typeof(decimal),
                oldType: "numeric(18,2)",
                oldNullable: true);

            migrationBuilder.DropColumn(
                name: "AccessExpiresAtUtc",
                table: "TenantMembers");

            migrationBuilder.DropColumn(
                name: "AccessDurationDays",
                table: "TenantInvitations");

            migrationBuilder.DropColumn(
                name: "VariantId",
                table: "OrderDigitalDeliveries");

            migrationBuilder.DropColumn(
                name: "VariantId",
                table: "ProductDigitalCodes");

            migrationBuilder.DropColumn(
                name: "VariantId",
                table: "ProductDigitalConfigs");

            migrationBuilder.DropPrimaryKey(
                name: "PK_ProductDigitalConfigs",
                table: "ProductDigitalConfigs");

            migrationBuilder.DropColumn(
                name: "Id",
                table: "ProductDigitalConfigs");

            migrationBuilder.AddPrimaryKey(
                name: "PK_ProductDigitalConfigs",
                table: "ProductDigitalConfigs",
                column: "ProductId");
        }
    }
}
