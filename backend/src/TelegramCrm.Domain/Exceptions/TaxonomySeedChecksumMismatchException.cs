namespace TelegramCrm.Domain.Exceptions;

/// <summary>
/// Raised when the two embedded taxonomy seed files disagree on <c>meta.version</c> (or diverge from
/// the dataset version this build supports). Surfaced with the machine-readable code
/// <c>seeder_checksum_mismatch</c> (v0.10.0 contract §4.4); on the startup path it aborts the host.
/// </summary>
public sealed class TaxonomySeedChecksumMismatchException : DomainException
{
    public TaxonomySeedChecksumMismatchException(string taxonomyVersion, string unitsVersion, string taxonomyChecksum, string unitsChecksum)
        : base(
            "seeder_checksum_mismatch",
            $"Global taxonomy seed version mismatch: taxonomy meta.version='{taxonomyVersion}' (sha256 {taxonomyChecksum}), " +
            $"units meta.version='{unitsVersion}' (sha256 {unitsChecksum}').")
    {
        TaxonomyVersion = taxonomyVersion;
        UnitsVersion = unitsVersion;
        TaxonomyChecksum = taxonomyChecksum;
        UnitsChecksum = unitsChecksum;
    }

    public string TaxonomyVersion { get; }

    public string UnitsVersion { get; }

    public string TaxonomyChecksum { get; }

    public string UnitsChecksum { get; }

    /// <summary>
    /// Post-seed assertion failure (§2.4): the applied rows do not prove the dataset, so the seed must
    /// never claim success. Carries the same machine-readable code as a dataset/version mismatch.
    /// </summary>
    public TaxonomySeedChecksumMismatchException(string detail)
        : base("seeder_checksum_mismatch", $"Global taxonomy seed post-check failed: {detail}")
    {
        TaxonomyVersion = string.Empty;
        UnitsVersion = string.Empty;
        TaxonomyChecksum = string.Empty;
        UnitsChecksum = string.Empty;
    }
}
