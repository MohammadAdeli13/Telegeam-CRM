using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// Adds the opt-in public web catalog flag (ADR-0015 §3.1). Hand-authored because <c>dotnet ef</c>
    /// is unavailable on the build host (AGENTS.md): the SQL is idempotent so applying the migration
    /// twice is a no-op, and existing rows take the <c>false</c> default — the flag ships dark.
    /// </summary>
    public partial class AddAllowPublicWebCatalog : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql(
                "ALTER TABLE \"Tenants\" ADD COLUMN IF NOT EXISTS \"AllowPublicWebCatalog\" boolean NOT NULL DEFAULT false;");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql(
                "ALTER TABLE \"Tenants\" DROP COLUMN IF EXISTS \"AllowPublicWebCatalog\";");
        }
    }
}
