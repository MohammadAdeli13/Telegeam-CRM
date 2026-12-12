using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

public sealed class CouponSystemTests(CrmApiFactory factory) : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    [PostgresFact]
    public async Task MerchantCrud_PreviewAndPlaceOrder_SnapshotSurvivesDeletionAndReplay()
    {
        await factory.ResetAsync();
        var merchant = await MerchantTestClient.CreateAsync(factory, 87654321);
        var client = merchant.Client;
        var productId = await CreateProductAsync(client);
        using var create = await client.PostAsJsonAsync("/api/v1/merchant/coupons", new
        {
            code = "Save25",
            type = "percent",
            value = 25m,
            maxDiscountAmount = 200m,
            usageLimit = 5,
        });
        Assert.Equal(HttpStatusCode.Created, create.StatusCode);
        var coupon = await create.Content.ReadFromJsonAsync<JsonElement>(_json);
        var couponId = coupon.GetProperty("id").GetGuid();
        Assert.Equal("Save25", coupon.GetProperty("code").GetString());

        using var duplicate = await client.PostAsJsonAsync("/api/v1/merchant/coupons", new { code = "Save25", type = "fixed", value = 1m });
        Assert.Equal(HttpStatusCode.Conflict, duplicate.StatusCode);
        Assert.Equal("coupon_code_taken", (await ReadJsonAsync(duplicate)).GetProperty("code").GetString());

        // Whitespace in the submitted code is rejected before uniqueness is even considered.
        using var whitespace = await client.PostAsJsonAsync("/api/v1/merchant/coupons", new { code = " Save25 ", type = "fixed", value = 1m });
        Assert.Equal(HttpStatusCode.UnprocessableEntity, whitespace.StatusCode);
        Assert.Equal("coupon_code_whitespace", (await ReadJsonAsync(whitespace)).GetProperty("code").GetString());

        // An unrelated invalid field must not downgrade the whitespace rejection to 400:
        // the domain code wins over validation_failed (Validation.CheckAsync).
        using var mixed = await client.PostAsJsonAsync("/api/v1/merchant/coupons", new { code = "MIX ED", type = "percent", value = 150m });
        Assert.Equal(HttpStatusCode.UnprocessableEntity, mixed.StatusCode);
        Assert.Equal("coupon_code_whitespace", (await ReadJsonAsync(mixed)).GetProperty("code").GetString());

        var otherMerchant = await MerchantTestClient.CreateAsync(factory, 87654322);
        using var isolated = await otherMerchant.Client.GetAsync($"/api/v1/merchant/coupons/{couponId}");
        Assert.Equal(HttpStatusCode.NotFound, isolated.StatusCode);

        var buyer = await LoginAsync(merchant.Client, 87654321);
        var addressId = await CustomerAddressTestData.CreateAsync(buyer, merchant.Slug);

        // Buyer input with whitespace is a 422 domain failure, never a lookup miss.
        using var whitespacePreview = await buyer.PostAsJsonAsync($"/api/v1/storefront/{merchant.Slug}/coupons/validate", new
        {
            code = " Save25 ",
            items = new[] { new { productId, quantity = 2 } },
        });
        Assert.Equal(HttpStatusCode.UnprocessableEntity, whitespacePreview.StatusCode);
        Assert.Equal("coupon_code_whitespace", (await ReadJsonAsync(whitespacePreview)).GetProperty("code").GetString());

        // Wrong case does not match the stored "Save25".
        using var wrongCasePreview = await buyer.PostAsJsonAsync($"/api/v1/storefront/{merchant.Slug}/coupons/validate", new
        {
            code = "save25",
            items = new[] { new { productId, quantity = 2 } },
        });
        Assert.Equal(HttpStatusCode.UnprocessableEntity, wrongCasePreview.StatusCode);
        Assert.Equal("coupon_not_found", (await ReadJsonAsync(wrongCasePreview)).GetProperty("code").GetString());

        using var preview = await buyer.PostAsJsonAsync($"/api/v1/storefront/{merchant.Slug}/coupons/validate", new
        {
            code = "Save25",
            items = new[] { new { productId, quantity = 2 } },
        });
        Assert.Equal(HttpStatusCode.OK, preview.StatusCode);
        var previewJson = await ReadJsonAsync(preview);
        Assert.Equal(200m, previewJson.GetProperty("subtotalAmount").GetDecimal());
        Assert.Equal(50m, previewJson.GetProperty("discountAmount").GetDecimal());
        Assert.Equal(150m, previewJson.GetProperty("totalAmount").GetDecimal());

        var key = $"coupon-replay-{Guid.NewGuid():N}";
        using var placed = await PlaceOrderAsync(buyer, merchant.Slug, productId, addressId, key, "Save25");
        Assert.Equal(HttpStatusCode.Created, placed.StatusCode);
        var order = await ReadJsonAsync(placed);
        var orderId = order.GetProperty("id").GetGuid();
        Assert.Equal("Save25", order.GetProperty("couponCode").GetString());
        Assert.Equal(50m, order.GetProperty("couponDiscountAmount").GetDecimal());
        Assert.Equal(150m, order.GetProperty("totalAmount").GetDecimal());

        using var replay = await PlaceOrderAsync(buyer, merchant.Slug, productId, addressId, key, "Save25");
        Assert.Equal(HttpStatusCode.OK, replay.StatusCode);
        Assert.Equal(orderId, (await ReadJsonAsync(replay)).GetProperty("id").GetGuid());
        var afterReplay = await client.GetFromJsonAsync<JsonElement>($"/api/v1/merchant/coupons/{couponId}", _json);
        Assert.Equal(1, afterReplay.GetProperty("usedCount").GetInt32());

        using var deleted = await client.DeleteAsync($"/api/v1/merchant/coupons/{couponId}");
        Assert.Equal(HttpStatusCode.NoContent, deleted.StatusCode);
        using var detail = await buyer.GetAsync($"/api/v1/storefront/{merchant.Slug}/orders/{orderId}");
        var retained = await ReadJsonAsync(detail);
        Assert.Equal("Save25", retained.GetProperty("couponCode").GetString());
        Assert.Equal(50m, retained.GetProperty("couponDiscountAmount").GetDecimal());
        buyer.Dispose();
        otherMerchant.Client.Dispose();
    }

    [PostgresFact]
    public async Task BuyerValidation_ErrorMatrixTotalsAndRejectedPlacementPreserveState()
    {
        await factory.ResetAsync();
        var merchant = await MerchantTestClient.CreateAsync(factory, 87654339);
        var productId = await CreateProductAsync(merchant.Client, stock: 10);
        var buyer = await LoginAsync(merchant.Client, 87654338);

        await AssertPreviewCodeAsync(buyer, merchant.Slug, productId, "UNKNOWN", "coupon_not_found");

        await CreateCouponAsync(merchant.Client, "INACTIVE", isActive: false);
        await AssertPreviewCodeAsync(buyer, merchant.Slug, productId, "INACTIVE", "coupon_inactive");
        await CreateCouponAsync(merchant.Client, "FUTURE", startsAt: DateTimeOffset.UtcNow.AddDays(1));
        await AssertPreviewCodeAsync(buyer, merchant.Slug, productId, "FUTURE", "coupon_not_started");
        await CreateCouponAsync(merchant.Client, "EXPIRED", expiresAt: DateTimeOffset.UtcNow.AddDays(-1));
        await AssertPreviewCodeAsync(buyer, merchant.Slug, productId, "EXPIRED", "coupon_expired");
        var addressId = await CustomerAddressTestData.CreateAsync(buyer, merchant.Slug);
        var usageLimitCoupon = (await CreateCouponAsync(merchant.Client, "SPENT", usageLimit: 1)).GetProperty("id").GetGuid();
        using var spentPlacement = await PlaceOrderAsync(buyer, merchant.Slug, productId, addressId, Guid.NewGuid().ToString("N"), "SPENT");
        Assert.Equal(HttpStatusCode.Created, spentPlacement.StatusCode);
        await AssertPreviewCodeAsync(buyer, merchant.Slug, productId, "SPENT", "coupon_usage_limit_reached");
        await CreateCouponAsync(merchant.Client, "MINIMUM", minOrderAmount: 101m);
        await AssertPreviewCodeAsync(buyer, merchant.Slug, productId, "MINIMUM", "coupon_min_order_not_met");

        await CreateCouponAsync(merchant.Client, "CAPPED", type: "percent", value: 50m, maxDiscountAmount: 20m);
        using var capped = await ValidateCouponAsync(buyer, merchant.Slug, productId, "CAPPED");
        Assert.Equal(HttpStatusCode.OK, capped.StatusCode);
        var cappedJson = await ReadJsonAsync(capped);
        Assert.Equal("CAPPED", cappedJson.GetProperty("code").GetString());
        Assert.Equal("percent", cappedJson.GetProperty("type").GetString());
        Assert.Equal(50m, cappedJson.GetProperty("value").GetDecimal());
        Assert.Equal(20m, cappedJson.GetProperty("discountAmount").GetDecimal());
        Assert.Equal(100m, cappedJson.GetProperty("subtotalAmount").GetDecimal());
        Assert.Equal(0m, cappedJson.GetProperty("shippingAmount").GetDecimal());
        Assert.Equal(80m, cappedJson.GetProperty("totalAmount").GetDecimal());
        Assert.Equal("IRR", cappedJson.GetProperty("currency").GetString());

        await CreateCouponAsync(merchant.Client, "CLAMP", type: "fixed", value: 500m);
        using var clamped = await ValidateCouponAsync(buyer, merchant.Slug, productId, "CLAMP");
        Assert.Equal(HttpStatusCode.OK, clamped.StatusCode);
        var clampedJson = await ReadJsonAsync(clamped);
        Assert.Equal(100m, clampedJson.GetProperty("discountAmount").GetDecimal());
        Assert.True(clampedJson.GetProperty("totalAmount").GetDecimal() >= 0m);

        var before = await ReadCouponIntegrityStateAsync(merchant.TenantId, productId, "EXPIRED");
        using var rejectedPlacement = await PlaceOrderAsync(buyer, merchant.Slug, productId, addressId, Guid.NewGuid().ToString("N"), "EXPIRED");
        Assert.Equal(HttpStatusCode.UnprocessableEntity, rejectedPlacement.StatusCode);
        Assert.Equal("coupon_expired", (await ReadJsonAsync(rejectedPlacement)).GetProperty("code").GetString());
        var after = await ReadCouponIntegrityStateAsync(merchant.TenantId, productId, "EXPIRED");
        Assert.Equal(before, after);
        Assert.Equal(1, (await merchant.Client.GetFromJsonAsync<JsonElement>($"/api/v1/merchant/coupons/{usageLimitCoupon}", _json)).GetProperty("usedCount").GetInt32());
        buyer.Dispose();
    }

    [PostgresFact]
    public async Task MerchantLifecycle_PatchDeactivateDeleteAndTenantIsolation()
    {
        await factory.ResetAsync();
        var merchant = await MerchantTestClient.CreateAsync(factory, 87654340);
        var productId = await CreateProductAsync(merchant.Client);
        using var createdResponse = await merchant.Client.PostAsJsonAsync("/api/v1/merchant/coupons", new
        {
            code = "LIFECYCLE",
            type = "fixed",
            value = 10m,
            minOrderAmount = 20m,
            usageLimit = 10,
        });
        Assert.Equal(HttpStatusCode.Created, createdResponse.StatusCode);
        var created = await ReadJsonAsync(createdResponse);
        var couponId = created.GetProperty("id").GetGuid();
        var startsAt = DateTimeOffset.UtcNow.AddMinutes(-1);
        var expiresAt = DateTimeOffset.UtcNow.AddDays(1);

        using var patchedResponse = await merchant.Client.PatchAsJsonAsync($"/api/v1/merchant/coupons/{couponId}", new
        {
            code = "life-updated",
            type = "percent",
            value = 15m,
            minOrderAmount = 25m,
            maxDiscountAmount = 40m,
            usageLimit = 8,
            startsAt,
            expiresAt,
            isActive = true,
        });
        Assert.Equal(HttpStatusCode.OK, patchedResponse.StatusCode);
        var patched = await ReadJsonAsync(patchedResponse);
        Assert.Equal("life-updated", patched.GetProperty("code").GetString());
        Assert.Equal("percent", patched.GetProperty("type").GetString());
        Assert.Equal(15m, patched.GetProperty("value").GetDecimal());
        Assert.Equal(25m, patched.GetProperty("minOrderAmount").GetDecimal());
        Assert.Equal(40m, patched.GetProperty("maxDiscountAmount").GetDecimal());
        Assert.Equal(8, patched.GetProperty("usageLimit").GetInt32());
        Assert.Equal(startsAt.ToUnixTimeSeconds(), patched.GetProperty("startsAt").GetDateTimeOffset().ToUnixTimeSeconds());
        Assert.Equal(expiresAt.ToUnixTimeSeconds(), patched.GetProperty("expiresAt").GetDateTimeOffset().ToUnixTimeSeconds());

        using var unchangedResponse = await merchant.Client.PatchAsJsonAsync($"/api/v1/merchant/coupons/{couponId}", new { isActive = false });
        Assert.Equal(HttpStatusCode.OK, unchangedResponse.StatusCode);
        var inactive = await ReadJsonAsync(unchangedResponse);
        Assert.Equal("life-updated", inactive.GetProperty("code").GetString());
        Assert.Equal(15m, inactive.GetProperty("value").GetDecimal());
        Assert.Equal(40m, inactive.GetProperty("maxDiscountAmount").GetDecimal());
        Assert.False(inactive.GetProperty("isActive").GetBoolean());

        var buyer = await LoginAsync(merchant.Client, 87654341);
        var addressId = await CustomerAddressTestData.CreateAsync(buyer, merchant.Slug);
        using var preview = await buyer.PostAsJsonAsync($"/api/v1/storefront/{merchant.Slug}/coupons/validate", new
        {
            code = "life-updated",
            items = new[] { new { productId, quantity = 1 } },
        });
        Assert.Equal(HttpStatusCode.UnprocessableEntity, preview.StatusCode);
        Assert.Equal("coupon_inactive", (await ReadJsonAsync(preview)).GetProperty("code").GetString());
        using var placement = await PlaceOrderAsync(buyer, merchant.Slug, productId, addressId, Guid.NewGuid().ToString("N"), "life-updated");
        Assert.Equal(HttpStatusCode.UnprocessableEntity, placement.StatusCode);
        Assert.Equal("coupon_inactive", (await ReadJsonAsync(placement)).GetProperty("code").GetString());

        var other = await MerchantTestClient.CreateAsync(factory, 87654342);
        using var crossPatch = await other.Client.PatchAsJsonAsync($"/api/v1/merchant/coupons/{couponId}", new { isActive = true });
        using var crossDelete = await other.Client.DeleteAsync($"/api/v1/merchant/coupons/{couponId}");
        Assert.Equal(HttpStatusCode.NotFound, crossPatch.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, crossDelete.StatusCode);

        using var deleted = await merchant.Client.DeleteAsync($"/api/v1/merchant/coupons/{couponId}");
        Assert.Equal(HttpStatusCode.NoContent, deleted.StatusCode);
        using var detail = await merchant.Client.GetAsync($"/api/v1/merchant/coupons/{couponId}");
        Assert.Equal(HttpStatusCode.NotFound, detail.StatusCode);
        buyer.Dispose();
        other.Client.Dispose();
    }

    [PostgresFact]
    public async Task ConcurrentPlacementAtUsageLimitOne_AllowsExactlyOneClaim()
    {
        await factory.ResetAsync();
        var merchant = await MerchantTestClient.CreateAsync(factory, 87654331);
        var productId = await CreateProductAsync(merchant.Client, stock: 10);
        using var couponResponse = await merchant.Client.PostAsJsonAsync("/api/v1/merchant/coupons", new
        {
            code = "ONCE",
            type = "fixed",
            value = 10m,
            usageLimit = 1,
        });
        Assert.Equal(HttpStatusCode.Created, couponResponse.StatusCode);
        var couponId = (await ReadJsonAsync(couponResponse)).GetProperty("id").GetGuid();
        var buyerOne = await LoginAsync(merchant.Client, 87654332);
        var buyerTwo = await LoginAsync(merchant.Client, 87654333);
        var addressOne = await CustomerAddressTestData.CreateAsync(buyerOne, merchant.Slug);
        var addressTwo = await CustomerAddressTestData.CreateAsync(buyerTwo, merchant.Slug);

        var first = PlaceOrderAsync(buyerOne, merchant.Slug, productId, addressOne, Guid.NewGuid().ToString("N"), "ONCE");
        var second = PlaceOrderAsync(buyerTwo, merchant.Slug, productId, addressTwo, Guid.NewGuid().ToString("N"), "ONCE");
        using var responseOne = await first;
        using var responseTwo = await second;
        var responses = new[] { responseOne, responseTwo };
        Assert.Single(responses, response => response.StatusCode == HttpStatusCode.Created);
        var rejected = Assert.Single(responses, response => response.StatusCode != HttpStatusCode.Created);
        Assert.Equal("coupon_usage_limit_reached", (await ReadJsonAsync(rejected)).GetProperty("code").GetString());
        var current = await merchant.Client.GetFromJsonAsync<JsonElement>($"/api/v1/merchant/coupons/{couponId}", _json);
        Assert.Equal(1, current.GetProperty("usedCount").GetInt32());
        buyerOne.Dispose();
        buyerTwo.Dispose();
    }

    [PostgresFact]
    public async Task CouponChangedAfterCheckoutRead_IsNotClaimedAndDoesNotChangeOrderOrStock()
    {
        await factory.ResetAsync();
        var merchant = await MerchantTestClient.CreateAsync(factory, 87654344);
        var productId = await CreateProductAsync(merchant.Client, stock: 10);
        var coupon = await CreateCouponAsync(merchant.Client, "RACE", type: "fixed", value: 50m, usageLimit: 3);
        var couponId = coupon.GetProperty("id").GetGuid();
        var buyer = await LoginAsync(merchant.Client, 87654345);
        var addressId = await CustomerAddressTestData.CreateAsync(buyer, merchant.Slug);
        var before = await ReadCouponIntegrityStateAsync(merchant.TenantId, productId, "RACE");

        Assert.True(factory.UsesPostgres);
        var connectionString = new NpgsqlConnectionStringBuilder(factory.PostgresConnectionStringForTests);
        await using var connection = new NpgsqlConnection(connectionString.ConnectionString);
        await connection.OpenAsync();
        using (var apiScope = factory.Services.CreateScope())
        {
            var apiContext = apiScope.ServiceProvider.GetRequiredService<TelegramCrm.Infrastructure.Persistence.CrmDbContext>();
            var apiDatabase = new NpgsqlConnectionStringBuilder(apiContext.Database.GetConnectionString()).Database;
            Assert.Equal(connection.Database, apiDatabase);
        }

        await using var transaction = await connection.BeginTransactionAsync();
        await using (var lockCommand = connection.CreateCommand())
        {
            lockCommand.Transaction = transaction;
            lockCommand.CommandText = "SELECT 1 FROM \"Coupons\" WHERE \"Id\" = @couponId FOR UPDATE";
            lockCommand.Parameters.AddWithValue("couponId", couponId);
            Assert.Equal(1, await lockCommand.ExecuteScalarAsync());
        }

        // Observe from a separate session so PostgreSQL's activity snapshot is refreshed independently.
        await using var observer = new NpgsqlConnection(connectionString.ConnectionString);
        await observer.OpenAsync();
        Assert.Equal(connection.Database, observer.Database);
        Assert.NotEqual(connection.ProcessID, observer.ProcessID);
        var placementTask = PlaceOrderAsync(buyer, merchant.Slug, productId, addressId, Guid.NewGuid().ToString("N"), "RACE");
        try
        {
            await WaitForCouponClaimToBlockAsync(observer, connection.ProcessID, placementTask);
            await using (var changeCommand = connection.CreateCommand())
            {
                changeCommand.Transaction = transaction;
                changeCommand.CommandText = "UPDATE \"Coupons\" SET \"ExpiresAt\" = @expiresAt WHERE \"Id\" = @couponId";
                changeCommand.Parameters.AddWithValue("expiresAt", DateTimeOffset.UtcNow.AddDays(-1));
                changeCommand.Parameters.AddWithValue("couponId", couponId);
                Assert.Equal(1, await changeCommand.ExecuteNonQueryAsync());
            }

            await transaction.CommitAsync();
        }
        catch
        {
            await transaction.RollbackAsync();
            throw;
        }

        using var placement = await placementTask;
        Assert.Equal(HttpStatusCode.UnprocessableEntity, placement.StatusCode);
        Assert.Equal("coupon_expired", (await ReadJsonAsync(placement)).GetProperty("code").GetString());
        Assert.Equal(before, await ReadCouponIntegrityStateAsync(merchant.TenantId, productId, "RACE"));
        buyer.Dispose();
    }

    private static async Task WaitForCouponClaimToBlockAsync(NpgsqlConnection connection, int blockerPid, Task<HttpResponseMessage> placementTask)
    {
        var deadline = DateTimeOffset.UtcNow.AddSeconds(15);
        while (true)
        {
            if (placementTask.IsCompleted)
            {
                using var completedResponse = await placementTask;
                var responseBody = await ReadJsonAsync(completedResponse);
                var responseCode = responseBody.TryGetProperty("code", out var errorCode)
                    ? errorCode.GetString()
                    : null;
                throw new InvalidOperationException(
                    $"Placement completed with HTTP {(int)completedResponse.StatusCode} (code: {responseCode ?? "<none>"}) before the coupon row lock was observed.");
            }

            await using var command = connection.CreateCommand();
            command.CommandText = """
                SELECT pg_stat_clear_snapshot() IS NULL, current_database(), pg_backend_pid(),
                       EXISTS (SELECT 1 FROM pg_stat_activity
                               WHERE datname = current_database()
                                 AND @blockerPid = ANY(pg_blocking_pids(pid))
                                 AND wait_event_type = 'Lock'
                                 AND query LIKE 'UPDATE %Coupons%'),
                       COALESCE((
                           SELECT string_agg(format('db=%s pid=%s state=%s wait=%s query=%s', datname, pid, state, wait_event_type, left(query, 180)), E'\\n')
                           FROM pg_stat_activity
                           WHERE pid <> pg_backend_pid()
                       ), '<no other sessions in this database>')
                """;
            command.Parameters.AddWithValue("blockerPid", blockerPid);
            await using var reader = await command.ExecuteReaderAsync();
            await reader.ReadAsync();
            var databaseName = reader.GetString(1);
            var blockingWaitObserved = reader.GetBoolean(3);
            var activity = reader.GetString(4);
            if (blockingWaitObserved)
            {
                return;
            }

            if (DateTimeOffset.UtcNow >= deadline)
            {
                throw new TimeoutException(
                    $"No lock wait from another session in database '{databaseName}'. PostgreSQL sessions: {activity}");
            }

            await Task.Delay(TimeSpan.FromMilliseconds(25));
        }
    }

    private static async Task<JsonElement> CreateCouponAsync(
        HttpClient client,
        string code,
        string type = "fixed",
        decimal value = 1m,
        decimal? minOrderAmount = null,
        decimal? maxDiscountAmount = null,
        int? usageLimit = null,
        DateTimeOffset? startsAt = null,
        DateTimeOffset? expiresAt = null,
        bool isActive = true)
    {
        using var response = await client.PostAsJsonAsync("/api/v1/merchant/coupons", new
        {
            code,
            type,
            value,
            minOrderAmount,
            maxDiscountAmount,
            usageLimit,
            startsAt,
            expiresAt,
            isActive,
        });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return await ReadJsonAsync(response);
    }

    [PostgresFact]
    public async Task Patch_RejectsInvalidMergedStateInsteadOfPersistingIt_AndLeavesTheCouponUntouched()
    {
        await factory.ResetAsync();
        var merchant = await MerchantTestClient.CreateAsync(factory, 87654342);
        using var client = merchant.Client;

        using var createdResponse = await client.PostAsJsonAsync("/api/v1/merchant/coupons", new
        {
            code = "MERGED",
            type = "percent",
            value = 25m,
            maxDiscountAmount = 40m,
            usageLimit = 10,
        });
        Assert.Equal(HttpStatusCode.Created, createdResponse.StatusCode);
        var couponId = (await ReadJsonAsync(createdResponse)).GetProperty("id").GetGuid();

        // Each PATCH fragment is individually well-formed; only the merged document is invalid.
        // A percent coupon patched to 150 without repeating `type` must not reach the CHECK constraint.
        await AssertMergedPatchRejectedAsync(client, couponId, new { value = 150m }, "coupon_invalid_value");

        // A cap cannot survive a switch to a fixed-amount coupon.
        await AssertMergedPatchRejectedAsync(client, couponId, new { type = "fixed", value = 50m }, "coupon_invalid_value");

        // Repointing the window's end before the persisted start inverts it only after the merge.
        var startsAt = DateTimeOffset.UtcNow.AddDays(2);
        using var windowed = await client.PatchAsJsonAsync($"/api/v1/merchant/coupons/{couponId}", new { startsAt });
        Assert.Equal(HttpStatusCode.OK, windowed.StatusCode);
        await AssertMergedPatchRejectedAsync(
            client, couponId, new { expiresAt = startsAt.AddHours(-1) }, "coupon_invalid_window");

        // A usage limit below the already-recorded UsedCount must be refused, not written.
        await SetUsedCountAsync(merchant.TenantId, "MERGED", usedCount: 5);
        await AssertMergedPatchRejectedAsync(client, couponId, new { usageLimit = 3 }, "coupon_usage_limit_invalid");

        // Nothing above was persisted: the coupon still reads back exactly as it was created.
        var current = await ReadJsonAsync(await client.GetAsync($"/api/v1/merchant/coupons/{couponId}"));
        Assert.Equal("percent", current.GetProperty("type").GetString());
        Assert.Equal(25m, current.GetProperty("value").GetDecimal());
        Assert.Equal(40m, current.GetProperty("maxDiscountAmount").GetDecimal());
        Assert.Equal(10, current.GetProperty("usageLimit").GetInt32());
        Assert.Equal(5, current.GetProperty("usedCount").GetInt32());
        Assert.Equal(startsAt.ToUnixTimeSeconds(), current.GetProperty("startsAt").GetDateTimeOffset().ToUnixTimeSeconds());
        // The API serializes with WhenWritingNull, so an unset optional field is simply absent.
        Assert.False(current.TryGetProperty("expiresAt", out var expiresAtValue) && expiresAtValue.ValueKind != JsonValueKind.Null);

        // A genuinely valid partial update still succeeds on the same row.
        using var valid = await client.PatchAsJsonAsync($"/api/v1/merchant/coupons/{couponId}", new { usageLimit = 9, value = 30m });
        Assert.Equal(HttpStatusCode.OK, valid.StatusCode);
        var patched = await ReadJsonAsync(valid);
        Assert.Equal(30m, patched.GetProperty("value").GetDecimal());
        Assert.Equal(9, patched.GetProperty("usageLimit").GetInt32());
    }

    [PostgresFact]
    public async Task CaseSensitiveCodes_CoexistInOneTenant_AndOnlyExactCaseMatches()
    {
        await factory.ResetAsync();
        var merchant = await MerchantTestClient.CreateAsync(factory, 87654351);
        var client = merchant.Client;
        var productId = await CreateProductAsync(client);

        using var upper = await client.PostAsJsonAsync("/api/v1/merchant/coupons", new { code = "Save10", type = "fixed", value = 10m });
        Assert.Equal(HttpStatusCode.Created, upper.StatusCode);
        var upperCoupon = await ReadJsonAsync(upper);
        Assert.Equal("Save10", upperCoupon.GetProperty("code").GetString());

        // PostgreSQL's default collation is case-sensitive, so the lowercase twin persists too.
        using var lower = await client.PostAsJsonAsync("/api/v1/merchant/coupons", new { code = "save10", type = "fixed", value = 20m });
        Assert.Equal(HttpStatusCode.Created, lower.StatusCode);
        var lowerCoupon = await ReadJsonAsync(lower);
        Assert.Equal("save10", lowerCoupon.GetProperty("code").GetString());
        Assert.NotEqual(upperCoupon.GetProperty("id").GetGuid(), lowerCoupon.GetProperty("id").GetGuid());

        using var duplicate = await client.PostAsJsonAsync("/api/v1/merchant/coupons", new { code = "Save10", type = "fixed", value = 5m });
        Assert.Equal(HttpStatusCode.Conflict, duplicate.StatusCode);
        Assert.Equal("coupon_code_taken", (await ReadJsonAsync(duplicate)).GetProperty("code").GetString());

        var list = await client.GetFromJsonAsync<JsonElement>("/api/v1/merchant/coupons?pageSize=50", _json);
        Assert.Equal(2, list.GetProperty("total").GetInt32());
        var codes = list.GetProperty("items").EnumerateArray()
            .Select(item => item.GetProperty("code").GetString())
            .ToHashSet(StringComparer.Ordinal);
        Assert.Contains("Save10", codes);
        Assert.Contains("save10", codes);

        // Preview and checkout resolve the exact case only: "save10" claims the 20-value row.
        var buyer = await LoginAsync(merchant.Client, 87654352);
        using var preview = await ValidateCouponAsync(buyer, merchant.Slug, productId, "save10");
        Assert.Equal(HttpStatusCode.OK, preview.StatusCode);
        Assert.Equal(20m, (await ReadJsonAsync(preview)).GetProperty("discountAmount").GetDecimal());

        using var wrongCase = await ValidateCouponAsync(buyer, merchant.Slug, productId, "SAVE10");
        Assert.Equal(HttpStatusCode.UnprocessableEntity, wrongCase.StatusCode);
        Assert.Equal("coupon_not_found", (await ReadJsonAsync(wrongCase)).GetProperty("code").GetString());

        var addressId = await CustomerAddressTestData.CreateAsync(buyer, merchant.Slug);
        using var placed = await PlaceOrderAsync(buyer, merchant.Slug, productId, addressId, Guid.NewGuid().ToString("N"), "save10");
        Assert.Equal(HttpStatusCode.Created, placed.StatusCode);
        var order = await ReadJsonAsync(placed);
        Assert.Equal("save10", order.GetProperty("couponCode").GetString());
        Assert.Equal(20m, order.GetProperty("couponDiscountAmount").GetDecimal());

        Assert.Equal(1, (await client.GetFromJsonAsync<JsonElement>($"/api/v1/merchant/coupons/{lowerCoupon.GetProperty("id").GetGuid()}", _json)).GetProperty("usedCount").GetInt32());
        Assert.Equal(0, (await client.GetFromJsonAsync<JsonElement>($"/api/v1/merchant/coupons/{upperCoupon.GetProperty("id").GetGuid()}", _json)).GetProperty("usedCount").GetInt32());
        buyer.Dispose();
    }

    [PostgresFact]
    public async Task WhitespaceCodes_AreRejectedAtEveryBoundary_AndLegacyWhitespaceRowSurvives()
    {
        await factory.ResetAsync();
        var merchant = await MerchantTestClient.CreateAsync(factory, 87654361);
        var client = merchant.Client;
        var productId = await CreateProductAsync(client);
        var coupon = await CreateCouponAsync(client, "CLEAN10", type: "fixed", value: 10m);
        var couponId = coupon.GetProperty("id").GetGuid();

        foreach (var badCode in new[] { " CLEAN10", "CLEAN10 ", "CLE AN10", "\tCLEAN10" })
        {
            using var create = await client.PostAsJsonAsync("/api/v1/merchant/coupons", new { code = badCode, type = "fixed", value = 1m });
            Assert.Equal(HttpStatusCode.UnprocessableEntity, create.StatusCode);
            Assert.Equal("coupon_code_whitespace", (await ReadJsonAsync(create)).GetProperty("code").GetString());
        }

        using var patch = await client.PatchAsJsonAsync($"/api/v1/merchant/coupons/{couponId}", new { code = " CLEAN10 " });
        Assert.Equal(HttpStatusCode.UnprocessableEntity, patch.StatusCode);
        Assert.Equal("coupon_code_whitespace", (await ReadJsonAsync(patch)).GetProperty("code").GetString());

        var buyer = await LoginAsync(merchant.Client, 87654362);
        await AssertPreviewCodeAsync(buyer, merchant.Slug, productId, " CLEAN10 ", "coupon_code_whitespace");
        await AssertPreviewCodeAsync(buyer, merchant.Slug, productId, "CLE AN10", "coupon_code_whitespace");

        var addressId = await CustomerAddressTestData.CreateAsync(buyer, merchant.Slug);
        using var checkout = await PlaceOrderAsync(buyer, merchant.Slug, productId, addressId, Guid.NewGuid().ToString("N"), " CLEAN10 ");
        Assert.Equal(HttpStatusCode.UnprocessableEntity, checkout.StatusCode);
        Assert.Equal("coupon_code_whitespace", (await ReadJsonAsync(checkout)).GetProperty("code").GetString());

        // A legacy row with interior whitespace, inserted straight into PostgreSQL the way
        // production data can exist, must not be rejected, repaired or deleted by the schema.
        Assert.True(factory.UsesPostgres);
        var connectionString = new NpgsqlConnectionStringBuilder(factory.PostgresConnectionStringForTests);
        await using var connection = new NpgsqlConnection(connectionString.ConnectionString);
        await connection.OpenAsync();
        await using (var insert = connection.CreateCommand())
        {
            insert.CommandText = """
                INSERT INTO "Coupons" ("Id", "TenantId", "Code", "Type", "Value", "UsedCount", "IsActive", "CreatedAt", "UpdatedAt")
                VALUES (@id, @tenantId, 'T 66 T', 'Fixed', 5, 0, true, now(), now())
                """;
            insert.Parameters.AddWithValue("id", Guid.NewGuid());
            insert.Parameters.AddWithValue("tenantId", merchant.TenantId);
            Assert.Equal(1, await insert.ExecuteNonQueryAsync());
        }

        // The merchant list still returns the legacy row verbatim, including through search.
        var legacyList = await client.GetFromJsonAsync<JsonElement>(
            $"/api/v1/merchant/coupons?q={Uri.EscapeDataString("T 66 T")}&pageSize=50", _json);
        Assert.Equal(1, legacyList.GetProperty("total").GetInt32());
        Assert.Equal("T 66 T", legacyList.GetProperty("items")[0].GetProperty("code").GetString());

        // Buyer input for it is refused as a domain failure, and the row itself stays untouched.
        await AssertPreviewCodeAsync(buyer, merchant.Slug, productId, "T 66 T", "coupon_code_whitespace");
        await using (var verify = connection.CreateCommand())
        {
            verify.CommandText = """
                SELECT count(*)::int FROM "Coupons"
                WHERE "TenantId" = @tenantId AND "Code" = 'T 66 T' AND "UsedCount" = 0
                """;
            verify.Parameters.AddWithValue("tenantId", merchant.TenantId);
            Assert.Equal(1, await verify.ExecuteScalarAsync());
        }

        buyer.Dispose();
    }

    private static async Task AssertMergedPatchRejectedAsync(HttpClient client, Guid couponId, object patch, string expectedCode)
    {
        using var response = await client.PatchAsJsonAsync($"/api/v1/merchant/coupons/{couponId}", patch);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, response.StatusCode);
        Assert.Equal(expectedCode, (await ReadJsonAsync(response)).GetProperty("code").GetString());
    }

    private async Task SetUsedCountAsync(Guid tenantId, string code, int usedCount)
    {
        var connectionString = new NpgsqlConnectionStringBuilder(factory.PostgresConnectionStringForTests);
        await using var connection = new NpgsqlConnection(connectionString.ConnectionString);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = "UPDATE \"Coupons\" SET \"UsedCount\" = @usedCount WHERE \"TenantId\" = @tenantId AND \"Code\" = @code";
        command.Parameters.AddWithValue("usedCount", usedCount);
        command.Parameters.AddWithValue("tenantId", tenantId);
        command.Parameters.AddWithValue("code", code);
        Assert.Equal(1, await command.ExecuteNonQueryAsync());
    }

    private static async Task AssertPreviewCodeAsync(HttpClient client, string slug, Guid productId, string code, string expectedCode)
    {
        using var response = await ValidateCouponAsync(client, slug, productId, code);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, response.StatusCode);
        Assert.Equal(expectedCode, (await ReadJsonAsync(response)).GetProperty("code").GetString());
    }

    private static Task<HttpResponseMessage> ValidateCouponAsync(HttpClient client, string slug, Guid productId, string code) =>
        client.PostAsJsonAsync($"/api/v1/storefront/{slug}/coupons/validate", new
        {
            code,
            items = new[] { new { productId, quantity = 1 } },
        });

    private async Task<CouponIntegrityState> ReadCouponIntegrityStateAsync(Guid tenantId, Guid productId, string couponCode)
    {
        var connectionString = new NpgsqlConnectionStringBuilder(factory.PostgresConnectionStringForTests);
        await using var connection = new NpgsqlConnection(connectionString.ConnectionString);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = """
            SELECT (SELECT count(*)::int FROM "Orders" WHERE "TenantId" = @tenantId),
                   (SELECT "Stock" FROM "Products" WHERE "Id" = @productId),
                   (SELECT "UsedCount" FROM "Coupons" WHERE "TenantId" = @tenantId AND "Code" = @couponCode)
            """;
        command.Parameters.AddWithValue("tenantId", tenantId);
        command.Parameters.AddWithValue("productId", productId);
        command.Parameters.AddWithValue("couponCode", couponCode);
        await using var reader = await command.ExecuteReaderAsync();
        Assert.True(await reader.ReadAsync());
        return new CouponIntegrityState(reader.GetInt32(0), reader.GetInt32(1), reader.GetInt32(2));
    }

    private sealed record CouponIntegrityState(int OrderCount, int ProductStock, int CouponUsedCount);

    private static async Task<Guid> CreateProductAsync(HttpClient client, int stock = 20)
    {
        using var categoryResponse = await client.PostAsJsonAsync("/api/v1/merchant/categories", new { name = "Coupons", slug = $"cp-{Guid.NewGuid():N}"[..10] });
        Assert.Equal(HttpStatusCode.Created, categoryResponse.StatusCode);
        var categoryId = (await ReadJsonAsync(categoryResponse)).GetProperty("id").GetGuid();
        using var productResponse = await client.PostAsJsonAsync("/api/v1/merchant/products", new
        {
            categoryId,
            name = "Coupon item",
            price = 100m,
            stock,
        });
        Assert.Equal(HttpStatusCode.Created, productResponse.StatusCode);
        return (await ReadJsonAsync(productResponse)).GetProperty("id").GetGuid();
    }

    private async Task<HttpClient> LoginAsync(HttpClient source, long telegramUserId)
    {
        var client = factory.CreateClient();
        using var login = await client.PostAsJsonAsync("/api/v1/auth/telegram", new
        {
            initData = InitDataBuilder.Build(telegramUserId: telegramUserId),
        });
        Assert.Equal(HttpStatusCode.OK, login.StatusCode);
        var token = (await ReadJsonAsync(login)).GetProperty("accessToken").GetString();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    private static async Task<HttpResponseMessage> PlaceOrderAsync(HttpClient client, string slug, Guid productId, Guid addressId, string key, string code)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, $"/api/v1/storefront/{slug}/orders")
        {
            Content = JsonContent.Create(
                new
                {
                    items = new[] { new { productId, quantity = 2 } },
                    addressId,
                    phone = StorefrontOrderTestData.BuyerPhone,
                    couponCode = code,
                },
                options: _json),
        };
        request.Headers.Add("Idempotency-Key", key);
        return await client.SendAsync(request);
    }

    private static async Task<JsonElement> ReadJsonAsync(HttpResponseMessage response) =>
        JsonSerializer.Deserialize<JsonElement>(await response.Content.ReadAsStringAsync());
}
