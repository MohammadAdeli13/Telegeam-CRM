using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddV060DigitalDelivery : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "OrderDigitalDeliveries",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    OrderId = table.Column<Guid>(type: "uuid", nullable: false),
                    OrderItemId = table.Column<Guid>(type: "uuid", nullable: false),
                    ProductId = table.Column<Guid>(type: "uuid", nullable: false),
                    DeliveryType = table.Column<int>(type: "integer", nullable: false),
                    Status = table.Column<int>(type: "integer", nullable: false, defaultValue: 0),
                    DeliveredItemsJson = table.Column<string>(type: "jsonb", nullable: false, defaultValue: "[]"),
                    DeliveryNoteSnapshot = table.Column<string>(type: "character varying(1000)", maxLength: 1000, nullable: true),
                    FileStoragePath = table.Column<string>(type: "character varying(512)", maxLength: 512, nullable: true),
                    FileName = table.Column<string>(type: "character varying(260)", maxLength: 260, nullable: true),
                    FileContentType = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: true),
                    AttemptCount = table.Column<int>(type: "integer", nullable: false, defaultValue: 0),
                    LastAttemptAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    DeliveredAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    FailureReason = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: true),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_OrderDigitalDeliveries", x => x.Id);
                    table.ForeignKey(
                        name: "FK_OrderDigitalDeliveries_OrderItems_OrderItemId",
                        column: x => x.OrderItemId,
                        principalTable: "OrderItems",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_OrderDigitalDeliveries_Orders_OrderId",
                        column: x => x.OrderId,
                        principalTable: "Orders",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_OrderDigitalDeliveries_Products_ProductId",
                        column: x => x.ProductId,
                        principalTable: "Products",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_OrderDigitalDeliveries_Tenants_TenantId",
                        column: x => x.TenantId,
                        principalTable: "Tenants",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "ProductDigitalCodes",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    ProductId = table.Column<Guid>(type: "uuid", nullable: false),
                    CodeValue = table.Column<string>(type: "character varying(2000)", maxLength: 2000, nullable: false),
                    IsClaimed = table.Column<bool>(type: "boolean", nullable: false, defaultValue: false),
                    ClaimedOrderId = table.Column<Guid>(type: "uuid", nullable: true),
                    ClaimedOrderItemId = table.Column<Guid>(type: "uuid", nullable: true),
                    ClaimedAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    CreatedAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ProductDigitalCodes", x => x.Id);
                    table.ForeignKey(
                        name: "FK_ProductDigitalCodes_OrderItems_ClaimedOrderItemId",
                        column: x => x.ClaimedOrderItemId,
                        principalTable: "OrderItems",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ProductDigitalCodes_Orders_ClaimedOrderId",
                        column: x => x.ClaimedOrderId,
                        principalTable: "Orders",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_ProductDigitalCodes_Products_ProductId",
                        column: x => x.ProductId,
                        principalTable: "Products",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_ProductDigitalCodes_Tenants_TenantId",
                        column: x => x.TenantId,
                        principalTable: "Tenants",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "ProductDigitalConfigs",
                columns: table => new
                {
                    ProductId = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    Enabled = table.Column<bool>(type: "boolean", nullable: false),
                    DeliveryType = table.Column<int>(type: "integer", nullable: false, defaultValue: 0),
                    StaticContentText = table.Column<string>(type: "character varying(4000)", maxLength: 4000, nullable: true),
                    DeliveryNote = table.Column<string>(type: "character varying(1000)", maxLength: 1000, nullable: true),
                    SyncStockWithCodePool = table.Column<bool>(type: "boolean", nullable: false, defaultValue: true),
                    FileStoragePath = table.Column<string>(type: "character varying(512)", maxLength: 512, nullable: true),
                    FileName = table.Column<string>(type: "character varying(260)", maxLength: 260, nullable: true),
                    FileContentType = table.Column<string>(type: "character varying(120)", maxLength: 120, nullable: true),
                    FileSizeBytes = table.Column<long>(type: "bigint", nullable: true),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ProductDigitalConfigs", x => x.ProductId);
                    table.CheckConstraint("CK_ProductDigitalConfigs_DeliveryType", "\"DeliveryType\" IN (0, 1, 2, 3)");
                    table.CheckConstraint("CK_ProductDigitalConfigs_FileAsset", "\"DeliveryType\" <> 3 OR (\"FileStoragePath\" IS NOT NULL AND \"FileName\" IS NOT NULL AND \"FileSizeBytes\" IS NOT NULL)");
                    table.ForeignKey(
                        name: "FK_ProductDigitalConfigs_Products_ProductId",
                        column: x => x.ProductId,
                        principalTable: "Products",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_ProductDigitalConfigs_Tenants_TenantId",
                        column: x => x.TenantId,
                        principalTable: "Tenants",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_OrderDigitalDeliveries_OrderId",
                table: "OrderDigitalDeliveries",
                column: "OrderId");

            migrationBuilder.CreateIndex(
                name: "IX_OrderDigitalDeliveries_OrderItemId",
                table: "OrderDigitalDeliveries",
                column: "OrderItemId");

            migrationBuilder.CreateIndex(
                name: "IX_OrderDigitalDeliveries_ProductId",
                table: "OrderDigitalDeliveries",
                column: "ProductId");

            migrationBuilder.CreateIndex(
                name: "IX_OrderDigitalDeliveries_TenantId",
                table: "OrderDigitalDeliveries",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "IX_OrderDigitalDeliveries_TenantOrder",
                table: "OrderDigitalDeliveries",
                columns: new[] { "TenantId", "OrderId" });

            migrationBuilder.CreateIndex(
                name: "IX_OrderDigitalDeliveries_TenantStatus",
                table: "OrderDigitalDeliveries",
                columns: new[] { "TenantId", "Status", "CreatedAt" });

            migrationBuilder.CreateIndex(
                name: "UX_OrderDigitalDeliveries_TenantOrderItem",
                table: "OrderDigitalDeliveries",
                columns: new[] { "TenantId", "OrderItemId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ProductDigitalCodes_ClaimedOrderId",
                table: "ProductDigitalCodes",
                column: "ClaimedOrderId");

            migrationBuilder.CreateIndex(
                name: "IX_ProductDigitalCodes_ClaimedOrderItemId",
                table: "ProductDigitalCodes",
                column: "ClaimedOrderItemId");

            migrationBuilder.CreateIndex(
                name: "IX_ProductDigitalCodes_FreeClaim",
                table: "ProductDigitalCodes",
                columns: new[] { "TenantId", "ProductId", "IsClaimed", "CreatedAtUtc" });

            migrationBuilder.CreateIndex(
                name: "IX_ProductDigitalCodes_ProductId",
                table: "ProductDigitalCodes",
                column: "ProductId");

            migrationBuilder.CreateIndex(
                name: "IX_ProductDigitalCodes_TenantId",
                table: "ProductDigitalCodes",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "UX_ProductDigitalCodes_TenantProductCode",
                table: "ProductDigitalCodes",
                columns: new[] { "TenantId", "ProductId", "CodeValue" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ProductDigitalConfigs_TenantId",
                table: "ProductDigitalConfigs",
                column: "TenantId");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "OrderDigitalDeliveries");

            migrationBuilder.DropTable(
                name: "ProductDigitalCodes");

            migrationBuilder.DropTable(
                name: "ProductDigitalConfigs");
        }
    }
}
