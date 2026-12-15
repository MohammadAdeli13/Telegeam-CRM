using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Npgsql;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Merchant;

/// <summary>
/// v0.4.0 QA-sweep §1.5.2 — Jalali coupon dates must survive the round trip through PostgreSQL.
///
/// The Mini App's Jalali field resolves a calendar day to the merchant's local midnight and sends
/// it as an ISO instant with an offset (`2026-12-12T00:00:00+03:30`). <c>Coupons."StartsAt"</c> is
/// <c>timestamp with time zone</c> and Npgsql only accepts offset 0 there, so an offset that is
/// merely *correct* used to reach <c>SaveChangesAsync</c> and surface as <c>internal_error</c> 500.
/// These tests pin the two things that fix owes the product: the stored instant is the UTC one, and
/// rendering that instant on the merchant's wall clock lands back on the Jalali day they picked.
/// </summary>
public sealed class CouponDateBoundaryTests(CrmApiFactory factory) : IClassFixture<CrmApiFactory>
{
    /// <summary>Iran has had no DST since 2022, so +03:30 is a fixed offset, not a seasonal guess.</summary>
    private static readonly TimeSpan _iranOffset = TimeSpan.FromMinutes(210);

    private static readonly PersianCalendar _persian = new();

    // «۱۴۰۵/۰۹/۲۱» — the day the merchant picks in the Jalali sheet; PersianCalendar is the
    // authority on the mapping, so the test derives the Gregorian day instead of hardcoding it.
    private static readonly DateTime _jalaliStartDay = _persian.ToDateTime(1405, 9, 21, 0, 0, 0, 0);

    // «۱۴۰۵/۰۹/۳۰» — the last day of Azar, the coupon's inclusive expiry day.
    private static readonly DateTime _jalaliEndDay = _persian.ToDateTime(1405, 9, 30, 0, 0, 0, 0);

    [PostgresFact]
    public async Task Create_WithIranLocalJalaliWindow_StoresUtcAndRoundTripsToTheSameJalaliDay()
    {
        await factory.ResetAsync();
        var merchant = await MerchantTestClient.CreateAsync(factory, 87901001);

        // The exact shape the Jalali input produces: local midnight / local end of day.
        var startsAtLocal = LocalMidnight(_jalaliStartDay);
        var expiresAtLocal = EndOfDay(_jalaliEndDay);

        using var create = await merchant.Client.PostAsJsonAsync("/api/v1/merchant/coupons", new
        {
            code = "Nowruz21",
            type = "percent",
            value = 20m,
            startsAt = Wire(startsAtLocal),
            expiresAt = Wire(expiresAtLocal),
        });

        Assert.Equal(HttpStatusCode.Created, create.StatusCode);
        var body = await ReadJsonAsync(create);
        var couponId = body.GetProperty("id").GetGuid();

        // The response never echoes the merchant's offset back: one UTC instant, unambiguous.
        var startsAtRaw = body.GetProperty("startsAt").GetString();
        var expiresAtRaw = body.GetProperty("expiresAt").GetString();
        Assert.Equal("2026-12-11T20:30:00+00:00", startsAtRaw);
        Assert.Equal("2026-12-21T20:29:59+00:00", expiresAtRaw);

        var storedStartsAt = body.GetProperty("startsAt").GetDateTimeOffset();
        var storedExpiresAt = body.GetProperty("expiresAt").GetDateTimeOffset();
        Assert.Equal(TimeSpan.Zero, storedStartsAt.Offset);
        Assert.Equal(TimeSpan.Zero, storedExpiresAt.Offset);
        Assert.Equal(startsAtLocal.ToUniversalTime(), storedStartsAt);
        Assert.Equal(expiresAtLocal.ToUniversalTime(), storedExpiresAt);

        // Same instants in the row itself — the API is not normalising only on the way out.
        var (rowStartsAt, rowExpiresAt) = await ReadWindowAsync(couponId);
        Assert.Equal(startsAtLocal.ToUniversalTime(), rowStartsAt);
        Assert.Equal(expiresAtLocal.ToUniversalTime(), rowExpiresAt);
        Assert.Equal(TimeSpan.Zero, rowStartsAt.Offset);

        // Round trip: UTC instant → merchant's wall clock → the same Jalali day they picked.
        // This is what the calendar has to show when the sheet reopens for an edit.
        Assert.Equal((1405, 9, 21), JalaliDayOf(storedStartsAt));
        Assert.Equal((1405, 9, 30), JalaliDayOf(storedExpiresAt));

        // The detail endpoint and the list endpoint must agree with the create response.
        using var detail = await merchant.Client.GetAsync($"/api/v1/merchant/coupons/{couponId}");
        Assert.Equal(HttpStatusCode.OK, detail.StatusCode);
        var detailBody = await ReadJsonAsync(detail);
        Assert.Equal(startsAtRaw, detailBody.GetProperty("startsAt").GetString());

        using var list = await merchant.Client.GetAsync("/api/v1/merchant/coupons?page=1&pageSize=20");
        Assert.Equal(HttpStatusCode.OK, list.StatusCode);
        var listItem = (await ReadJsonAsync(list)).GetProperty("items").EnumerateArray()
            .Single(item => item.GetProperty("id").GetGuid() == couponId);
        Assert.Equal(startsAtRaw, listItem.GetProperty("startsAt").GetString());
    }

    /// <summary>PATCH is the second write path into the same columns, so it carries the same rule.</summary>
    [PostgresFact]
    public async Task Update_WithIranLocalJalaliWindow_StoresUtc()
    {
        await factory.ResetAsync();
        var merchant = await MerchantTestClient.CreateAsync(factory, 87901002);

        using var create = await merchant.Client.PostAsJsonAsync("/api/v1/merchant/coupons", new
        {
            code = "PatchWindow",
            type = "fixed",
            value = 50m,
        });
        Assert.Equal(HttpStatusCode.Created, create.StatusCode);
        var couponId = (await ReadJsonAsync(create)).GetProperty("id").GetGuid();

        var startsAtLocal = LocalMidnight(_jalaliStartDay);
        var expiresAtLocal = EndOfDay(_jalaliEndDay);
        using var patch = await merchant.Client.PatchAsJsonAsync($"/api/v1/merchant/coupons/{couponId}", new
        {
            startsAt = Wire(startsAtLocal),
            expiresAt = Wire(expiresAtLocal),
        });

        Assert.Equal(HttpStatusCode.OK, patch.StatusCode);
        var patched = await ReadJsonAsync(patch);
        Assert.Equal(startsAtLocal.ToUniversalTime(), patched.GetProperty("startsAt").GetDateTimeOffset());

        var (rowStartsAt, rowExpiresAt) = await ReadWindowAsync(couponId);
        Assert.Equal(startsAtLocal.ToUniversalTime(), rowStartsAt);
        Assert.Equal(expiresAtLocal.ToUniversalTime(), rowExpiresAt);
        Assert.Equal((1405, 9, 21), JalaliDayOf(rowStartsAt));
    }

    /// <summary>
    /// The window check must compare instants. With mixed offsets a wall-clock inversion can be a
    /// legal window and vice versa; either mistake turns a validation answer into a 500 or a bad row.
    /// </summary>
    [PostgresFact]
    public async Task WindowValidation_ComparesUtcInstantsNotWallClocks()
    {
        await factory.ResetAsync();
        var merchant = await MerchantTestClient.CreateAsync(factory, 87901003);

        // Tehran 10:00 (=06:30Z) starts, 07:00Z (=Tehran 10:30) expires: the wall-clock literals look
        // inverted, the instants are not, so this window is legal.
        using var legal = await merchant.Client.PostAsJsonAsync("/api/v1/merchant/coupons", new
        {
            code = "MixedOffset",
            type = "fixed",
            value = 10m,
            startsAt = "2026-12-12T10:00:00+03:30",
            expiresAt = "2026-12-12T07:00:00+00:00",
        });
        Assert.Equal(HttpStatusCode.Created, legal.StatusCode);
        var legalBody = await ReadJsonAsync(legal);
        Assert.Equal(
            new DateTimeOffset(2026, 12, 12, 6, 30, 0, TimeSpan.Zero),
            legalBody.GetProperty("startsAt").GetDateTimeOffset());

        // Genuinely inverted instants are rejected by the request validator, never by PostgreSQL:
        // create keeps its legacy 400 `validation_failed` envelope (the window rule shares the field
        // map contract), and the merged-state domain check on PATCH still answers 422
        // `coupon_invalid_window`. Neither may become the 500 this lane exists to kill.
        using var inverted = await merchant.Client.PostAsJsonAsync("/api/v1/merchant/coupons", new
        {
            code = "InvertedOffset",
            type = "fixed",
            value = 10m,
            startsAt = "2026-12-12T10:00:00+03:30",
            expiresAt = "2026-12-12T09:00:00+03:30",
        });
        Assert.Equal(HttpStatusCode.BadRequest, inverted.StatusCode);
        Assert.Equal("validation_failed", (await ReadJsonAsync(inverted)).GetProperty("code").GetString());

        using var invertedPatch = await merchant.Client.PatchAsJsonAsync(
            $"/api/v1/merchant/coupons/{legalBody.GetProperty("id").GetGuid()}",
            new { expiresAt = "2026-12-12T06:00:00+00:00" });
        Assert.Equal(HttpStatusCode.UnprocessableEntity, invertedPatch.StatusCode);
        Assert.Equal("coupon_invalid_window", (await ReadJsonAsync(invertedPatch)).GetProperty("code").GetString());
    }

    /// <summary>
    /// A date-only bound (no offset at all) is not a conforming `date-time`, but it must never reach
    /// PostgreSQL carrying the host's offset either — it lands as a UTC instant one way or the other.
    /// </summary>
    [PostgresFact]
    public async Task Create_WithDateOnlyBound_StoresUtcInstant()
    {
        await factory.ResetAsync();
        var merchant = await MerchantTestClient.CreateAsync(factory, 87901004);

        using var create = await merchant.Client.PostAsJsonAsync("/api/v1/merchant/coupons", new
        {
            code = "DateOnly",
            type = "percent",
            value = 5m,
            startsAt = "2026-12-12",
        });

        Assert.Equal(HttpStatusCode.Created, create.StatusCode);
        var couponId = (await ReadJsonAsync(create)).GetProperty("id").GetGuid();
        var (rowStartsAt, _) = await ReadWindowAsync(couponId);

        // The legacy/non-conforming shape must stay a 201 with a UTC instant instead of the 500.
        // Its exact instant mirrors how the host binds an offset-less date (UTC midnight or the
        // merchant's local midnight), so the assertion pins the closed interval, not one host's luck.
        Assert.Equal(TimeSpan.Zero, rowStartsAt.Offset);
        Assert.InRange(
            rowStartsAt,
            new DateTimeOffset(2026, 12, 11, 20, 30, 0, TimeSpan.Zero),
            new DateTimeOffset(2026, 12, 12, 0, 0, 0, TimeSpan.Zero));
    }

    private static DateTimeOffset LocalMidnight(DateTime day) =>
        new(day.Year, day.Month, day.Day, 0, 0, 0, _iranOffset);

    private static DateTimeOffset EndOfDay(DateTime day) =>
        new(day.Year, day.Month, day.Day, 23, 59, 59, _iranOffset);

    /// <summary>The literal the client puts on the wire; `zzz` is what makes the offset explicit.</summary>
    private static string Wire(DateTimeOffset value) =>
        value.ToString("yyyy-MM-dd'T'HH:mm:sszzz", CultureInfo.InvariantCulture);

    /// <summary>The UTC instant as the merchant sees it, mapped back through the Persian calendar.</summary>
    private static (int Year, int Month, int Day) JalaliDayOf(DateTimeOffset utc)
    {
        var local = utc.ToOffset(_iranOffset).DateTime;
        return (_persian.GetYear(local), _persian.GetMonth(local), _persian.GetDayOfMonth(local));
    }

    private async Task<(DateTimeOffset StartsAt, DateTimeOffset? ExpiresAt)> ReadWindowAsync(Guid couponId)
    {
        await using var connection = new NpgsqlConnection(factory.PostgresConnectionStringForTests);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = "SELECT \"StartsAt\", \"ExpiresAt\" FROM \"Coupons\" WHERE \"Id\" = @id";
        command.Parameters.AddWithValue("id", couponId);
        await using var reader = await command.ExecuteReaderAsync();
        Assert.True(await reader.ReadAsync());
        var startsAt = reader.GetFieldValue<DateTimeOffset>(0);
        var expiresAt = reader.IsDBNull(1) ? (DateTimeOffset?)null : reader.GetFieldValue<DateTimeOffset>(1);
        return (startsAt, expiresAt);
    }

    private static async Task<JsonElement> ReadJsonAsync(HttpResponseMessage response)
    {
        var payload = await response.Content.ReadAsStringAsync();
        using var document = JsonDocument.Parse(payload);
        return document.RootElement.Clone();
    }
}
