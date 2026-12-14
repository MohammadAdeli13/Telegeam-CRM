using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddV060Campaigns : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "IsBotBlocked",
                table: "Customers",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<bool>(
                name: "MarketingOptOut",
                table: "Customers",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "MarketingOptOutAtUtc",
                table: "Customers",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.CreateTable(
                name: "MerchantCampaigns",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    Title = table.Column<string>(type: "character varying(120)", maxLength: 120, nullable: false),
                    MessageBody = table.Column<string>(type: "character varying(2000)", maxLength: 2000, nullable: false),
                    AudienceType = table.Column<int>(type: "integer", nullable: false, defaultValue: 0),
                    FilterTagId = table.Column<Guid>(type: "uuid", nullable: true),
                    InactiveDays = table.Column<int>(type: "integer", nullable: true),
                    CtaType = table.Column<int>(type: "integer", nullable: false, defaultValue: 0),
                    CtaProductId = table.Column<Guid>(type: "uuid", nullable: true),
                    Status = table.Column<int>(type: "integer", nullable: false, defaultValue: 0),
                    TotalMatched = table.Column<int>(type: "integer", nullable: false, defaultValue: 0),
                    EligibleCount = table.Column<int>(type: "integer", nullable: false, defaultValue: 0),
                    SkippedOptOutCount = table.Column<int>(type: "integer", nullable: false, defaultValue: 0),
                    SkippedBlockedCount = table.Column<int>(type: "integer", nullable: false, defaultValue: 0),
                    SentCount = table.Column<int>(type: "integer", nullable: false, defaultValue: 0),
                    FailedCount = table.Column<int>(type: "integer", nullable: false, defaultValue: 0),
                    BlockedCount = table.Column<int>(type: "integer", nullable: false, defaultValue: 0),
                    CreatedByUserId = table.Column<Guid>(type: "uuid", nullable: false),
                    StartedAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    CompletedAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_MerchantCampaigns", x => x.Id);
                    table.CheckConstraint("CK_MerchantCampaigns_Audience", "(\"AudienceType\" <> 1 OR \"FilterTagId\" IS NOT NULL) AND (\"AudienceType\" <> 2 OR (\"InactiveDays\" IS NOT NULL AND \"InactiveDays\" > 0 AND \"InactiveDays\" <= 365)) AND (\"CtaType\" <> 2 OR \"CtaProductId\" IS NOT NULL)");
                    table.ForeignKey(
                        name: "FK_MerchantCampaigns_Products_CtaProductId",
                        column: x => x.CtaProductId,
                        principalTable: "Products",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_MerchantCampaigns_Tags_FilterTagId",
                        column: x => x.FilterTagId,
                        principalTable: "Tags",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_MerchantCampaigns_Tenants_TenantId",
                        column: x => x.TenantId,
                        principalTable: "Tenants",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_MerchantCampaigns_Users_CreatedByUserId",
                        column: x => x.CreatedByUserId,
                        principalTable: "Users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "MerchantCampaignRecipients",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    CampaignId = table.Column<Guid>(type: "uuid", nullable: false),
                    CustomerId = table.Column<Guid>(type: "uuid", nullable: false),
                    TelegramUserId = table.Column<long>(type: "bigint", nullable: false),
                    Status = table.Column<int>(type: "integer", nullable: false, defaultValue: 0),
                    ErrorCode = table.Column<string>(type: "character varying(80)", maxLength: 80, nullable: true),
                    AttemptCount = table.Column<int>(type: "integer", nullable: false, defaultValue: 0),
                    SentAtUtc = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_MerchantCampaignRecipients", x => x.Id);
                    table.ForeignKey(
                        name: "FK_MerchantCampaignRecipients_Customers_CustomerId",
                        column: x => x.CustomerId,
                        principalTable: "Customers",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_MerchantCampaignRecipients_MerchantCampaigns_CampaignId",
                        column: x => x.CampaignId,
                        principalTable: "MerchantCampaigns",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "FK_MerchantCampaignRecipients_Tenants_TenantId",
                        column: x => x.TenantId,
                        principalTable: "Tenants",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_MerchantCampaignRecipients_CustomerId",
                table: "MerchantCampaignRecipients",
                column: "CustomerId");

            migrationBuilder.CreateIndex(
                name: "IX_MerchantCampaignRecipients_StatusCampaignId",
                table: "MerchantCampaignRecipients",
                columns: new[] { "Status", "CampaignId", "Id" });

            migrationBuilder.CreateIndex(
                name: "IX_MerchantCampaignRecipients_TenantCampaign",
                table: "MerchantCampaignRecipients",
                columns: new[] { "TenantId", "CampaignId", "Status" });

            migrationBuilder.CreateIndex(
                name: "IX_MerchantCampaignRecipients_TenantId",
                table: "MerchantCampaignRecipients",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "UX_MerchantCampaignRecipients_CampaignCustomer",
                table: "MerchantCampaignRecipients",
                columns: new[] { "CampaignId", "CustomerId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_MerchantCampaigns_CreatedByUserId",
                table: "MerchantCampaigns",
                column: "CreatedByUserId");

            migrationBuilder.CreateIndex(
                name: "IX_MerchantCampaigns_CtaProductId",
                table: "MerchantCampaigns",
                column: "CtaProductId");

            migrationBuilder.CreateIndex(
                name: "IX_MerchantCampaigns_FilterTagId",
                table: "MerchantCampaigns",
                column: "FilterTagId");

            migrationBuilder.CreateIndex(
                name: "IX_MerchantCampaigns_TenantId",
                table: "MerchantCampaigns",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "IX_MerchantCampaigns_TenantStatusCreated",
                table: "MerchantCampaigns",
                columns: new[] { "TenantId", "Status", "CreatedAt" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "MerchantCampaignRecipients");

            migrationBuilder.DropTable(
                name: "MerchantCampaigns");

            migrationBuilder.DropColumn(
                name: "IsBotBlocked",
                table: "Customers");

            migrationBuilder.DropColumn(
                name: "MarketingOptOut",
                table: "Customers");

            migrationBuilder.DropColumn(
                name: "MarketingOptOutAtUtc",
                table: "Customers");
        }
    }
}
