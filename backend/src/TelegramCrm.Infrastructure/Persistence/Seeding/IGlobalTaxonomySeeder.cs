namespace TelegramCrm.Infrastructure.Persistence.Seeding;

/// <summary>
/// Idempotent loader for the locked global taxonomy dataset (v0.10.0 contract §2).
/// </summary>
public interface IGlobalTaxonomySeeder
{
    /// <summary>
    /// Applies the embedded v4.0.4 dataset when the proof row does not already match its checksums;
    /// otherwise returns after a single <c>SELECT</c> without taking any lock or writing any row.
    /// </summary>
    Task SeedAsync(CancellationToken cancellationToken = default);
}
