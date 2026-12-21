using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.7.0 contract §7.5 (every variant guard), §7.7 (bulk discounts, currency conversion incl. rollback,
/// coupon-on-discounted-variant) and §7.8 (dual-level stock alerts + scoped back-in-stock waiters), all
/// against real PostgreSQL through the public HTTP surface.
/// </summary>
public sealed class V070VariantGuardsMoneyAlertsTests : IClassFixture<CrmApiFactory>
{
    private readonly CrmApiFactory _factory;

    public V070VariantGuardsMoneyAlertsTests(CrmApiFactory factory) => _factory = factory;

    // ---------------------------------------------------------------------------------------------
    // §7.5 guards
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task LastActiveVariant_Deactivation_IsRefused422()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930301);
        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "تنها گونه", stock: 10, price: 100m);
        var only = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 100m, stock: 1);

        using var response = await merchant.Client.PostAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants/{only.Id}/deactivate", UriKind.Relative), null)
            .ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, response.StatusCode);
        Assert.Equal("last_active_variant", await V070VariantTestSupport.ErrorCodeAsync(response));
    }

    [PostgresFact]
    public async Task CrossTenantVariantAccess_IsMaskedAs404()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, 930302);
        var stranger = await MerchantTestClient.CreateAsync(_factory, 930303);
        var productId = await V040TestSupport.SeedProductAsync(
            _factory, owner.TenantId, "مالک", stock: 10, price: 100m);
        var variant = await V070VariantTestSupport.CreateVariantAsync(owner, productId, price: 100m, stock: 1);

        using var list = await stranger.Client.GetAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants", UriKind.Relative)).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.NotFound, list.StatusCode);

        using var patch = await V070VariantTestSupport.PatchVariantRawAsync(
            stranger, productId, variant.Id, new { price = 1m, stock = 1 }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.NotFound, patch.StatusCode);

        using var delete = await stranger.Client.DeleteAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants/{variant.Id}", UriKind.Relative))
            .ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.NotFound, delete.StatusCode);
    }

    [PostgresFact]
    public async Task CrossProductVariantLine_IsVariantUnavailable()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930304);
        var productA = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "الف", stock: 10, price: 100m);
        var productB = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "ب", stock: 10, price: 100m);
        var variantOfB = await V070VariantTestSupport.CreateVariantAsync(merchant, productB, price: 100m, stock: 3);
        await V070VariantTestSupport.CreateVariantAsync(merchant, productA, price: 100m, stock: 3);

        // Cart validation is soft: the cross-product line comes back unavailable with the issue named.
        using var customer = await V070VariantTestSupport.CreateCustomerAsync(_factory, 930401);
        using var validate = await customer.PostAsJsonAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/cart/validate", UriKind.Relative),
            new { items = new[] { new { productId = productA, quantity = 1, variantId = variantOfB.Id } } })
            .ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, validate.StatusCode);
        var line = (await validate.Content.ReadFromJsonAsync<JsonElement>(V070VariantTestSupport.Json)
            .ConfigureAwait(false)).GetProperty("items")[0];
        Assert.False(line.GetProperty("isAvailable").GetBoolean());
        Assert.Equal("variant_unavailable", line.GetProperty("issue").GetString());

        // Placement is hard: the same line is refused outright.
        var addressId = await CustomerAddressTestData.CreateAsync(customer, merchant.Slug);
        var (status, body) = await V070VariantTestSupport.PlaceOrderAsync(
            customer, merchant.Slug, productA, quantity: 1, variantId: variantOfB.Id, addressId)
            .ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, status);
        Assert.Equal("variant_unavailable", V070VariantTestSupport.Parse(body).GetProperty("code").GetString());
    }

    [PostgresFact]
    public async Task VariantCollisionRules_SkuTakenBothDirections_RequiredAndStockManaged()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930305);

        // Direction 1: a variant SKU that collides with an existing product SKU.
        var skuProduct = await CreateProductWithSkuAsync(merchant, "SHARED-SKU");
        var hostProduct = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "میزبان", stock: 10, price: 100m);
        using (var clash = await V070VariantTestSupport.CreateVariantRawAsync(
            merchant, hostProduct, price: 100m, stock: 1, sku: "SHARED-SKU").ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.Conflict, clash.StatusCode);
            Assert.Equal("sku_taken", await V070VariantTestSupport.ErrorCodeAsync(clash));
        }

        // Direction 2: a product SKU that collides with an existing variant SKU.
        await V070VariantTestSupport.CreateVariantAsync(merchant, hostProduct, price: 120m, stock: 1, sku: "VAR-SKU");
        using var clash2 = await CreateProductRawAsync(merchant, "VAR-SKU").ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Conflict, clash2.StatusCode);
        Assert.Equal("sku_taken", await V070VariantTestSupport.ErrorCodeAsync(clash2));

        // Buying a variant-bearing product without naming the variant.
        using var customer = await V070VariantTestSupport.CreateCustomerAsync(_factory, 930402);
        var addressId = await CustomerAddressTestData.CreateAsync(customer, merchant.Slug);
        var (status, body) = await V070VariantTestSupport.PlaceOrderAsync(
            customer, merchant.Slug, hostProduct, quantity: 1, variantId: null, addressId)
            .ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, status);
        Assert.Equal("variant_required", V070VariantTestSupport.Parse(body).GetProperty("code").GetString());

        // The legacy product-level stock endpoint is closed while variants own the stock.
        using var adjust = await merchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{hostProduct}/stock-adjust", UriKind.Relative),
            new { delta = 1, reason = "probe" }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, adjust.StatusCode);
        Assert.Equal("variant_stock_managed", await V070VariantTestSupport.ErrorCodeAsync(adjust));

        _ = skuProduct;
    }

    [PostgresFact]
    public async Task DigitalAndVariants_Coexist_PerV090Contract()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930306);

        // Digital first, then variants are allowed (§1 Axis 1: no mutual exclusion in v0.9.0).
        var digitalProduct = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "دیجیتال", stock: 10, price: 100m);
        using (var enable = await merchant.Client.PutAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{digitalProduct}/digital-delivery", UriKind.Relative),
            new
            {
                enabled = true,
                deliveryType = "CodePool",
                staticContentText = (string?)null,
                deliveryNote = (string?)null,
                syncStockWithCodePool = false,
            }).ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.OK, enable.StatusCode);
        }

        using (var created = await V070VariantTestSupport.CreateVariantRawAsync(
            merchant, digitalProduct, price: 100m, stock: 1).ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        }

        // Variants first, then digital delivery is allowed.
        var variantProduct = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "فیزیکی", stock: 10, price: 100m);
        await V070VariantTestSupport.CreateVariantAsync(merchant, variantProduct, price: 100m, stock: 1);
        using var enabledDigital = await merchant.Client.PutAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{variantProduct}/digital-delivery", UriKind.Relative),
            new
            {
                enabled = true,
                deliveryType = "CodePool",
                staticContentText = (string?)null,
                deliveryNote = (string?)null,
                syncStockWithCodePool = false,
            }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, enabledDigital.StatusCode);
    }

    [PostgresFact]
    public async Task VariantAndOptionCaps_AndDuplicateCombination_Are422()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930307);
        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "سقف‌ها", stock: 10, price: 100m);

        // Five options are allowed; six are not.
        var fiveOptions = Enumerable.Range(1, 5)
            .Select(i => (object)new { name = $"opt{i}", value = "v" }).ToArray();
        var first = await V070VariantTestSupport.CreateVariantAsync(
            merchant, productId, price: 100m, stock: 1, options: fiveOptions);
        Assert.NotEqual(Guid.Empty, first.Id);

        var sixOptions = Enumerable.Range(1, 6)
            .Select(i => (object)new { name = $"opt{i}", value = "v" }).ToArray();
        using (var tooMany = await V070VariantTestSupport.CreateVariantRawAsync(
            merchant, productId, price: 100m, stock: 1, options: sixOptions).ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.UnprocessableEntity, tooMany.StatusCode);
            Assert.Equal(
                "variant_option_limit_exceeded",
                await V070VariantTestSupport.ErrorCodeAsync(tooMany));
        }

        // A second variant with the same option combination is refused.
        using (var duplicate = await V070VariantTestSupport.CreateVariantRawAsync(
            merchant, productId, price: 110m, stock: 1, options: fiveOptions).ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.UnprocessableEntity, duplicate.StatusCode);
            Assert.Equal(
                "duplicate_option_combination",
                await V070VariantTestSupport.ErrorCodeAsync(duplicate));
        }

        // The 100-variant ceiling: fill the product, then the 101st create is refused.
        var capped = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "سقف گونه", stock: 10, price: 100m);
        for (var i = 0; i < 100; i++)
        {
            await V070VariantTestSupport.CreateVariantAsync(
                merchant, capped, price: 100m, stock: 1, label: $"v{i}").ConfigureAwait(false);
        }

        using var overflow = await V070VariantTestSupport.CreateVariantRawAsync(
            merchant, capped, price: 100m, stock: 1, label: "v100").ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, overflow.StatusCode);
        Assert.Equal("variant_limit_exceeded", await V070VariantTestSupport.ErrorCodeAsync(overflow));
    }

    // ---------------------------------------------------------------------------------------------
    // §7.7 money paths
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task CheckoutAddressRequirement_UsesExactDigitalProductVariantScope()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930316);
        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "دیجیتال با تنوع", stock: 10, price: 100m);
        var variant = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 100m, stock: 3);
        using (var productConfig = await merchant.Client.PutAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-delivery", UriKind.Relative),
            new { enabled = true, deliveryType = "CodePool", syncStockWithCodePool = false }).ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.OK, productConfig.StatusCode);
        }

        using var buyer = await V070VariantTestSupport.CreateCustomerAsync(_factory, 930416);
        var (productScopeStatus, productScopeBody) = await PlaceWithoutAddressAsync(buyer, merchant.Slug, productId, variant.Id);
        Assert.Equal(HttpStatusCode.BadRequest, productScopeStatus);
        Assert.Equal("delivery_address_required", productScopeBody.GetProperty("code").GetString());

        using (var variantConfig = await merchant.Client.PutAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-delivery?variantId={variant.Id}", UriKind.Relative),
            new { enabled = true, deliveryType = "CodePool", syncStockWithCodePool = false }).ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.OK, variantConfig.StatusCode);
        }

        var (variantScopeStatus, _) = await PlaceWithoutAddressAsync(buyer, merchant.Slug, productId, variant.Id);
        Assert.Equal(HttpStatusCode.Created, variantScopeStatus);
    }

    private static async Task<(HttpStatusCode Status, JsonElement Body)> PlaceWithoutAddressAsync(
        HttpClient buyer,
        string slug,
        Guid productId,
        Guid variantId)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, $"/api/v1/storefront/{slug}/orders")
        {
            Content = JsonContent.Create(new
            {
                items = new[] { new { productId, variantId, quantity = 1 } },
                phone = StorefrontOrderTestData.BuyerPhone,
            }),
        };
        request.Headers.Add("Idempotency-Key", Guid.NewGuid().ToString("N"));
        using var response = await buyer.SendAsync(request).ConfigureAwait(false);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>(V070VariantTestSupport.Json)
            .ConfigureAwait(false);
        return (response.StatusCode, body);
    }

    [PostgresFact]
    public async Task BulkDiscount_ApplyReapply_Clear_RestoresExactVariantPrices()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930308);
        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "تخفیف گروهی", stock: 10, price: 1000m);
        using var inheritedResponse = await merchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants", UriKind.Relative),
            new { price = (decimal?)null, stock = 2, label = "inherits" }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Created, inheritedResponse.StatusCode);
        var inheritedBody = await inheritedResponse.Content.ReadFromJsonAsync<JsonElement>(V070VariantTestSupport.Json)
            .ConfigureAwait(false);
        var inherits = new V070VariantTestSupport.CreatedVariant(
            inheritedBody.GetProperty("id").GetGuid(), inheritedBody.GetProperty("label").GetString()!);
        var a = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 800m, stock: 2);

        await BulkAsync(merchant, productId, mode: "percent", value: 10m);
        await AssertProductPrice(merchant, productId, 900m, 1000m);
        await AssertVariantInheritsPrice(_factory, merchant, productId, inherits.Id, 900m);
        await AssertVariantPrices(merchant, productId, a.Id, 720m, 800m);

        // Re-applying the same percent is a no-op: neither captured base drifts.
        await BulkAsync(merchant, productId, mode: "percent", value: 10m);
        await AssertProductPrice(merchant, productId, 900m, 1000m);
        await AssertVariantInheritsPrice(_factory, merchant, productId, inherits.Id, 900m);
        await AssertVariantPrices(merchant, productId, a.Id, 720m, 800m);

        await BulkAsync(merchant, productId, mode: "clear", value: null);
        await AssertProductPrice(merchant, productId, 1000m, expectedBase: null);
        await AssertVariantInheritsPrice(_factory, merchant, productId, inherits.Id, 1000m);
        await AssertVariantPrices(merchant, productId, a.Id, 800m, null);
    }

    [PostgresFact]
    public async Task CurrencyChange_ConvertsVariantsAndProducts_Atomically()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930309);
        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "ارز", stock: 10, price: 210000m);
        var variant = await V070VariantTestSupport.CreateVariantAsync(
            merchant, productId, price: 420000m, stock: 2);

        using var change = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/shop/change-currency", UriKind.Relative),
            new
            {
                fromCurrency = "IRR",
                targetCurrency = "USD",
                mode = "CustomExchangeRate",
                exchangeRate = 0.001m,
                roundingStep = 1m,
            }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, change.StatusCode);

        await AssertVariantPrices(merchant, productId, variant.Id, 420m, null);
        var product = await merchant.Client.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative),
            V070VariantTestSupport.Json).ConfigureAwait(false);
        Assert.Equal(210m, product.GetProperty("price").GetDecimal());

        using var anon = _factory.CreateClient();
        var shop = await anon.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/storefront/{merchant.Slug}", UriKind.Relative),
            V070VariantTestSupport.Json).ConfigureAwait(false);
        Assert.Equal("USD", shop.GetProperty("currency").GetString());
    }

    [PostgresFact]
    public async Task CurrencyChange_Overflow_RollsBackTenantProductAndVariant()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930310);
        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "سرریز ارز", stock: 10, price: 210000m);
        var variant = await V070VariantTestSupport.CreateVariantAsync(
            merchant, productId, price: 420000m, stock: 2);
        await V070VariantTestSupport.SetVariantPriceInDbAsync(
            _factory, merchant.TenantId, variant.Id, 9_000_000_000_000_000m);

        using var change = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/shop/change-currency", UriKind.Relative),
            new
            {
                fromCurrency = "IRR",
                targetCurrency = "USD",
                mode = "CustomExchangeRate",
                exchangeRate = 2m,
                roundingStep = 1m,
            }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.BadRequest, change.StatusCode);
        Assert.Equal("conversion_overflow", await V070VariantTestSupport.ErrorCodeAsync(change));

        // The tenant currency flip issued before the failing conversion must have rolled back with everything else.
        using var anon = _factory.CreateClient();
        var shop = await anon.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/storefront/{merchant.Slug}", UriKind.Relative),
            V070VariantTestSupport.Json).ConfigureAwait(false);
        Assert.Equal("IRR", shop.GetProperty("currency").GetString());
        await AssertVariantPrices(merchant, productId, variant.Id, 9_000_000_000_000_000m, null);
        var product = await merchant.Client.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative),
            V070VariantTestSupport.Json).ConfigureAwait(false);
        Assert.Equal(210000m, product.GetProperty("price").GetDecimal());
    }

    [PostgresFact]
    public async Task Coupon_AllowOnDiscountedFalse_RejectsDiscountedVariantLine()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930311);
        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "کوپن گونه", stock: 10, price: 100m);
        var discounted = await V070VariantTestSupport.CreateVariantAsync(
            merchant, productId, price: 100m, stock: 5, compareAtPrice: 150m);

        using (var coupon = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/coupons", UriKind.Relative),
            new { code = "V070-NOSALE", type = "fixed", value = 10m, allowOnDiscountedProducts = false })
            .ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.Created, coupon.StatusCode);
        }

        using (var allowedCoupon = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/coupons", UriKind.Relative),
            new { code = "V070-ANYSALE", type = "fixed", value = 10m, allowOnDiscountedProducts = true })
            .ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.Created, allowedCoupon.StatusCode);
        }

        using var customer = await V070VariantTestSupport.CreateCustomerAsync(_factory, 930411);
        using var refused = await customer.PostAsJsonAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/coupons/validate", UriKind.Relative),
            new
            {
                code = "V070-NOSALE",
                items = new[] { new { productId, quantity = 1, variantId = discounted.Id } },
            }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, refused.StatusCode);
        Assert.Equal(
            "coupon_not_allowed_on_discounted",
            await V070VariantTestSupport.ErrorCodeAsync(refused));

        using var accepted = await customer.PostAsJsonAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/coupons/validate", UriKind.Relative),
            new
            {
                code = "V070-ANYSALE",
                items = new[] { new { productId, quantity = 1, variantId = discounted.Id } },
            }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, accepted.StatusCode);
    }

    // ---------------------------------------------------------------------------------------------
    // §7.8 dual-level stock alerts and scoped back-in-stock waiters
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task VariantAlerts_FireOnceWithLabel_AndRestockNotifiesScopedWaitersExactlyOnTheRightTransition()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930312);
        await V070VariantTestSupport.SetLowStockThresholdAsync(_factory, merchant.TenantId, threshold: 3);
        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "هشدار موجودی", stock: 90, price: 100m);
        var a = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 100m, stock: 4);
        var b = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 100m, stock: 4);

        using var buyer = await V070VariantTestSupport.CreateCustomerAsync(_factory, 930412);
        var addressId = await CustomerAddressTestData.CreateAsync(buyer, merchant.Slug);

        async Task<Guid> BuyAsync(Guid variantId, int quantity)
        {
            var (status, body) = await V070VariantTestSupport.PlaceOrderAsync(
                buyer, merchant.Slug, productId, quantity, variantId, addressId).ConfigureAwait(false);
            Assert.Equal(HttpStatusCode.Created, status);
            return V070VariantTestSupport.Parse(body).GetProperty("id").GetGuid();
        }

        async Task CancelAsync(Guid orderId)
        {
            using var cancel = await buyer.PostAsJsonAsync(
                new Uri($"/api/v1/storefront/{merchant.Slug}/orders/{orderId}/cancel", UriKind.Relative),
                new { reason = "restock probe" }).ConfigureAwait(false);
            Assert.Equal(HttpStatusCode.OK, cancel.StatusCode);
        }

        // A: 4 -> 3 crosses the variant low line (threshold 3); the aggregate (7) does not cross anything.
        _ = await BuyAsync(a.Id, 1);
        var lowAlerts = await AlertsAsync(merchant, OutboxEventTypes.LowStockAlert, productId);
        var low = Assert.Single(lowAlerts);
        Assert.Equal(a.Label, low.GetProperty("variantLabel").GetString());
        Assert.Equal(3, low.GetProperty("stock").GetInt32());

        // A: 3 -> 2 stays inside the band — no second variant alert ("notify once").
        _ = await BuyAsync(a.Id, 1);
        Assert.Single(await AlertsAsync(merchant, OutboxEventTypes.LowStockAlert, productId));

        // Drain both variants to zero; each variant OOS alert carries its own label.
        var orderA = await BuyAsync(a.Id, 2);
        var orderB = await BuyAsync(b.Id, 4);
        var oos = await AlertsAsync(merchant, OutboxEventTypes.OutOfStockAlert, productId);
        Assert.Equal(2, oos.Count);
        Assert.Contains(oos, p => p.GetProperty("variantLabel").GetString() == a.Label);
        Assert.Contains(oos, p => p.GetProperty("variantLabel").GetString() == b.Label);

        // Waiters at aggregate zero: one on variant A (twice — idempotent), one on the product as a whole.
        using var waiterA = await V070VariantTestSupport.CreateCustomerAsync(_factory, 930413);
        using var waiterProduct = await V070VariantTestSupport.CreateCustomerAsync(_factory, 930414);
        using (var first = await V070VariantTestSupport.SubscribeBackInStockAsync(
            waiterA, merchant.Slug, productId, a.Id).ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        }

        using (var duplicate = await V070VariantTestSupport.SubscribeBackInStockAsync(
            waiterA, merchant.Slug, productId, a.Id).ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.OK, duplicate.StatusCode);
        }

        Assert.Equal(
            1,
            await V070VariantTestSupport.PendingSubscriptionCountAsync(
                _factory, merchant.TenantId, productId, a.Id));
        using (var subscribe = await V070VariantTestSupport.SubscribeBackInStockAsync(
            waiterProduct, merchant.Slug, productId, variantId: null).ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
        }

        // Restocking B (nobody waits on B itself) is an aggregate restock: the product waiter fires, A's does not.
        await CancelAsync(orderB);
        Assert.Equal(
            1,
            await V070VariantTestSupport.PendingSubscriptionCountAsync(
                _factory, merchant.TenantId, productId, a.Id));
        Assert.Equal(
            0,
            await V070VariantTestSupport.PendingSubscriptionCountAsync(
                _factory, merchant.TenantId, productId, variantId: null));

        // Restocking A now fires A's variant waiter exactly once.
        await CancelAsync(orderA);
        Assert.Equal(
            0,
            await V070VariantTestSupport.PendingSubscriptionCountAsync(
                _factory, merchant.TenantId, productId, a.Id));
    }

    [PostgresFact]
    public async Task AggregateCrossingOnly_ProducesProductAlertWithoutVariantLabel()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930313);
        await V070VariantTestSupport.SetLowStockThresholdAsync(_factory, merchant.TenantId, threshold: 3);
        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "آستانه تجمیعی", stock: 90, price: 100m);
        // Each variant already sits at/below the threshold, so no variant machine can fire; only the
        // aggregate (4 -> 3) crosses.
        var c = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 100m, stock: 2);
        await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 100m, stock: 2);

        using var buyer = await V070VariantTestSupport.CreateCustomerAsync(_factory, 930415);
        var addressId = await CustomerAddressTestData.CreateAsync(buyer, merchant.Slug);
        var (status, _) = await V070VariantTestSupport.PlaceOrderAsync(
            buyer, merchant.Slug, productId, quantity: 1, variantId: c.Id, addressId).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Created, status);

        var low = Assert.Single(await AlertsAsync(merchant, OutboxEventTypes.LowStockAlert, productId));
        Assert.False(low.TryGetProperty("variantLabel", out _), "product-level alert must omit variantLabel");
        Assert.Equal(3, low.GetProperty("stock").GetInt32());
    }

    // ---------------------------------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------------------------------

    private async Task<IReadOnlyList<JsonElement>> AlertsAsync(
        MerchantTestClient merchant, string type, Guid productId)
    {
        var payloads = await V070VariantTestSupport.OutboxPayloadsAsync(
            _factory, merchant.TenantId, type).ConfigureAwait(false);
        return payloads
            .Where(p => p.GetProperty("productId").GetGuid() == productId)
            .ToList();
    }

    private static async Task BulkAsync(MerchantTestClient merchant, Guid productId, string mode, decimal? value)
    {
        using var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products/discount", UriKind.Relative),
            new { productIds = new[] { productId }, mode, value }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    private static async Task AssertProductPrice(
        MerchantTestClient merchant,
        Guid productId,
        decimal expectedPrice,
        decimal? expectedBase)
    {
        var product = await merchant.Client.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative),
            V070VariantTestSupport.Json).ConfigureAwait(false);
        Assert.Equal(expectedPrice, product.GetProperty("price").GetDecimal());
        Assert.Equal(
            expectedBase,
            product.TryGetProperty("discountBasePrice", out var baseElement) && baseElement.ValueKind != JsonValueKind.Null
                ? baseElement.GetDecimal()
                : null);
    }

    private static async Task AssertVariantInheritsPrice(
        CrmApiFactory factory,
        MerchantTestClient merchant,
        Guid productId,
        Guid variantId,
        decimal expectedEffectivePrice)
    {
        var list = await merchant.Client.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/merchant/products/{productId}/variants", UriKind.Relative),
            V070VariantTestSupport.Json).ConfigureAwait(false);
        var row = list.EnumerateArray().Single(v => v.GetProperty("id").GetGuid() == variantId);
        Assert.False(row.TryGetProperty("price", out var serializedPrice) && serializedPrice.ValueKind != JsonValueKind.Null);
        Assert.True(row.GetProperty("inheritsBasePrice").GetBoolean());
        Assert.Equal(expectedEffectivePrice, row.GetProperty("effectivePrice").GetDecimal());

        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var persistedVariant = await db.ProductVariants.AsNoTracking().SingleAsync(v => v.Id == variantId);
        Assert.Null(persistedVariant.Price);
        Assert.Null(persistedVariant.DiscountBasePrice);
    }

    private static async Task AssertVariantPrices(
        MerchantTestClient merchant, Guid productId, Guid variantId, decimal expectedPrice, decimal? expectedBase)
    {
        var list = await merchant.Client.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/merchant/products/{productId}/variants", UriKind.Relative),
            V070VariantTestSupport.Json).ConfigureAwait(false);
        var row = list.EnumerateArray().Single(v => v.GetProperty("id").GetGuid() == variantId);
        Assert.Equal(expectedPrice, row.GetProperty("price").GetDecimal());
        if (expectedBase is { } expected)
        {
            Assert.Equal(expected, row.GetProperty("discountBasePrice").GetDecimal());
        }
        else
        {
            // A cleared base serializes as absent-or-null on the merchant DTO; either is "no base".
            Assert.False(
                row.TryGetProperty("discountBasePrice", out var baseElement)
                && baseElement.ValueKind != JsonValueKind.Null);
        }
    }

    private static async Task<Guid> CreateProductWithSkuAsync(MerchantTestClient merchant, string sku)
    {
        using var response = await CreateProductRawAsync(merchant, sku).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>(V070VariantTestSupport.Json)
            .ConfigureAwait(false);
        return body.GetProperty("id").GetGuid();
    }

    private static async Task<HttpResponseMessage> CreateProductRawAsync(MerchantTestClient merchant, string sku)
    {
        var categorySlug = $"cat-{Guid.NewGuid():N}"[..16];
        using var category = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = categorySlug, slug = categorySlug, isActive = true }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Created, category.StatusCode);
        var categoryBody = await category.Content.ReadFromJsonAsync<JsonElement>(V070VariantTestSupport.Json)
            .ConfigureAwait(false);
        return await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new
            {
                categoryId = categoryBody.GetProperty("id").GetGuid(),
                name = $"sku-{sku}",
                price = 100m,
                stock = 5,
                sku,
                isActive = true,
            }).ConfigureAwait(false);
    }
}
