using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// v0.6.0 defect F4: the dispatch lease. Adds one nullable column so a claim can be taken atomically, which the
    /// existing column set cannot express — <c>AttemptCount</c> counts transport failures only (a lease is not a failed
    /// attempt and must never consume one of the buyer's retries), and the campaign header has no per-recipient
    /// timestamp. Additive and nullable, so the deploy is safe on a live table and <c>Down</c> is a plain drop.
    /// </summary>
    public partial class AddV060CampaignRecipientLease : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "ClaimedAtUtc",
                table: "MerchantCampaignRecipients",
                type: "timestamp with time zone",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "ClaimedAtUtc",
                table: "MerchantCampaignRecipients");
        }
    }
}
