using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Infrastructure.Orders;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.7.0 contract §7.1–§7.4 + §7.6: variant-less products stay byte-identical, a variant purchase runs
/// end-to-end against real PostgreSQL (min price / sum stock wins, variant stock moves, product stock never
/// does, ledger + snapshots freeze), cancel and unpaid-expiry restore even after deactivation, concurrent
/// last-unit placements admit exactly one winner, and merchant-only fields never reach storefront JSON.
/// </summary>
public sealed class V070VariantPurchaseTests : IClassFixture<CrmApiFactory>
{
    private readonly CrmApiFactory _factory;

    public V070VariantPurchaseTests(CrmApiFactory factory) => _factory = factory;

    // ---------------------------------------------------------------------------------------------
    // §7.1 zero-change regression for variant-less products
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task VariantLessProduct_CatalogAndDetail_OmitVariantKeys_AndKeepBasePriceAndStock()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930101);
        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "محصول ساده", stock: 7, price: 1000m);

        using var anon = _factory.CreateClient();
        var catalog = await anon.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/storefront/{merchant.Slug}/products", UriKind.Relative),
            V070VariantTestSupport.Json).ConfigureAwait(false);
        var card = catalog.GetProperty("items").EnumerateArray()
            .Single(p => p.GetProperty("id").GetGuid() == productId);
        Assert.False(card.TryGetProperty("hasVariants", out _), "variant-less card must omit hasVariants");
        Assert.False(card.TryGetProperty("activeVariantCount", out _), "variant-less card must omit activeVariantCount");
        Assert.Equal(1000m, card.GetProperty("price").GetDecimal());
        Assert.Equal(7, card.GetProperty("stock").GetInt32());

        var detail = await anon.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/storefront/{merchant.Slug}/products/{productId}", UriKind.Relative),
            V070VariantTestSupport.Json).ConfigureAwait(false);
        Assert.False(
            detail.TryGetProperty("variants", out var variants)
            && variants.ValueKind != JsonValueKind.Null
            && !(variants.ValueKind == JsonValueKind.Array && variants.GetArrayLength() == 0),
            "variant-less detail must omit variants, carry null, or carry an empty array");
        Assert.Equal(1000m, detail.GetProperty("price").GetDecimal());
        Assert.Equal(7, detail.GetProperty("stock").GetInt32());
    }

    // ---------------------------------------------------------------------------------------------
    // §7.2 variant purchase end-to-end
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task VariantPurchase_MinPriceAndSumStockWin_VariantStockMoves_ProductStockUntouched_SnapshotsFreeze()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930102);
        // Base price/stock are deliberately distinctive so any accidental write is visible.
        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "کفش ورزشی", stock: 50, price: 9999m);
        var small = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 800m, stock: 3);
        var medium = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 1000m, stock: 4);
        Assert.Equal(50, await V040TestSupport.StockOfAsync(merchant, productId));

        using var anon = _factory.CreateClient();
        var catalog = await anon.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/storefront/{merchant.Slug}/products", UriKind.Relative),
            V070VariantTestSupport.Json).ConfigureAwait(false);
        var card = catalog.GetProperty("items").EnumerateArray()
            .Single(p => p.GetProperty("id").GetGuid() == productId);
        Assert.True(card.GetProperty("hasVariants").GetBoolean());
        Assert.Equal(2, card.GetProperty("activeVariantCount").GetInt32());
        Assert.Equal(800m, card.GetProperty("price").GetDecimal()); // min active variant price
        Assert.Equal(7, card.GetProperty("stock").GetInt32()); // sum of active variant stocks

        var detail = await anon.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/storefront/{merchant.Slug}/products/{productId}", UriKind.Relative),
            V070VariantTestSupport.Json).ConfigureAwait(false);
        Assert.Equal(800m, detail.GetProperty("price").GetDecimal());
        var variants = detail.GetProperty("variants").EnumerateArray().ToList();
        Assert.Equal(2, variants.Count);
        Assert.Equal(1000m, variants.Single(v => v.GetProperty("id").GetGuid() == medium.Id)
            .GetProperty("price").GetDecimal());

        using var customer = await V070VariantTestSupport.CreateCustomerAsync(_factory, 930202);
        var validate = await customer.PostAsJsonAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/cart/validate", UriKind.Relative),
            new { items = new[] { new { productId, quantity = 2, variantId = medium.Id } } })
            .ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, validate.StatusCode);
        var line = (await validate.Content.ReadFromJsonAsync<JsonElement>(V070VariantTestSupport.Json)
            .ConfigureAwait(false)).GetProperty("items")[0];
        Assert.True(line.GetProperty("isAvailable").GetBoolean());
        Assert.Equal(1000m, line.GetProperty("unitPrice").GetDecimal());
        Assert.Equal(medium.Id, line.GetProperty("variantId").GetGuid());
        Assert.Equal(medium.Label, line.GetProperty("variantLabel").GetString());

        var addressId = await CustomerAddressTestData.CreateAsync(customer, merchant.Slug);
        var (status, body) = await V070VariantTestSupport.PlaceOrderAsync(
            customer, merchant.Slug, productId, quantity: 2, variantId: medium.Id, addressId)
            .ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Created, status);
        var order = V070VariantTestSupport.Parse(body);
        var orderId = order.GetProperty("id").GetGuid();
        var item = order.GetProperty("items")[0];
        Assert.Equal(medium.Id, item.GetProperty("variantId").GetGuid());
        Assert.Equal(medium.Label, item.GetProperty("variantLabel").GetString());
        Assert.Equal(1000m, item.GetProperty("unitPrice").GetDecimal());
        Assert.Equal(2000m, item.GetProperty("lineTotal").GetDecimal());

        Assert.Equal(2, await V070VariantTestSupport.VariantStockAsync(_factory, merchant.TenantId, medium.Id));
        Assert.Equal(3, await V070VariantTestSupport.VariantStockAsync(_factory, merchant.TenantId, small.Id));
        Assert.Equal(50, await V040TestSupport.StockOfAsync(merchant, productId));

        // PR-1 corrective F1: the merchant create wrote the opening ManualAdjustment row; the order
        // wrote its own — both are the variant's ledger, in that order.
        var ledger = await V070VariantTestSupport.VariantLedgerAsync(_factory, merchant.TenantId, medium.Id);
        Assert.Equal(2, ledger.Count);
        Assert.Equal("ManualAdjustment", ledger[0].Source);
        Assert.Equal(4, ledger[0].Delta);
        Assert.Equal(4, ledger[0].StockAfter);
        var row = ledger[1];
        Assert.Equal(-2, row.Delta);
        Assert.Equal(2, row.StockAfter);
        Assert.Equal("OrderPlaced", row.Source);

        // Later variant edits never rewrite the frozen order snapshot or the print document.
        var printBefore = await PrintDataAsync(merchant, orderId);
        using (var patch = await V070VariantTestSupport.PatchVariantRawAsync(
            merchant, productId, medium.Id,
            new { price = 5555m, stock = 2, label = "renamed" }).ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.OK, patch.StatusCode);
        }

        var merchantDetail = await merchant.Client.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/merchant/orders/{orderId}", UriKind.Relative),
            V070VariantTestSupport.Json).ConfigureAwait(false);
        var frozenItem = merchantDetail.GetProperty("items")[0];
        Assert.Equal(1000m, frozenItem.GetProperty("unitPrice").GetDecimal());
        Assert.Equal(medium.Label, frozenItem.GetProperty("variantLabel").GetString());

        var printAfter = await PrintDataAsync(merchant, orderId);
        Assert.Equal(printBefore, printAfter);
        Assert.Equal(
            medium.Label,
            V070VariantTestSupport.Parse(printAfter).GetProperty("variantLabel").GetString());

        // An ordered variant cannot be hard-deleted, so the order/print history stays resolvable.
        using var delete = await merchant.Client.DeleteAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants/{medium.Id}", UriKind.Relative))
            .ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Conflict, delete.StatusCode);
        Assert.Equal("variant_in_use", await V070VariantTestSupport.ErrorCodeAsync(delete));
    }

    // ---------------------------------------------------------------------------------------------
    // §7.3 cancel and unpaid-expiry restore (even after deactivation)
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task CustomerCancel_RestoresVariantStock_EvenAfterVariantDeactivated()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930103);
        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "محصول لغو", stock: 40, price: 500m);
        var a = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 500m, stock: 2);
        await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 600m, stock: 5);

        using var customer = await V070VariantTestSupport.CreateCustomerAsync(_factory, 930203);
        var addressId = await CustomerAddressTestData.CreateAsync(customer, merchant.Slug);
        var (status, body) = await V070VariantTestSupport.PlaceOrderAsync(
            customer, merchant.Slug, productId, quantity: 2, variantId: a.Id, addressId)
            .ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Created, status);
        var orderId = V070VariantTestSupport.Parse(body).GetProperty("id").GetGuid();
        Assert.Equal(0, await V070VariantTestSupport.VariantStockAsync(_factory, merchant.TenantId, a.Id));

        // Deactivation after purchase must not strand the restore.
        using (var deactivate = await merchant.Client.PostAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants/{a.Id}/deactivate", UriKind.Relative), null)
            .ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.OK, deactivate.StatusCode);
        }

        using var cancel = await customer.PostAsJsonAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/orders/{orderId}/cancel", UriKind.Relative),
            new { reason = "changed mind" }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, cancel.StatusCode);

        Assert.Equal(2, await V070VariantTestSupport.VariantStockAsync(_factory, merchant.TenantId, a.Id));
        Assert.Equal(40, await V040TestSupport.StockOfAsync(merchant, productId));
        var ledger = await V070VariantTestSupport.VariantLedgerAsync(_factory, merchant.TenantId, a.Id);
        Assert.Contains(ledger, r => r.Delta == 2 && r.Source == "OrderCancelled");
    }

    [PostgresFact]
    public async Task UnpaidOrderExpiry_RestoresVariantStock_EvenAfterVariantDeactivated()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930104);
        using (var cfg = await merchant.Client.PatchAsJsonAsync(
            new Uri("/api/v1/merchant/shop", UriKind.Relative),
            new { enableCardToCard = true, cardNumber = "6037-9911-0000-1111" }).ConfigureAwait(false))
        {
            cfg.EnsureSuccessStatusCode();
        }

        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "محصول انقضا", stock: 40, price: 500m);
        var a = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 500m, stock: 2);
        await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 600m, stock: 5);

        using var customer = await V070VariantTestSupport.CreateCustomerAsync(_factory, 930204);
        var addressId = await CustomerAddressTestData.CreateAsync(customer, merchant.Slug);
        var (status, body) = await V070VariantTestSupport.PlaceOrderAsync(
            customer, merchant.Slug, productId, quantity: 2, variantId: a.Id, addressId,
            paymentMethod: "CardToCard")
            .ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Created, status);
        var orderId = V070VariantTestSupport.Parse(body).GetProperty("id").GetGuid();
        Assert.Equal(0, await V070VariantTestSupport.VariantStockAsync(_factory, merchant.TenantId, a.Id));

        using (var deactivate = await merchant.Client.PostAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants/{a.Id}/deactivate", UriKind.Relative), null)
            .ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.OK, deactivate.StatusCode);
        }

        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            var entity = await db.Orders.IgnoreQueryFilters().FirstAsync(o => o.Id == orderId);
            entity.PaymentExpiresAt = DateTimeOffset.UtcNow.AddMinutes(-5);
            await db.SaveChangesAsync();
        }

        var cancelled = await _factory.Services.GetRequiredService<OrderExpiryProcessor>()
            .ProcessExpiredOrdersAsync().ConfigureAwait(false);
        Assert.True(cancelled >= 1);

        Assert.Equal(2, await V070VariantTestSupport.VariantStockAsync(_factory, merchant.TenantId, a.Id));
        Assert.Equal(40, await V040TestSupport.StockOfAsync(merchant, productId));
        var ledger = await V070VariantTestSupport.VariantLedgerAsync(_factory, merchant.TenantId, a.Id);
        Assert.Contains(ledger, r => r.Delta == 2 && r.Source == "OrderExpired");

        var detail = await merchant.Client.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/merchant/orders/{orderId}", UriKind.Relative),
            V070VariantTestSupport.Json).ConfigureAwait(false);
        Assert.Equal("Cancelled", detail.GetProperty("status").GetString());
    }

    // ---------------------------------------------------------------------------------------------
    // §7.4 concurrent last-unit placements
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task ConcurrentLastUnitPlacements_ExactlyOneWins_NeverNegative_SingleLedgerDecrement()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930105);
        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "تنها واحد", stock: 40, price: 500m);
        var only = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 500m, stock: 1);

        using var customer1 = await V070VariantTestSupport.CreateCustomerAsync(_factory, 930205);
        using var customer2 = await V070VariantTestSupport.CreateCustomerAsync(_factory, 930206);
        var address1 = await CustomerAddressTestData.CreateAsync(customer1, merchant.Slug);
        var address2 = await CustomerAddressTestData.CreateAsync(customer2, merchant.Slug);

        var results = await Task.WhenAll(
            V070VariantTestSupport.PlaceOrderAsync(customer1, merchant.Slug, productId, 1, only.Id, address1),
            V070VariantTestSupport.PlaceOrderAsync(customer2, merchant.Slug, productId, 1, only.Id, address2))
            .ConfigureAwait(false);

        var statuses = results.Select(r => r.Status).ToList();
        Assert.Contains(HttpStatusCode.Created, statuses);
        Assert.Contains(HttpStatusCode.Conflict, statuses);
        var loser = results.Single(r => r.Status == HttpStatusCode.Conflict);
        Assert.Equal("insufficient_stock", V070VariantTestSupport.Parse(loser.Body).GetProperty("code").GetString());

        Assert.Equal(0, await V070VariantTestSupport.VariantStockAsync(_factory, merchant.TenantId, only.Id));
        var decrements = (await V070VariantTestSupport.VariantLedgerAsync(_factory, merchant.TenantId, only.Id))
            .Where(r => r.Delta < 0).ToList();
        Assert.Single(decrements);
    }

    // ---------------------------------------------------------------------------------------------
    // §7.6 confidentiality of merchant-only fields
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task StorefrontJson_NeverCarriesSkuOrCostPrice_MerchantJsonDoes()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930106);
        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "محرمانه", stock: 40, price: 500m);
        var variant = await V070VariantTestSupport.CreateVariantAsync(
            merchant, productId, price: 700m, stock: 3, sku: "VAR-SKU-SECRET", costPrice: 321m);

        using var anon = _factory.CreateClient();
        var catalogText = await anon.GetStringAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/products", UriKind.Relative)).ConfigureAwait(false);
        AssertNoMerchantKeys(catalogText);

        var detailText = await anon.GetStringAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/products/{productId}", UriKind.Relative))
            .ConfigureAwait(false);
        AssertNoMerchantKeys(detailText);
        Assert.DoesNotContain("VAR-SKU-SECRET", detailText, StringComparison.Ordinal);

        using var customer = await V070VariantTestSupport.CreateCustomerAsync(_factory, 930207);
        using var validate = await customer.PostAsJsonAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/cart/validate", UriKind.Relative),
            new { items = new[] { new { productId, quantity = 1, variantId = variant.Id } } })
            .ConfigureAwait(false);
        AssertNoMerchantKeys(await validate.Content.ReadAsStringAsync().ConfigureAwait(false));

        var addressId = await CustomerAddressTestData.CreateAsync(customer, merchant.Slug);
        var (status, body) = await V070VariantTestSupport.PlaceOrderAsync(
            customer, merchant.Slug, productId, quantity: 1, variantId: variant.Id, addressId)
            .ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Created, status);
        AssertNoMerchantKeys(body);

        // The merchant surface is the one place these fields legitimately appear.
        var merchantList = await merchant.Client.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/merchant/products/{productId}/variants", UriKind.Relative),
            V070VariantTestSupport.Json).ConfigureAwait(false);
        var row = merchantList.EnumerateArray().Single(v => v.GetProperty("id").GetGuid() == variant.Id);
        Assert.Equal("VAR-SKU-SECRET", row.GetProperty("sku").GetString());
        Assert.Equal(321m, row.GetProperty("costPrice").GetDecimal());
    }

    private static void AssertNoMerchantKeys(string json)
    {
        var keys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        CollectKeys(V070VariantTestSupport.Parse(json), keys);
        Assert.DoesNotContain("sku", keys);
        Assert.DoesNotContain("costPrice", keys);
    }

    private static void CollectKeys(JsonElement element, HashSet<string> keys)
    {
        switch (element.ValueKind)
        {
            case JsonValueKind.Object:
                foreach (var property in element.EnumerateObject())
                {
                    keys.Add(property.Name);
                    CollectKeys(property.Value, keys);
                }

                break;
            case JsonValueKind.Array:
                foreach (var child in element.EnumerateArray())
                {
                    CollectKeys(child, keys);
                }

                break;
        }
    }

    private static async Task<string> PrintDataAsync(MerchantTestClient merchant, Guid orderId)
    {
        using var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/orders/print-data", UriKind.Relative),
            new { orderIds = new[] { orderId } }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var payload = await response.Content.ReadFromJsonAsync<JsonElement>(V070VariantTestSupport.Json)
            .ConfigureAwait(false);
        return payload.GetProperty("orders")[0].GetProperty("items")[0].GetRawText();
    }
}
