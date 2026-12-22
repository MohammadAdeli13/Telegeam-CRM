namespace TelegramCrm.Domain.Entities;

/// <summary>
/// One unit of measure from the locked v4.0.4 global taxonomy dataset (v0.10.0 contract §1.1).
/// Non-tenant reference data: the persistence-layer seeder is its only writer; every other
/// caller reads it through <c>AsNoTracking</c> projections.
/// </summary>
public class GlobalUnit
{
    public Guid Id { get; set; }

    /// <summary>Natural key and UUIDv5 key fragment, e.g. <c>pcs</c>, <c>cm</c>.</summary>
    public string Code { get; set; } = string.Empty;

    public string TitleFa { get; set; } = string.Empty;

    public string Symbol { get; set; } = string.Empty;

    /// <summary>Official tax code when the dataset carries one; <c>null</c> for every row in v4.0.4.</summary>
    public string? TaxOfficialCode { get; set; }
}
