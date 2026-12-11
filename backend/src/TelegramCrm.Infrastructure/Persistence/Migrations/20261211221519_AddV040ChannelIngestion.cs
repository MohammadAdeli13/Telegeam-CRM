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
            migrationBuilder.CreateTable(
                name: "ChannelLinks",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    ChatId = table.Column<long>(type: "bigint", nullable: false),
                    Username = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    Title = table.Column<string>(type: "character varying(255)", maxLength: 255, nullable: false),
                    IsActive = table.Column<bool>(type: "boolean", nullable: false),
                    LinkedByTelegramUserId = table.Column<long>(type: "bigint", nullable: true),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ChannelLinks", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "IngestionSessions",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    ChatId = table.Column<long>(type: "bigint", nullable: false),
                    Status = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                    DraftCount = table.Column<int>(type: "integer", nullable: false),
                    ClosedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_IngestionSessions", x => x.Id);
                });

            migrationBuilder.CreateTable(
                name: "ProductDrafts",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    Seq = table.Column<long>(type: "bigint", nullable: false)
                        .Annotation("Npgsql:ValueGenerationStrategy", NpgsqlValueGenerationStrategy.IdentityAlwaysColumn),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    SessionId = table.Column<Guid>(type: "uuid", nullable: false),
                    MediaGroupId = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    SourceChatId = table.Column<long>(type: "bigint", nullable: false),
                    SourceMessageIds = table.Column<int[]>(type: "integer[]", nullable: false),
                    FirstMessageId = table.Column<int>(type: "integer", nullable: false),
                    Caption = table.Column<string>(type: "text", nullable: false),
                    MediaJson = table.Column<string>(type: "jsonb", nullable: false),
                    Title = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: true),
                    Price = table.Column<decimal>(type: "numeric(18,2)", precision: 18, scale: 2, nullable: true),
                    Description = table.Column<string>(type: "text", nullable: true),
                    CategoryId = table.Column<Guid>(type: "uuid", nullable: true),
                    Status = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                    DuplicateOfProductId = table.Column<Guid>(type: "uuid", nullable: true),
                    DuplicateOfDraftId = table.Column<Guid>(type: "uuid", nullable: true),
                    ProductId = table.Column<Guid>(type: "uuid", nullable: true),
                    ExpiresAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ProductDrafts", x => x.Id);
                });

            migrationBuilder.CreateIndex(
                name: "IX_ChannelLinks_ChatId",
                table: "ChannelLinks",
                column: "ChatId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ChannelLinks_TenantId",
                table: "ChannelLinks",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "IX_ChannelLinks_TenantId_IsActive",
                table: "ChannelLinks",
                columns: new[] { "TenantId", "IsActive" });

            migrationBuilder.CreateIndex(
                name: "IX_IngestionSessions_TenantId",
                table: "IngestionSessions",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "IX_IngestionSessions_TenantId_ChatId",
                table: "IngestionSessions",
                columns: new[] { "TenantId", "ChatId" },
                unique: true,
                filter: "\"Status\" = 'open'");

            migrationBuilder.CreateIndex(
                name: "IX_ProductDrafts_Status_ExpiresAt",
                table: "ProductDrafts",
                columns: new[] { "Status", "ExpiresAt" });

            migrationBuilder.CreateIndex(
                name: "IX_ProductDrafts_TenantId",
                table: "ProductDrafts",
                column: "TenantId");

            migrationBuilder.CreateIndex(
                name: "IX_ProductDrafts_TenantId_Seq",
                table: "ProductDrafts",
                columns: new[] { "TenantId", "Seq" });

            migrationBuilder.CreateIndex(
                name: "IX_ProductDrafts_TenantId_SourceChatId_FirstMessageId",
                table: "ProductDrafts",
                columns: new[] { "TenantId", "SourceChatId", "FirstMessageId" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ProductDrafts_TenantId_SourceChatId_MediaGroupId",
                table: "ProductDrafts",
                columns: new[] { "TenantId", "SourceChatId", "MediaGroupId" });

            migrationBuilder.CreateIndex(
                name: "IX_ProductDrafts_TenantId_Status",
                table: "ProductDrafts",
                columns: new[] { "TenantId", "Status" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "ChannelLinks");

            migrationBuilder.DropTable(
                name: "IngestionSessions");

            migrationBuilder.DropTable(
                name: "ProductDrafts");
        }
    }
}
