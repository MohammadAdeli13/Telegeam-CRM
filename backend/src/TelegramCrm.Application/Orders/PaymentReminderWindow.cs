namespace TelegramCrm.Application.Orders;

/// <summary>
/// The pre-deadline payment reminder window (W1, ADR-0008 §1). Pure, clock-free arithmetic so the processor's
/// SQL filter, its per-order guard and the message renderer all share one definition of "due" and "minutes left".
/// </summary>
public static class PaymentReminderWindow
{
    /// <summary>Lead time used when the configuration value is absent (15 minutes before the deadline).</summary>
    public const int DefaultLeadMinutes = 15;

    /// <summary>Anything shorter would arrive before the customer had a chance to pay.</summary>
    public const int MinLeadMinutes = 5;

    /// <summary>Anything longer would remind customers about orders they only just placed.</summary>
    public const int MaxLeadMinutes = 120;

    /// <summary>The configured lead clamped into <see cref="MinLeadMinutes"/>..<see cref="MaxLeadMinutes"/>.</summary>
    public static int NormalizeLeadMinutes(int configuredMinutes) =>
        Math.Clamp(configuredMinutes, MinLeadMinutes, MaxLeadMinutes);

    /// <summary>
    /// True when the deadline is still ahead and no further away than the (clamped) lead — the only state in
    /// which a reminder is due. A missing deadline (receipt already submitted, or payment not required) and an
    /// already-elapsed deadline both return <c>false</c>: the latter belongs to the auto-cancel sweep.
    /// </summary>
    public static bool IsDue(DateTimeOffset? paymentExpiresAt, DateTimeOffset now, int leadMinutes) =>
        paymentExpiresAt is { } expiresAt &&
        expiresAt > now &&
        expiresAt <= now.AddMinutes(NormalizeLeadMinutes(leadMinutes));

    /// <summary>
    /// Whole minutes left, never below one: <c>max(1, ceil((expiresAt - now).TotalMinutes))</c>. The floor keeps
    /// the copy honest inside the last minute instead of announcing "0 minutes".
    /// </summary>
    public static int RemainingMinutes(DateTimeOffset expiresAt, DateTimeOffset now)
    {
        var minutes = Math.Ceiling((expiresAt - now).TotalMinutes);

        // A deadline decades away (corrupt data) would overflow the int cast; saturation keeps the renderer total
        // and is unreachable from the windowed scan anyway.
        return minutes >= int.MaxValue ? int.MaxValue : Math.Max(1, (int)minutes);
    }
}
