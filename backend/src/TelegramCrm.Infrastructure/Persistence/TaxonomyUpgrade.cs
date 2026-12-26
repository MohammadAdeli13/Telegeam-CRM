using Microsoft.EntityFrameworkCore;
using TelegramCrm.Infrastructure.Taxonomy;

namespace TelegramCrm.Infrastructure.Persistence;

public static class TaxonomyUpgrade
{
    private const string _baseline = "20261223120000_MakeProductCategoryIdNullable";
    private const string _drop = "20261225171733_DropV0110LegacyCategoriesAndSpecifications";

    public static async Task MigrateAsync(CrmDbContext db, ITaxonomyBackfillPipeline pipeline, CancellationToken cancellationToken = default)
    {
        // Serialize the decision as well as the two migration stages: a stale pending list must
        // never cause a second replica to migrate backwards after the first has completed M2.
        await db.Database.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_lock(hashtext('telegram-crm:taxonomy-upgrade'))", cancellationToken).ConfigureAwait(false);
            try
            {
                var pending = await db.Database.GetPendingMigrationsAsync(cancellationToken).ConfigureAwait(false);
                if (pending.Contains(_drop, StringComparer.Ordinal))
                {
                    await db.Database.MigrateAsync(_baseline, cancellationToken).ConfigureAwait(false);
                    await pipeline.RunAsync(cancellationToken).ConfigureAwait(false);
                    await db.Database.MigrateAsync(cancellationToken).ConfigureAwait(false);
                }
                else
                {
                    await db.Database.MigrateAsync(cancellationToken).ConfigureAwait(false);
                    await pipeline.RunAsync(cancellationToken).ConfigureAwait(false);
                }
            }
            finally
            {
                await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_unlock(hashtext('telegram-crm:taxonomy-upgrade'))", CancellationToken.None).ConfigureAwait(false);
            }
        }
        finally
        {
            await db.Database.CloseConnectionAsync().ConfigureAwait(false);
        }
    }
}
