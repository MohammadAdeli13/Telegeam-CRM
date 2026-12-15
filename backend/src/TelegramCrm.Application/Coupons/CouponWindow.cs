namespace TelegramCrm.Application.Coupons;

/// <summary>
/// The coupon window rule: every bound is stored and compared as a UTC instant.
///
/// <c>Coupons."StartsAt"</c>/<c>"ExpiresAt"</c> are <c>timestamp with time zone</c> and Npgsql only
/// writes offset 0 into that column — any other offset fails the parameter bind with
/// <c>ArgumentException: Cannot write DateTimeOffset with Offset=03:30:00 …</c>, i.e. a perfectly
/// valid +03:30 merchant instant used to surface as <c>internal_error</c> 500. The Mini App's Jalali
/// field is where that offset is born (local midnight of the picked day), so the normalisation
/// happens once, at the application boundary, before the value is assigned to the entity.
///
/// The rest of the schema already follows this convention — the <c>Entity</c> base type's
/// <c>CreatedAt</c>/<c>UpdatedAt</c> are <c>DateTimeOffset</c> filled from <c>IClock.UtcNow</c> — so
/// the column type stays as it is and only the offset is folded away. Iran has had no DST since
/// 2022, so a Jalali day's local midnight is a fixed <c>yyyy-MM-ddT00:00:00+03:30</c> and becomes
/// <c>…T20:30:00Z</c> of the previous Gregorian day.
/// </summary>
public static class CouponWindow
{
    /// <summary>
    /// Folds a client-supplied bound onto UTC. Both writes go through here: create and patch both
    /// land in the same two columns, so a fix in only one of them leaves the 500 reachable.
    /// </summary>
    public static DateTimeOffset? ToUtc(DateTimeOffset? value) => value?.ToUniversalTime();
}
