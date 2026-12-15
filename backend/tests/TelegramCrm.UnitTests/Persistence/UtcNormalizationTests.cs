using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.UnitTests.Persistence;

/// <summary>
/// BE-3 hardening, requirement «Context-wide UTC guard»: every write that goes through
/// <see cref="CrmDbContext"/> is folded into UTC by <see cref="UtcNormalization"/>, so the
/// «Npgsql refuses a non-zero offset on <c>timestamp with time zone</c>» 500 that the coupon window hit
/// cannot come back through a new entity.
/// </summary>
/// <remarks>
/// Provider-light on purpose: the change-tracker half is asserted against the InMemory provider after the
/// guard has run — no database, no SQL. The PostgreSQL half is already covered where it belongs
/// (<c>Merchant/CouponDateBoundaryTests</c> for the coupon path, and the second-entity round trip in
/// <c>Persistence/UtcNormalizationOnWriteTests</c>), and the only provider-specific input the guard needs —
/// the column type — is proven against the real Npgsql model here without opening a connection.
/// </remarks>
public sealed class UtcNormalizationTests
{
    /// <summary>Tehran, the offset the Mini App's Jalali fields produce (no DST since 2022).</summary>
    private static readonly TimeSpan _iran = TimeSpan.FromMinutes(210);

    /// <summary>New York, so the rule is not only exercised for offsets east of UTC.</summary>
    private static readonly TimeSpan _eastern = TimeSpan.FromHours(-5);

    [Fact]
    public void AddedRow_WithIranLocalOffset_IsWrittenAsTheSameInstantWithOffsetZero()
    {
        // «۱۴۰۵/۰۹/۲۱» on the merchant's clock: the exact shape BE-3's coupon 500 came from.
        var original = new DateTimeOffset(2026, 12, 12, 0, 0, 0, _iran);

        using var db = NewContext();
        var coupon = NewCoupon(original);
        db.Coupons.Add(coupon);

        UtcNormalization.NormalizeToUtc(db);

        var written = ValueOf(db, coupon, c => c.StartsAt);
        Assert.Equal(TimeSpan.Zero, written.Offset);
        Assert.Equal(original.UtcDateTime, written.UtcDateTime);
        Assert.Equal(new DateTimeOffset(2026, 12, 11, 20, 30, 0, TimeSpan.Zero), written);

        // It was really rewritten: same instant, different spelling (EqualsExact compares offset too).
        Assert.Equal(original, written);
        Assert.False(original.EqualsExact(written));
    }

    [Fact]
    public void AddedRow_WithNegativeOffset_IsNormalisedToo()
    {
        var original = new DateTimeOffset(2026, 12, 12, 9, 15, 0, _eastern);

        using var db = NewContext();
        var coupon = NewCoupon(original);
        db.Coupons.Add(coupon);

        UtcNormalization.NormalizeToUtc(db);

        var written = ValueOf(db, coupon, c => c.StartsAt);
        Assert.Equal(TimeSpan.Zero, written.Offset);
        Assert.Equal(original.UtcDateTime, written.UtcDateTime);
        Assert.Equal(new DateTimeOffset(2026, 12, 12, 14, 15, 0, TimeSpan.Zero), written);
        Assert.False(original.EqualsExact(written));
    }

    [Fact]
    public void AlreadyUtcValue_IsLeftExactlyAsItWas()
    {
        var original = new DateTimeOffset(2026, 12, 12, 0, 0, 0, TimeSpan.Zero);

        using var db = NewContext();
        var coupon = NewCoupon(original);
        db.Coupons.Add(coupon);

        UtcNormalization.NormalizeToUtc(db);

        // No behaviour change for already-UTC values — the value is not even re-assigned.
        var written = ValueOf(db, coupon, c => c.StartsAt);
        Assert.True(original.EqualsExact(written));
        Assert.Equal(TimeSpan.Zero, written.Offset);
    }

    [Fact]
    public void ModifiedRow_IsNormalisedAsWell()
    {
        using var db = NewContext();
        var coupon = NewCoupon(new DateTimeOffset(2026, 12, 12, 0, 0, 0, TimeSpan.Zero));

        db.Attach(coupon);
        db.Entry(coupon).State = EntityState.Modified;

        // An update is the second way a non-UTC value reaches the column (BE-3's PATCH path).
        var expiresAtLocal = new DateTimeOffset(2026, 12, 21, 23, 59, 59, _iran);
        coupon.ExpiresAt = expiresAtLocal;

        UtcNormalization.NormalizeToUtc(db);

        var written = ValueOf(db, coupon, c => c.ExpiresAt);
        Assert.Equal(TimeSpan.Zero, written.Offset);
        Assert.Equal(expiresAtLocal.UtcDateTime, written.UtcDateTime);
    }

    [Fact]
    public async Task SaveChanges_AppliesTheGuard_SoTheWiringCannotBeForgotten()
    {
        // The pass is called from CrmDbContext itself, not from a DI-registered interceptor: a host that
        // builds its own options (test factory, background processor) still gets it.
        var original = new DateTimeOffset(2026, 12, 12, 0, 0, 0, _iran);
        await using var db = NewContext();
        var coupon = NewCoupon(original);
        db.Coupons.Add(coupon);

        await db.SaveChangesAsync();

        Assert.NotNull(coupon.StartsAt);
        Assert.Equal(TimeSpan.Zero, coupon.StartsAt.Value.Offset);
        Assert.Equal(original.UtcDateTime, coupon.StartsAt.Value.UtcDateTime);
    }

    [Fact]
    public void UnchangedRow_IsNotTouched()
    {
        // Nothing is pending for this entry, so the guard must not rewrite it — a read never pays for the
        // normalisation, and re-attached graph nodes are not silently re-spelled.
        var original = new DateTimeOffset(2026, 12, 12, 0, 0, 0, _iran);

        using var db = NewContext();
        var coupon = NewCoupon(original);
        db.Attach(coupon);
        db.Entry(coupon).State = EntityState.Unchanged;

        UtcNormalization.NormalizeToUtc(db);

        Assert.True(original.EqualsExact(ValueOf(db, coupon, c => c.StartsAt)));
    }

    [Fact]
    public void LocalDateTime_OnATimestamptzColumn_IsFoldedToUtc()
    {
        var local = new DateTime(2026, 12, 12, 0, 0, 0, DateTimeKind.Local);

        var normalized = UtcNormalization.NormalizeDateTime(local, "timestamp with time zone");

        // Kind=Local is a claim that this is the server's wall clock, so converting is exact — and only
        // the Kind distinguishes the conversion from a pass-through on a UTC host.
        Assert.Equal(DateTimeKind.Utc, normalized.Kind);
        Assert.Equal(local.ToUniversalTime().Ticks, normalized.Ticks);
    }

    [Fact]
    public void UnspecifiedDateTime_IsLeftAlone_EvenOnATimestamptzColumn()
    {
        // Unspecified carries no zone: a Jalali conversion that already produced UTC and a naive local
        // wall clock are indistinguishable here, so the guard refuses to guess and shifts nothing.
        var unspecified = new DateTime(2026, 12, 12, 0, 0, 0, DateTimeKind.Unspecified);

        var normalized = UtcNormalization.NormalizeDateTime(unspecified, "timestamp with time zone");

        Assert.Equal(DateTimeKind.Unspecified, normalized.Kind);
        Assert.Equal(unspecified.Ticks, normalized.Ticks);
    }

    [Fact]
    public void UtcDateTime_IsLeftAlone()
    {
        var utc = new DateTime(2026, 12, 12, 0, 0, 0, DateTimeKind.Utc);

        var normalized = UtcNormalization.NormalizeDateTime(utc, "timestamp with time zone");

        Assert.Equal(DateTimeKind.Utc, normalized.Kind);
        Assert.Equal(utc.Ticks, normalized.Ticks);
    }

    [Fact]
    public void LocalDateTime_OnAWallClockColumn_IsLeftAlone()
    {
        // On `timestamp without time zone` the wall clock IS the value; converting it would move the
        // stored time by the host's offset. The column check is what keeps the rule honest.
        var local = new DateTime(2026, 12, 12, 0, 0, 0, DateTimeKind.Local);

        var normalized = UtcNormalization.NormalizeDateTime(local, "timestamp without time zone");

        Assert.Equal(DateTimeKind.Local, normalized.Kind);
        Assert.Equal(local.Ticks, normalized.Ticks);
    }

    [Fact]
    public void LocalDateTime_WithNoReportedColumnType_IsLeftAlone()
    {
        // A provider that reports no store type (InMemory, or a model that has not been finalised) is
        // treated as "not provably an instant column".
        var local = new DateTime(2026, 12, 12, 0, 0, 0, DateTimeKind.Local);

        var normalized = UtcNormalization.NormalizeDateTime(local, columnType: null);

        Assert.Equal(DateTimeKind.Local, normalized.Kind);
    }

    [Fact]
    public void CouponWindowColumns_AreTimestamptz_SoTheDateTimeRuleReadsARealStoreType()
    {
        // The `DateTime` half of the rule is gated on the column actually being `timestamptz`. Prove that
        // on the production provider, without connecting: the model is all this needs.
        using var db = new CrmDbContext(
            new DbContextOptionsBuilder<CrmDbContext>()
                .UseNpgsql("Host=model-only;Database=model-only")
                .Options,
            new TenantContext());

        var startsAt = db.Model.FindEntityType(typeof(Coupon))!.FindProperty(nameof(Coupon.StartsAt))!;
        var expiresAt = db.Model.FindEntityType(typeof(Coupon))!.FindProperty(nameof(Coupon.ExpiresAt))!;

        Assert.Equal("timestamp with time zone", startsAt.GetColumnType());
        Assert.Equal("timestamp with time zone", expiresAt.GetColumnType());
    }

    private static CrmDbContext NewContext() =>
        new(
            new DbContextOptionsBuilder<CrmDbContext>()
                .UseInMemoryDatabase($"utc-guard-{Guid.NewGuid():N}")
                .Options,
            new TenantContext());

    private static Coupon NewCoupon(DateTimeOffset startsAt) =>
        new()
        {
            TenantId = Guid.NewGuid(),
            Code = "UTCGUARD",
            Type = CouponType.Percent,
            Value = 10m,
            StartsAt = startsAt,
            CreatedAt = DateTimeOffset.UtcNow,
            UpdatedAt = DateTimeOffset.UtcNow,
        };

    /// <summary>The value EF is about to bind for one property, read back off the change tracker.</summary>
    private static DateTimeOffset ValueOf(
        CrmDbContext db,
        Coupon coupon,
        System.Linq.Expressions.Expression<Func<Coupon, DateTimeOffset?>> property)
    {
        var value = db.Entry(coupon).Property(property).CurrentValue;
        Assert.True(value.HasValue, "the guard must not clear a timestamp value");
        return value!.Value;
    }
}
