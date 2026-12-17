using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddV080StaffRbac : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "PermissionsJson",
                table: "TenantMembers",
                type: "jsonb",
                nullable: false,
                defaultValue: "[]");

            migrationBuilder.CreateTable(
                name: "TenantInvitations",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TenantId = table.Column<Guid>(type: "uuid", nullable: false),
                    TokenHash = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    PermissionsJson = table.Column<string>(type: "jsonb", nullable: false, defaultValue: "[]"),
                    ExpiresAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    RevokedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    AcceptedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: true),
                    AcceptedByUserId = table.Column<Guid>(type: "uuid", nullable: true),
                    CreatedByUserId = table.Column<Guid>(type: "uuid", nullable: false),
                    Label = table.Column<string>(type: "character varying(60)", maxLength: 60, nullable: true),
                    CreatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_TenantInvitations", x => x.Id);
                    table.CheckConstraint("CK_TenantInvitations_ExpiresAfterCreated", "\"ExpiresAt\" > \"CreatedAt\"");
                    table.CheckConstraint("CK_TenantInvitations_PermissionsJson_IsArray", "jsonb_typeof(\"PermissionsJson\") = 'array'");
                    table.CheckConstraint("CK_TenantInvitations_PermissionsJson_MaxItems", "CASE WHEN jsonb_typeof(\"PermissionsJson\") = 'array' THEN jsonb_array_length(\"PermissionsJson\") <= 16 ELSE false END");
                    table.CheckConstraint("CK_TenantInvitations_TokenHash_Hex64", "\"TokenHash\" ~ '^[0-9a-f]{64}$'");
                    table.ForeignKey(
                        name: "FK_TenantInvitations_Tenants_TenantId",
                        column: x => x.TenantId,
                        principalTable: "Tenants",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_TenantInvitations_Users_AcceptedByUserId",
                        column: x => x.AcceptedByUserId,
                        principalTable: "Users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_TenantInvitations_Users_CreatedByUserId",
                        column: x => x.CreatedByUserId,
                        principalTable: "Users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.AddCheckConstraint(
                name: "CK_TenantMembers_PermissionsJson_IsArray",
                table: "TenantMembers",
                sql: "jsonb_typeof(\"PermissionsJson\") = 'array'");

            migrationBuilder.AddCheckConstraint(
                name: "CK_TenantMembers_PermissionsJson_MaxItems",
                table: "TenantMembers",
                sql: "CASE WHEN jsonb_typeof(\"PermissionsJson\") = 'array' THEN jsonb_array_length(\"PermissionsJson\") <= 16 ELSE false END");

            migrationBuilder.CreateIndex(
                name: "IX_TenantInvitations_AcceptedByUserId",
                table: "TenantInvitations",
                column: "AcceptedByUserId");

            migrationBuilder.CreateIndex(
                name: "IX_TenantInvitations_CreatedByUserId",
                table: "TenantInvitations",
                column: "CreatedByUserId");

            migrationBuilder.CreateIndex(
                name: "IX_TenantInvitations_TenantId_Open",
                table: "TenantInvitations",
                column: "TenantId",
                filter: "\"AcceptedAt\" IS NULL AND \"RevokedAt\" IS NULL");

            migrationBuilder.CreateIndex(
                name: "UX_TenantInvitations_TokenHash",
                table: "TenantInvitations",
                column: "TokenHash",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "TenantInvitations");

            migrationBuilder.DropCheckConstraint(
                name: "CK_TenantMembers_PermissionsJson_IsArray",
                table: "TenantMembers");

            migrationBuilder.DropCheckConstraint(
                name: "CK_TenantMembers_PermissionsJson_MaxItems",
                table: "TenantMembers");

            migrationBuilder.DropColumn(
                name: "PermissionsJson",
                table: "TenantMembers");
        }
    }
}
