using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Npgsql;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// Contract v0.3.0-c §2.5 — merchant tag/discounted-product restrictions on coupons, enforced identically
/// by the storefront preview and the checkout path.
/// </summary>
public sealed class CouponTagAndDiscountGatesTests(CrmApiFactory factory) : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    [PostgresFact]
    public async Task CrossTenantOrMissingTag_IsAlways404CouponTagNotFound()
    {
        await factory.ResetAsync();
        var merchant = await MerchantTestClient.CreateAsync(factory, 87665501);
        var other = await MerchantTestClient.CreateAsync(factory, 87665502);

        var foreignTagId = await CreateTagAsync(other.Client, "elsewhere");
        var ownTagId = await CreateTagAsync(merchant.Client, "locals");

        foreach (var tagId in new[] { foreignTagId, Guid.NewGuid() })
        {
            using var rejected = await merchant.Client.PostAsJsonAsync("/api/v1/merchant/coupons", new
            {
                code = $"TAG-{tagId:N}"[..20],
                type = "fixed",
                value = 5m,
                applicableTagId = tagId,
            });
            Assert.Equal(HttpStatusCode.NotFound, rejected.StatusCode);
            Assert.Equal("coupon_tag_not_found", (await ReadJsonAsync(rejected)).GetProperty("code").GetString());
        }

        // The response for a foreign tag and for a non-existent tag is byte-for-byte the same code.
        using var accepted = await merchant.Client.PostAsJsonAsync("/api/v1/merchant/coupons", new
        {
            code = "LOCALONLY",
            type = "fixed",
            value = 5m,
            applicableTagId = ownTagId,
        });
        Assert.Equal(HttpStatusCode.Created, accepted.StatusCode);
        var coupon = await ReadJsonAsync(accepted);
        Assert.Equal(ownTagId, coupon.GetProperty("applicableTagId").GetGuid());
        Assert.Equal("locals", coupon.GetProperty("applicableTagName").GetString());
        Assert.True(coupon.GetProperty("allowOnDiscountedProducts").GetBoolean());

        // PATCH with a foreign tag fails the same way; PATCH null keeps the restriction; Guid.Empty clears it.
        using var patchForeign = await merchant.Client.PatchAsJsonAsync(
            $"/api/v1/merchant/coupons/{coupon.GetProperty("id").GetGuid()}", new { applicableTagId = foreignTagId });
        Assert.Equal(HttpStatusCode.NotFound, patchForeign.StatusCode);
        Assert.Equal("coupon_tag_not_found", (await ReadJsonAsync(patchForeign)).GetProperty("code").GetString());

        using var patchKeep = await merchant.Client.PatchAsJsonAsync(
            $"/api/v1/merchant/coupons/{coupon.GetProperty("id").GetGuid()}", new { value = 6m });
        Assert.Equal(HttpStatusCode.OK, patchKeep.StatusCode);
        Assert.Equal(ownTagId, (await ReadJsonAsync(patchKeep)).GetProperty("applicableTagId").GetGuid());

        using var patchClear = await merchant.Client.PatchAsJsonAsync(
            $"/api/v1/merchant/coupons/{coupon.GetProperty("id").GetGuid()}", new { applicableTagId = Guid.Empty });
        Assert.Equal(HttpStatusCode.OK, patchClear.StatusCode);
        var cleared = await ReadJsonAsync(patchClear);
        Assert.False(cleared.TryGetProperty("applicableTagId", out _));
        Assert.False(cleared.TryGetProperty("applicableTagName", out _));

        merchant.Client.Dispose();
        other.Client.Dispose();
    }

    [PostgresFact]
    public async Task TagRestrictedCoupon_RejectedWithoutCustomerTag_AcceptedWithIt_PreviewAndCheckout()
    {
        await factory.ResetAsync();
        var merchant = await MerchantTestClient.CreateAsync(factory, 87665510);
        var productId = await CreateProductAsync(merchant.Client, price: 100m, stock: 20);
        var tagId = await CreateTagAsync(merchant.Client, "VIP");
        const long buyerTelegramId = 87665511;
        var customerId = await CreateCustomerAsync(merchant.Client, buyerTelegramId);
        await CreateCouponAsync(merchant.Client, "VIP10", applicableTagId: tagId);

        var buyer = await LoginAsync(buyerTelegramId);
        var addressId = await CustomerAddressTestData.CreateAsync(buyer, merchant.Slug);

        // Preview and checkout refuse for a customer without the tag.
        using (var preview = await ValidateCouponAsync(buyer, merchant.Slug, productId, "VIP10"))
        {
            Assert.Equal(HttpStatusCode.UnprocessableEntity, preview.StatusCode);
            Assert.Equal("coupon_customer_tag_required", (await ReadJsonAsync(preview)).GetProperty("code").GetString());
        }

        using (var checkout = await PlaceOrderAsync(buyer, merchant.Slug, productId, addressId, NewKey(), "VIP10"))
        {
            Assert.Equal(HttpStatusCode.UnprocessableEntity, checkout.StatusCode);
            Assert.Equal("coupon_customer_tag_required", (await ReadJsonAsync(checkout)).GetProperty("code").GetString());
        }

        // A rejected coupon claims nothing: neither the usage counter nor the stock moved.
        Assert.Equal(0, await ReadCouponUsedCountAsync(merchant.TenantId, "VIP10"));
        Assert.Equal(20, await ReadProductStockAsync(productId));

        // Attaching the tag unlocks both routes.
        using (var attach = await merchant.Client.PostAsJsonAsync($"/api/v1/merchant/customers/{customerId}/tags", new { tagId }))
        {
            Assert.Equal(HttpStatusCode.OK, attach.StatusCode);
        }

        using (var preview = await ValidateCouponAsync(buyer, merchant.Slug, productId, "VIP10"))
        {
            Assert.Equal(HttpStatusCode.OK, preview.StatusCode);
            Assert.Equal(10m, (await ReadJsonAsync(preview)).GetProperty("discountAmount").GetDecimal());
        }

        using (var checkout = await PlaceOrderAsync(buyer, merchant.Slug, productId, addressId, NewKey(), "VIP10"))
        {
            Assert.Equal(HttpStatusCode.Created, checkout.StatusCode);
            var order = await ReadJsonAsync(checkout);
            Assert.Equal("VIP10", order.GetProperty("couponCode").GetString());
            Assert.Equal(10m, order.GetProperty("couponDiscountAmount").GetDecimal());
        }

        Assert.Equal(1, await ReadCouponUsedCountAsync(merchant.TenantId, "VIP10"));
        buyer.Dispose();
        merchant.Client.Dispose();
    }

    [PostgresFact]
    public async Task AllowOnDiscountedProductsFalse_RejectsStruckThroughLines_UsingBulkBaseOrCompareAt()
    {
        await factory.ResetAsync();
        var merchant = await MerchantTestClient.CreateAsync(factory, 87665520);
        var buyerTelegramId = 87665521;
        var customerId = await CreateCustomerAsync(merchant.Client, buyerTelegramId);
        var buyer = await LoginAsync(buyerTelegramId);
        var addressId = await CustomerAddressTestData.CreateAsync(buyer, merchant.Slug);

        var compareAtProductId = await CreateProductAsync(merchant.Client, price: 100m, compareAtPrice: 150m, stock: 10);
        var plainProductId = await CreateProductAsync(merchant.Client, price: 100m, stock: 10);
        var bulkProductId = await CreateProductAsync(merchant.Client, price: 100m, stock: 10);
        // Bulk-discounted shape: DiscountBasePrice set, CompareAtPrice null — the case CompareAtPrice-only misses.
        await SetBulkDiscountAsync(bulkProductId, price: 80m, discountBasePrice: 100m);

        // The struck-through line is visible to the storefront as a discount (baseline for the fixture).
        using (var detail = await buyer.GetAsync($"/api/v1/storefront/{merchant.Slug}/products/{compareAtProductId}"))
        {
            Assert.Equal(HttpStatusCode.OK, detail.StatusCode);
            Assert.Equal(150m, (await ReadJsonAsync(detail)).GetProperty("compareAtPrice").GetDecimal());
        }

        await CreateCouponAsync(merchant.Client, "NO-SALE", allowOnDiscountedProducts: false);
        await CreateCouponAsync(merchant.Client, "ANY-SALE", allowOnDiscountedProducts: true);

        foreach (var (productId, label) in new[] { (compareAtProductId, "compareAt"), (bulkProductId, "bulkBase") })
        {
            using var preview = await ValidateCouponAsync(buyer, merchant.Slug, productId, "NO-SALE");
            Assert.Equal(HttpStatusCode.UnprocessableEntity, preview.StatusCode);
            Assert.Equal("coupon_not_allowed_on_discounted", (await ReadJsonAsync(preview)).GetProperty("code").GetString());

            using var checkout = await PlaceOrderAsync(buyer, merchant.Slug, productId, addressId, NewKey(), "NO-SALE");
            Assert.Equal(HttpStatusCode.UnprocessableEntity, checkout.StatusCode);
            Assert.Equal("coupon_not_allowed_on_discounted", (await ReadJsonAsync(checkout)).GetProperty("code").GetString());
            Assert.Equal(0, await ReadCouponUsedCountAsync(merchant.TenantId, "NO-SALE"));
            Assert.True(await ReadProductStockAsync(productId) > 0, label);
        }

        // A cart with no struck-through line is accepted by the same coupon.
        using (var preview = await ValidateCouponAsync(buyer, merchant.Slug, plainProductId, "NO-SALE"))
        {
            Assert.Equal(HttpStatusCode.OK, preview.StatusCode);
        }

        using (var checkout = await PlaceOrderAsync(buyer, merchant.Slug, plainProductId, addressId, NewKey(), "NO-SALE"))
        {
            Assert.Equal(HttpStatusCode.Created, checkout.StatusCode);
        }

        Assert.Equal(1, await ReadCouponUsedCountAsync(merchant.TenantId, "NO-SALE"));

        // allowOnDiscountedProducts=true keeps the legacy behaviour: the struck-through cart is accepted.
        using (var preview = await ValidateCouponAsync(buyer, merchant.Slug, compareAtProductId, "ANY-SALE"))
        {
            Assert.Equal(HttpStatusCode.OK, preview.StatusCode);
        }

        using (var checkout = await PlaceOrderAsync(buyer, merchant.Slug, compareAtProductId, addressId, NewKey(), "ANY-SALE"))
        {
            Assert.Equal(HttpStatusCode.Created, checkout.StatusCode);
        }

        Assert.Equal(1, await ReadCouponUsedCountAsync(merchant.TenantId, "ANY-SALE"));

        // Sanity: the gate is evaluated per line, and a mixed cart with one struck-through line is refused.
        using (var mixed = await buyer.PostAsJsonAsync($"/api/v1/storefront/{merchant.Slug}/coupons/validate", new
        {
            code = "NO-SALE",
            items = new[] { new { productId = plainProductId, quantity = 1 }, new { productId = bulkProductId, quantity = 1 } },
        }))
        {
            Assert.Equal(HttpStatusCode.UnprocessableEntity, mixed.StatusCode);
            Assert.Equal("coupon_not_allowed_on_discounted", (await ReadJsonAsync(mixed)).GetProperty("code").GetString());
        }

        Assert.True(customerId != Guid.Empty);
        buyer.Dispose();
        merchant.Client.Dispose();
    }

    [PostgresFact]
    public async Task DeletingATag_NullsTheCouponRestriction_ThroughTheRealForeignKey()
    {
        await factory.ResetAsync();
        var merchant = await MerchantTestClient.CreateAsync(factory, 87665530);
        var tagId = await CreateTagAsync(merchant.Client, "seasonal");
        var couponId = await CreateCouponAsync(merchant.Client, "SEASON", applicableTagId: tagId);

        // The restriction is stored as a real FK value before the tag disappears.
        Assert.Equal(tagId, await ReadCouponTagIdAsync(couponId));

        using (var deleted = await merchant.Client.DeleteAsync($"/api/v1/merchant/tags/{tagId}"))
        {
            Assert.Equal(HttpStatusCode.NoContent, deleted.StatusCode);
        }

        // ON DELETE SET NULL, not a cascade: the coupon row survives with no restriction.
        Assert.Null(await ReadCouponTagIdAsync(couponId));
        using var fetched = await merchant.Client.GetAsync($"/api/v1/merchant/coupons/{couponId}");
        Assert.Equal(HttpStatusCode.OK, fetched.StatusCode);
        var coupon = await ReadJsonAsync(fetched);
        Assert.Equal("SEASON", coupon.GetProperty("code").GetString());
        Assert.True(coupon.GetProperty("allowOnDiscountedProducts").GetBoolean());
        Assert.False(coupon.TryGetProperty("applicableTagId", out _));
        Assert.False(coupon.TryGetProperty("applicableTagName", out _));

        merchant.Client.Dispose();
    }

    private static string NewKey() => Guid.NewGuid().ToString("N");

    private static async Task<JsonElement> ReadJsonAsync(HttpResponseMessage response) =>
        JsonSerializer.Deserialize<JsonElement>(await response.Content.ReadAsStringAsync());

    private static Task<HttpResponseMessage> ValidateCouponAsync(HttpClient client, string slug, Guid productId, string code) =>
        client.PostAsJsonAsync($"/api/v1/storefront/{slug}/coupons/validate", new
        {
            code,
            items = new[] { new { productId, quantity = 1 } },
        });

    private static async Task<HttpResponseMessage> PlaceOrderAsync(
        HttpClient client, string slug, Guid productId, Guid addressId, string key, string code)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, $"/api/v1/storefront/{slug}/orders")
        {
            Content = JsonContent.Create(
                new { items = new[] { new { productId, quantity = 2 } }, addressId, phone = StorefrontOrderTestData.BuyerPhone, couponCode = code },
                options: _json),
        };
        request.Headers.Add("Idempotency-Key", key);
        return await client.SendAsync(request);
    }

    private async Task<HttpClient> LoginAsync(long telegramUserId)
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

    private static async Task<Guid> CreateTagAsync(HttpClient client, string name)
    {
        using var response = await client.PostAsJsonAsync("/api/v1/merchant/tags", new { name });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await ReadJsonAsync(response)).GetProperty("id").GetGuid();
    }

    private static async Task<Guid> CreateCustomerAsync(HttpClient client, long telegramUserId)
    {
        using var response = await client.PostAsJsonAsync("/api/v1/merchant/customers", new
        {
            telegramUserId,
            displayName = "Tag buyer",
        });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await ReadJsonAsync(response)).GetProperty("id").GetGuid();
    }

    private static async Task<Guid> CreateCouponAsync(
        HttpClient client,
        string code,
        Guid? applicableTagId = null,
        bool allowOnDiscountedProducts = true)
    {
        using var response = await client.PostAsJsonAsync("/api/v1/merchant/coupons", new
        {
            code,
            type = "fixed",
            value = 10m,
            applicableTagId,
            allowOnDiscountedProducts,
        });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await ReadJsonAsync(response)).GetProperty("id").GetGuid();
    }

    private static async Task<Guid> CreateProductAsync(
        HttpClient client, decimal price, int stock, decimal? compareAtPrice = null)
    {
        using var categoryResponse = await client.PostAsJsonAsync("/api/v1/merchant/categories", new
        {
            name = "Gates",
            slug = $"gate-{Guid.NewGuid():N}"[..12],
        });
        Assert.Equal(HttpStatusCode.Created, categoryResponse.StatusCode);
        var categoryId = (await ReadJsonAsync(categoryResponse)).GetProperty("id").GetGuid();

        using var productRequest = new HttpRequestMessage(HttpMethod.Post, "/api/v1/merchant/products")
        {
            Content = JsonContent.Create(new
            {
                categoryId,
                name = "Gate item",
                price,
                stock,
                compareAtPrice,
            }, options: _json),
        };
        using var productResponse = await client.SendAsync(productRequest);
        Assert.Equal(HttpStatusCode.Created, productResponse.StatusCode);
        return (await ReadJsonAsync(productResponse)).GetProperty("id").GetGuid();
    }

    /// <summary>Reproduces the bulk-discount row shape (W4/ADR-0008) that no merchant endpoint exposes yet.</summary>
    private async Task SetBulkDiscountAsync(Guid productId, decimal price, decimal discountBasePrice)
    {
        await using var connection = new NpgsqlConnection(factory.PostgresConnectionStringForTests);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = """
            UPDATE "Products"
            SET "Price" = @price, "DiscountBasePrice" = @base, "CompareAtPrice" = NULL
            WHERE "Id" = @id
            """;
        command.Parameters.AddWithValue("price", price);
        command.Parameters.AddWithValue("base", discountBasePrice);
        command.Parameters.AddWithValue("id", productId);
        Assert.Equal(1, await command.ExecuteNonQueryAsync());
    }

    private async Task<int> ReadCouponUsedCountAsync(Guid tenantId, string code)
    {
        await using var connection = new NpgsqlConnection(factory.PostgresConnectionStringForTests);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = "SELECT \"UsedCount\" FROM \"Coupons\" WHERE \"TenantId\" = @tenant AND \"Code\" = @code";
        command.Parameters.AddWithValue("tenant", tenantId);
        command.Parameters.AddWithValue("code", code);
        return (int)(await command.ExecuteScalarAsync())!;
    }

    private async Task<Guid?> ReadCouponTagIdAsync(Guid couponId)
    {
        await using var connection = new NpgsqlConnection(factory.PostgresConnectionStringForTests);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = "SELECT \"ApplicableTagId\" FROM \"Coupons\" WHERE \"Id\" = @id";
        command.Parameters.AddWithValue("id", couponId);
        var value = await command.ExecuteScalarAsync();
        return value is DBNull or null ? null : (Guid)value;
    }

    private async Task<int> ReadProductStockAsync(Guid productId)
    {
        await using var connection = new NpgsqlConnection(factory.PostgresConnectionStringForTests);
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText = "SELECT \"Stock\" FROM \"Products\" WHERE \"Id\" = @id";
        command.Parameters.AddWithValue("id", productId);
        return (int)(await command.ExecuteScalarAsync())!;
    }
}
