using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// Data-only repair of the channel-post audit stamps (ADR-0020 decision 1 / triage 1.3.a).
    /// </summary>
    /// <remarks>
    /// <para>
    /// <see cref="TelegramCrm.Domain.Common.Entity"/> has no default and the context installs no stamping interceptor, so
    /// every <c>ChannelPosts</c> row inserted before the worker stamped the columns itself carries
    /// <c>0001-01-01 00:00:00+00</c>. The merchant card formats that as «۱۱ دی -۶۲۱». The worker now writes both
    /// columns on insert; this migration repairs the rows that are already there.
    /// </para>
    /// <para>
    /// The fallback is the row's first known status change — the earliest <c>channel.post.publish</c> outbox event of
    /// the same tenant and product, i.e. the instant the post actually went live — then a genuine
    /// <c>UpdatedAt</c> left by a later edit, and only then the migration instant. <c>now()</c> is stable within a
    /// single migration run, so a re-run on an already-repaired table touches nothing.
    /// </para>
    /// <para>
    /// No schema change: no column is added, dropped or retyped, and <c>CrmDbContextModelSnapshot</c> is untouched.
    /// </para>
    /// </remarks>
    public partial class BackfillChannelPostTimestamps : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // A timestamp before 2000 can only be the zero value of DateTimeOffset (the app was born in 2026), so the
            // predicate is "the stamp is the sentinel", stated in a way that also catches a value Npgsql may have
            // shifted by a time zone rule.
            migrationBuilder.Sql(
                """
                UPDATE "ChannelPosts" AS post
                SET "CreatedAt" = COALESCE(
                        first_publish."OccurredAt",
                        CASE WHEN post."UpdatedAt" >= TIMESTAMPTZ '2000-01-01 00:00:00+00'
                             THEN post."UpdatedAt" END,
                        now()),
                    "UpdatedAt" = COALESCE(
                        CASE WHEN post."UpdatedAt" >= TIMESTAMPTZ '2000-01-01 00:00:00+00'
                             THEN post."UpdatedAt" END,
                        first_publish."OccurredAt",
                        now())
                FROM (SELECT post_inner."Id",
                             (SELECT MIN(message."OccurredAt")
                              FROM "OutboxMessages" AS message
                              WHERE message."Type" = 'channel.post.publish'
                                AND message."TenantId" = post_inner."TenantId"
                                AND message."Payload" ->> 'productId' = post_inner."ProductId"::text) AS "OccurredAt"
                      FROM "ChannelPosts" AS post_inner
                      WHERE post_inner."CreatedAt" < TIMESTAMPTZ '2000-01-01 00:00:00+00'
                         OR post_inner."UpdatedAt" < TIMESTAMPTZ '2000-01-01 00:00:00+00') AS first_publish
                WHERE first_publish."Id" = post."Id";
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // Data-only repair: the previous value was the zero date, which is exactly the defect. Nothing to undo.
        }
    }
}
