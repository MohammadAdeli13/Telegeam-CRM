namespace TelegramCrm.Domain.Entities;

/// <summary>
/// Proof row recording which dataset version + file checksums were last applied by the seeder
/// (v0.10.0 contract §1.1 / §2-3). Primary key is <see cref="DatasetVersion"/>; there is no
/// surrogate <c>Id</c> column.
/// </summary>
public class GlobalTaxonomySeed
{
    /// <summary>Dataset version from both JSON files' <c>meta.version</c>, e.g. <c>4.0.4</c>.</summary>
    public string DatasetVersion { get; set; } = string.Empty;

    /// <summary>Lowercase SHA-256 hex of the embedded <c>taxonomy.clean.json</c> bytes.</summary>
    public string TaxonomyChecksum { get; set; } = string.Empty;

    /// <summary>Lowercase SHA-256 hex of the embedded <c>units.clean.json</c> bytes.</summary>
    public string UnitsChecksum { get; set; } = string.Empty;

    public DateTimeOffset AppliedAtUtc { get; set; }

    /// <summary>
    /// <c>jsonb</c> proof anchor: taxonomy <c>meta</c> verbatim merged with <c>{"units_count": 57}</c>.
    /// </summary>
    public string MetaCounts { get; set; } = "{}";
}
