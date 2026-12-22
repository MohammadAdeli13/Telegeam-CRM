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
}
