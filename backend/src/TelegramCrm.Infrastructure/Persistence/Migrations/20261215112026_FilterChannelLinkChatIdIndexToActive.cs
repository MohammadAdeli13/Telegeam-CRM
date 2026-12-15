using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// Makes a Telegram chat id unique among the <em>active</em> channel links instead of unique across the whole
    /// table, so a chat one shop unlinked can be linked by another shop.
    /// </summary>
    /// <remarks>
    /// <para>
    /// A shop that unlinks keeps its row: drafts, sessions and posts reference it, so deleting it would destroy the
    /// ingestion audit trail. The old biunique index on <c>ChatId</c> therefore burned a chat id for the lifetime
    /// of the database — no second row for that chat could be inserted, and the connect endpoint rejected the link
    /// even when the historical row belonged to a shop that had already unlinked.
    /// </para>
    /// <para>
    /// The replacement keeps the guarantee that matters — one live channel per chat — while letting several shops
    /// hold an inactive row for the same chat. <c>ChannelDraftService.ConnectAsync</c> resolves the conflict against
    /// the active row only and masks the remaining race as <c>409 channel_already_linked</c>.
    /// </para>
    /// <para>
    /// Safe on a live table: the previous index was unique over the whole column, so every existing row already has
    /// a distinct <c>ChatId</c> and the narrower filtered index cannot reject existing data. It is one
    /// <c>CREATE UNIQUE INDEX</c> over a table with one row per linked channel — no backfill, no rewrite of rows.
    /// <see cref="Down"/> cannot silently restore a rule the data now violates: PostgreSQL raises 23505 if several
    /// inactive rows for one chat exist, instead of discarding them.
    /// </para>
    /// </remarks>
    public partial class FilterChannelLinkChatIdIndexToActive : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_ChannelLinks_ChatId",
                table: "ChannelLinks");

            migrationBuilder.CreateIndex(
                name: "IX_ChannelLinks_ChatId",
                table: "ChannelLinks",
                column: "ChatId",
                unique: true,
                filter: "\"IsActive\" = true");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_ChannelLinks_ChatId",
                table: "ChannelLinks");

            migrationBuilder.CreateIndex(
                name: "IX_ChannelLinks_ChatId",
                table: "ChannelLinks",
                column: "ChatId",
                unique: true);
        }
    }
}
