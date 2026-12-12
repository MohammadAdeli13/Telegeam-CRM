using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddV040FeatureFlagsIdempotencyAndOrderFilterIndexes : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "FeatureFlags",
                table: "Tenants",
                type: "jsonb",
                nullable: false,
                defaultValue: "{}");

            migrationBuilder.CreateTable(
                name: "IdempotencyRecords",
                columns: table => new
                {
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    Scope = table.Column<string>(type: "character varying(40)", maxLength: 40, nullable: false),
                    Key = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: false),
                    RequestHash = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    StatusCode = table.Column<int>(type: "integer", nullable: false),
                    ResponseJson = table.Column<string>(type: "jsonb", nullable: false),
                    ExpiresAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_IdempotencyRecords", x => new { x.TenantId, x.Scope, x.Key });
                });

            migrationBuilder.CreateIndex(
                name: "IX_Orders_TenantId_CarrierName",
                table: "Orders",
                columns: new[] { "TenantId", "CarrierName" });

            migrationBuilder.CreateIndex(
                name: "IX_Orders_TenantId_PaymentMethod",
                table: "Orders",
                columns: new[] { "TenantId", "PaymentMethod" });

            migrationBuilder.CreateIndex(
                name: "IX_Orders_TenantId_TrackingCode",
                table: "Orders",
                columns: new[] { "TenantId", "TrackingCode" });

            migrationBuilder.CreateIndex(
                name: "IX_IdempotencyRecords_ExpiresAt",
                table: "IdempotencyRecords",
                column: "ExpiresAt");

            migrationBuilder.CreateIndex(
                name: "IX_IdempotencyRecords_Id",
                table: "IdempotencyRecords",
                column: "Id",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "IdempotencyRecords");

            migrationBuilder.DropIndex(
                name: "IX_Orders_TenantId_CarrierName",
                table: "Orders");

            migrationBuilder.DropIndex(
                name: "IX_Orders_TenantId_PaymentMethod",
                table: "Orders");

            migrationBuilder.DropIndex(
                name: "IX_Orders_TenantId_TrackingCode",
                table: "Orders");

            migrationBuilder.DropColumn(
                name: "FeatureFlags",
                table: "Tenants");
        }
    }
}
