using Microsoft.EntityFrameworkCore;

namespace TelegramCrm.Infrastructure.Persistence;

/// <summary>
/// Folds every timestamp written by <see cref="CrmDbContext"/> into UTC before the row is bound.
/// </summary>
/// <remarks>
/// <para>
/// PostgreSQL's <c>timestamp with time zone</c> accepts one and only one offset, and Npgsql enforces it:
/// binding a <see cref="DateTimeOffset"/> whose <c>Offset</c> is not zero throws
/// <c>ArgumentException: Cannot write DateTimeOffset with Offset=03:30:00 to PostgreSQL type
/// 'timestamp with time zone', only offset 0 (UTC) is supported</c> from inside <c>SaveChanges</c> — which the
/// API surfaces as an <c>internal_error</c> 500. The coupon window (BE-3) hit that once; this pass exists so a
/// <em>new</em> entity that copies a client timestamp cannot hit it again. It is a normalisation, not a
/// validation: it never throws and it never rejects a write.
/// </para>
/// <para><b>The rule, and what "provable" means here:</b></para>
/// <list type="bullet">
/// <item>
/// <see cref="DateTimeOffset"/> with <c>Offset != 0</c> — <b>convert</b> (<see cref="DateTimeOffset.ToUniversalTime"/>).
/// This is lossless by definition: a <see cref="DateTimeOffset"/> <em>is</em> an instant plus a display offset, so
/// the converted value is the same instant with offset 0. That is why this half is unconditional — it cannot
/// change what the column means, only how it is spelled.
/// </item>
/// <item>
/// <see cref="DateTime"/> with <see cref="DateTimeKind.Local"/> on a <c>timestamp with time zone</c> column —
/// <b>convert</b>. <c>Kind=Local</c> is a claim that the value is the server's local wall clock, so
/// <see cref="DateTime.ToUniversalTime"/> is exact under that claim. The column check matters: on a
/// <c>timestamp without time zone</c> column the wall clock <em>is</em> the value, and converting it would
/// silently move the stored time by the host's offset.
/// </item>
/// <item>
/// <see cref="DateTime"/> with <see cref="DateTimeKind.Unspecified"/> — <b>leave untouched</b>. This is the case
/// the rule refuses to guess at. An <c>Unspecified</c> value carries no zone at all, so a Jalali conversion that
/// already produced UTC (the value means UTC, only the <c>Kind</c> tag is missing) and a merchant's naive local
/// wall clock are indistinguishable at this layer. Re-tagging or shifting either one would be right half the time
/// and would move an instant by hours for the other half — silently, and only on some hosts. A producer that knows
/// its value is UTC must say so (<see cref="DateTime.SpecifyKind"/>) at its own boundary; this guard will not
/// invent that knowledge. Such a value keeps failing loudly at the Npgsql bind rather than landing wrong.
/// </item>
/// </list>
/// <para>
/// Nothing is logged per row — this runs on every save — and only <c>Added</c>/<c>Modified</c> entries are
/// inspected, so a read never pays for it. Applied by <see cref="CrmDbContext.SaveChanges(bool)"/> and
/// <see cref="CrmDbContext.SaveChangesAsync(bool, CancellationToken)"/>, i.e. on every write path that exists,
/// including test hosts and background processors that build their own options.
/// </para>
/// </remarks>
public static class UtcNormalization
{
    /// <summary>Npgsql's store type for an instant-carrying column.</summary>
    private const string _timestamptz = "timestamp with time zone";

    /// <summary>
    /// Rewrites the UTC-normalisable timestamp values of every pending insert/update in place.
    /// </summary>
    /// <param name="context">The context whose change tracker is about to be saved.</param>
    public static void NormalizeToUtc(DbContext context)
    {
        ArgumentNullException.ThrowIfNull(context);

        foreach (var entry in context.ChangeTracker.Entries())
        {
            if (entry.State is not (EntityState.Added or EntityState.Modified))
            {
                continue;
            }

            foreach (var property in entry.Properties)
            {
                switch (property.CurrentValue)
                {
                    case DateTimeOffset offset when offset.Offset != TimeSpan.Zero:
                        property.CurrentValue = NormalizeDateTimeOffset(offset);
                        break;

                    case DateTime value:
                        var normalized = NormalizeDateTime(value, property.Metadata.GetColumnType());

                        // Ticks *and* Kind: same ticks with a different Kind is still a different value to Npgsql.
                        if (normalized.Ticks != value.Ticks || normalized.Kind != value.Kind)
                        {
                            property.CurrentValue = normalized;
                        }

                        break;

                    default:
                        break;
                }
            }
        }
    }

    /// <summary>
    /// The <see cref="DateTimeOffset"/> half of the rule: same instant, offset 0. Always safe, never lossy.
    /// </summary>
    /// <param name="value">The value about to be written.</param>
    /// <returns>An equal instant with <see cref="TimeSpan.Zero"/> offset; the input itself when it is already UTC.</returns>
    public static DateTimeOffset NormalizeDateTimeOffset(DateTimeOffset value) =>
        value.Offset == TimeSpan.Zero ? value : value.ToUniversalTime();

    /// <summary>
    /// The <see cref="DateTime"/> half of the rule — see the type-level remarks for why <c>Unspecified</c> is
    /// deliberately left alone.
    /// </summary>
    /// <param name="value">The value about to be written.</param>
    /// <param name="columnType">The mapped store type, e.g. <c>timestamp with time zone</c>; <c>null</c> when the
    /// provider does not report one, which is treated as "not provably an instant column" and left untouched.</param>
    /// <returns>The UTC form for a <c>Kind=Local</c> value on a <c>timestamptz</c> column; otherwise the input.</returns>
    public static DateTime NormalizeDateTime(DateTime value, string? columnType) =>
        value.Kind == DateTimeKind.Local &&
        string.Equals(columnType, _timestamptz, StringComparison.OrdinalIgnoreCase)
            ? value.ToUniversalTime()
            : value;
}
