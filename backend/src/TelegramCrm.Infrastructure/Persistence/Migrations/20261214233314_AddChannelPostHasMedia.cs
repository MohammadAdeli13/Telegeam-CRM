using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// Stores the shape of a published post — the fact that decides whether the Bot API measures its body against the
    /// 1024-character caption limit or the 4096-character text limit.
    /// </summary>
    /// <remarks>
    /// Additive and safe on a live table: one non-null <c>boolean</c> with a constant default, so PostgreSQL 16 fills
    /// the existing rows from the catalogue without rewriting the heap. The backfill below then marks the posts that
    /// provably carried media.
    /// </remarks>
    public partial class AddChannelPostHasMedia : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "HasMedia",
                table: "ChannelPosts",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            // Backfill: the shapes that are media with certainty — an album (`MediaGroupId` is set) or a post whose
            // body is spread over more than one message.
            //
            // KNOWN GAP, stated on purpose: a post published before this column existed whose product had exactly ONE
            // photo backfills as HasMedia = false. `sendPhoto` returns neither an album id nor a second message id, and
            // nothing stored distinguishes such a post from a text post, so guessing is not available here. Those rows
            // stay correct because ChannelPostWorker.EditAsync falls back to the media budget when the Bot API answers
            // «message caption is too long», and because the next publish of the product stamps the column from the
            // photos it actually sent.
            migrationBuilder.Sql(
                """
                UPDATE "ChannelPosts"
                SET "HasMedia" = true
                WHERE "MediaGroupId" IS NOT NULL OR cardinality("MessageIds") > 1;
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "HasMedia",
                table: "ChannelPosts");
        }
    }
}
