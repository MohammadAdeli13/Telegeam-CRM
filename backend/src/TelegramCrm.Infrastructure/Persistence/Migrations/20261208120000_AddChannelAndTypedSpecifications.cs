using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TelegramCrm.Infrastructure.Persistence.Migrations
{
    /// <summary>
    /// ADR-0009 §2.1/§2.6: the shop channel column plus the typed specification-template shape.
    /// </summary>
    /// <remarks>
    /// The template rewrite is idempotent by predicate: only a JSON array whose first element is a
    /// string is legacy, so re-running this statement is a no-op and already-object rows are
    /// untouched. EF's migration history is still what prevents a second application.
    /// <para>
    /// Rolling back (<see cref="Down"/>) converts every definition back to its bare <c>key</c>
    /// string. That is <b>lossy</b>: <c>type</c> and <c>options</c> are discarded, so choice
    /// definitions come back as text and a later re-apply cannot recover the option lists.
    /// </para>
    /// </remarks>
    public partial class AddChannelAndTypedSpecifications : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "TelegramChannel",
                table: "Tenants",
                type: "character varying(255)",
                maxLength: 255,
                nullable: true);

            migrationBuilder.Sql("""
                UPDATE "Categories"
                SET "SpecificationTemplateJson" = COALESCE((
                    SELECT jsonb_agg(
                        jsonb_build_object('key', t.value, 'type', 'text', 'options', '[]'::jsonb)
                        ORDER BY t.ord)
                    FROM jsonb_array_elements_text("SpecificationTemplateJson") WITH ORDINALITY AS t(value, ord)
                ), '[]'::jsonb)
                WHERE jsonb_typeof("SpecificationTemplateJson") = 'array'
                  AND jsonb_array_length("SpecificationTemplateJson") > 0
                  AND jsonb_typeof("SpecificationTemplateJson"->0) = 'string';
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // Lossy by design: type/options cannot be represented as string[]. See the class remark.
            migrationBuilder.Sql("""
                UPDATE "Categories"
                SET "SpecificationTemplateJson" = COALESCE((
                    SELECT jsonb_agg(elem->>'key' ORDER BY t.ord)
                    FROM jsonb_array_elements("SpecificationTemplateJson") WITH ORDINALITY AS t(elem, ord)
                    WHERE elem ? 'key'
                ), '[]'::jsonb)
                WHERE jsonb_typeof("SpecificationTemplateJson") = 'array'
                  AND jsonb_array_length("SpecificationTemplateJson") > 0
                  AND jsonb_typeof("SpecificationTemplateJson"->0) = 'object';
                """);

            migrationBuilder.DropColumn(
                name: "TelegramChannel",
                table: "Tenants");
        }
    }
}
