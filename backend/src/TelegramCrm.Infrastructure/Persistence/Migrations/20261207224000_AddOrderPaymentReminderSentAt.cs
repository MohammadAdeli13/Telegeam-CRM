using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// W1 — the once-only claim token for the pre-deadline payment reminder (ADR-0008 §1). Nullable, no
    /// default and no backfill: existing orders stay <c>NULL</c> and therefore remain eligible for exactly one
    /// reminder. The auto-cancel sweep is untouched by this column.
    /// </summary>
    public partial class AddOrderPaymentReminderSentAt : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "PaymentReminderSentAt",
                table: "Orders",
                type: "timestamp with time zone",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "PaymentReminderSentAt",
                table: "Orders");
        }
    }
}
