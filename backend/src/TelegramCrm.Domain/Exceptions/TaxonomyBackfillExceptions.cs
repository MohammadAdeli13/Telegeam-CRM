namespace TelegramCrm.Domain.Exceptions;

/// <summary>
/// Raised when the post-seed backfill pipeline (v0.11.0 contract §3.4) cannot prove the v5.0.2 dataset
/// row exists before it backfills: the <c>GlobalTaxonomySeeds</c> proof row for the expected dataset
/// version is absent, so <c>other-products</c> may not exist either. Surface code
/// <c>taxonomy_seed_missing</c>; the host aborts on it instead of serving a half-linked catalogue.
/// </summary>
public sealed class TaxonomySeedMissingException : DomainException
{
    public TaxonomySeedMissingException(string expectedVersion)
        : base(
            "taxonomy_seed_missing",
            $"Post-seed backfill refused: no GlobalTaxonomySeeds row proves dataset v{expectedVersion} was applied.")
    {
        ExpectedVersion = expectedVersion;
    }

    public string ExpectedVersion { get; }
}

/// <summary>
/// Raised when the M1.5 zero-NULL proof fails before <c>Products.GlobalCategoryId SET NOT NULL</c>
/// (contract §3.8): at least one product is still unlinked, points at a missing category, or the
/// <c>other-products</c> leaf is absent or not the single allow-custom leaf. The constraint is never
/// applied on an unproven database.
/// </summary>
public sealed class TaxonomyBackfillIncompleteException : DomainException
{
    public TaxonomyBackfillIncompleteException(string detail)
        : base("taxonomy_backfill_incomplete", $"Global taxonomy backfill proof failed: {detail}.")
    {
    }
}
