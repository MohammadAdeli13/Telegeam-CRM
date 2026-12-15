namespace TelegramCrm.IntegrationTests.Support;

/// <summary>
/// A data-driven Postgres test: same skip rule as <see cref="PostgresFactAttribute"/>, one row per
/// <see cref="Xunit.InlineDataAttribute"/>.
/// </summary>
/// <remarks>
/// The follow-up state machine (contract §A.6) is a table of (from → to → action) rows; expressing it as one theory
/// keeps the test list collapsing into a single name in the report while still failing per row.
/// </remarks>
public sealed class PostgresTheoryAttribute : TheoryAttribute
{
    public PostgresTheoryAttribute()
    {
        if (string.IsNullOrWhiteSpace(
                Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable)))
        {
            Skip = $"Requires {CrmApiFactory.PostgresConnectionStringVariable} (relational provider).";
        }
    }
}
