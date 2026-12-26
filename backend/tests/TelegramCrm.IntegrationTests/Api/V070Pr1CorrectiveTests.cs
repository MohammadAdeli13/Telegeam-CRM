using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using TelegramCrm.Application.Telegram;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// PR-1 corrective slice (qasec REJECT F1–F4) against real PostgreSQL through the public HTTP surface:
/// every merchant variant stock write runs the lifecycle machine (ledger row, LowStockTransition,
/// variant-scoped alerts/back-in-stock); money bulk operations report affectedVariantCount;
/// product reads/updates carry the derived effective price/stock for variant products only; and a
/// pending back-in-stock subscription refuses the variant delete with 409 variant_in_use.
/// </summary>
public sealed class V070Pr1CorrectiveTests : IClassFixture<CrmApiFactory>
{
    private readonly CrmApiFactory _factory;

    public V070Pr1CorrectiveTests(CrmApiFactory factory) => _factory = factory;

    // ---------------------------------------------------------------------------------------------
    // F1 — merchant variant stock writes go through the lifecycle machine
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task VariantCreateUpdate_AndStockAdjust_FireLedgerLifecycleAlertsAndBackInStock()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930501);
        await V070VariantTestSupport.SetLowStockThresholdAsync(_factory, merchant.TenantId, threshold: 3);
        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "گردش موجودی گونه", stock: 50, price: 100m);

        // CREATE with stock 10: opening ManualAdjustment ledger row; 0 -> 10 only re-arms thresholds.
        var variant = await V070VariantTestSupport.CreateVariantAsync(
            merchant, productId, price: 100m, stock: 10);
        var ledger = await V070VariantTestSupport.VariantLedgerAsync(_factory, merchant.TenantId, variant.Id);
        var opening = Assert.Single(ledger);
        Assert.Equal("ManualAdjustment", opening.Source);
        Assert.Equal(10, opening.Delta);
        Assert.Equal(10, opening.StockAfter);
        Assert.Empty(await AlertsAsync(merchant, OutboxEventTypes.LowStockAlert, productId));

        // UPDATE 10 -> 2 crosses the variant low line: ledger row + one labelled low alert.
        using (var patch = await V070VariantTestSupport.PatchVariantRawAsync(
            merchant, productId, variant.Id, new { price = 100m, stock = 2 }).ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.OK, patch.StatusCode);
        }

        ledger = await V070VariantTestSupport.VariantLedgerAsync(_factory, merchant.TenantId, variant.Id);
        Assert.Equal(2, ledger.Count);
        Assert.Equal(-8, ledger[1].Delta);
        Assert.Equal(2, ledger[1].StockAfter);
        Assert.Equal("ManualAdjustment", ledger[1].Source);

        var low = Assert.Single(await AlertsAsync(merchant, OutboxEventTypes.LowStockAlert, productId));
        Assert.Equal(variant.Label, low.GetProperty("variantLabel").GetString());
        Assert.Equal(2, low.GetProperty("stock").GetInt32());

        // UPDATE with identical stock: no ledger row, no second alert (the machine's own no-op).
        using (var patch = await V070VariantTestSupport.PatchVariantRawAsync(
            merchant, productId, variant.Id, new { price = 100m, stock = 2 }).ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.OK, patch.StatusCode);
        }

        Assert.Equal(2, (await V070VariantTestSupport.VariantLedgerAsync(_factory, merchant.TenantId, variant.Id)).Count);
        Assert.Single(await AlertsAsync(merchant, OutboxEventTypes.LowStockAlert, productId));

        // UPDATE 2 -> 0: ledger row + labelled out-of-stock alert.
        using (var patch = await V070VariantTestSupport.PatchVariantRawAsync(
            merchant, productId, variant.Id, new { price = 100m, stock = 0 }).ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.OK, patch.StatusCode);
        }

        var oos = Assert.Single(await AlertsAsync(merchant, OutboxEventTypes.OutOfStockAlert, productId));
        Assert.Equal(variant.Label, oos.GetProperty("variantLabel").GetString());
        Assert.Equal(0, oos.GetProperty("stock").GetInt32());

        // A customer waits on this variant; the tenant-scoped stock-adjust endpoint restocks it.
        using var customer = await V070VariantTestSupport.CreateCustomerAsync(_factory, 930601);
        using (var subscribe = await V070VariantTestSupport.SubscribeBackInStockAsync(
            customer, merchant.Slug, productId, variant.Id).ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
        }

        using var adjust = await merchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants/{variant.Id}/stock-adjust", UriKind.Relative),
            new { delta = 5, reason = "restock" }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, adjust.StatusCode);
        var adjusted = await adjust.Content.ReadFromJsonAsync<JsonElement>(V070VariantTestSupport.Json)
            .ConfigureAwait(false);
        Assert.Equal(variant.Id, adjusted.GetProperty("id").GetGuid());
        Assert.Equal(5, adjusted.GetProperty("stock").GetInt32());

        ledger = await V070VariantTestSupport.VariantLedgerAsync(_factory, merchant.TenantId, variant.Id);
        Assert.Contains(ledger, r => r.Delta == 5 && r.StockAfter == 5 && r.Source == "ManualAdjustment");
        Assert.Equal(
            0,
            await V070VariantTestSupport.PendingSubscriptionCountAsync(
                _factory, merchant.TenantId, productId, variant.Id));
        var backInStock = await AlertsAsync(merchant, OutboxEventTypes.BackInStockAvailable, productId);
        Assert.Contains(
            backInStock,
            p => p.TryGetProperty("variantLabel", out var label) && label.GetString() == variant.Label);

        // The product-level adjust stays 422 variant_stock_managed and the base stock never moves.
        using var productAdjust = await merchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/stock-adjust", UriKind.Relative),
            new { delta = 1 }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, productAdjust.StatusCode);
        Assert.Equal(
            "variant_stock_managed",
            (await V040TestSupport.ReadJsonAsync(productAdjust)).GetProperty("code").GetString());
        Assert.Equal(50, await V040TestSupport.StockOfAsync(merchant, productId));

        // Splits: negative result is 409 insufficient_stock; unknown/foreign variant is 404.
        using var tooFar = await merchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants/{variant.Id}/stock-adjust", UriKind.Relative),
            new { delta = -99 }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Conflict, tooFar.StatusCode);
        Assert.Equal(
            "insufficient_stock",
            (await V040TestSupport.ReadJsonAsync(tooFar)).GetProperty("code").GetString());

        using var unknown = await merchant.Client.PostAsJsonAsync(
            new Uri(
                $"/api/v1/merchant/products/{productId}/variants/{Guid.NewGuid()}/stock-adjust", UriKind.Relative),
            new { delta = 1 }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.NotFound, unknown.StatusCode);
        Assert.Equal(
            "variant_not_found",
            (await V040TestSupport.ReadJsonAsync(unknown)).GetProperty("code").GetString());

        var otherMerchant = await MerchantTestClient.CreateAsync(_factory, 930506);
        using var foreign = await otherMerchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants/{variant.Id}/stock-adjust", UriKind.Relative),
            new { delta = 1 }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.NotFound, foreign.StatusCode);
    }

    // ---------------------------------------------------------------------------------------------
    // F2 — affectedVariantCount on both money bulk operations
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task CurrencyChange_ReportsAffectedVariantCount_VariantMixedAndPlain()
    {
        // Mixed shop: one variant product (2 rows) + one plain product → 2.
        var mixed = await MerchantTestClient.CreateAsync(_factory, 930502);
        var variantProduct = await V040TestSupport.SeedProductAsync(
            _factory, mixed.TenantId, "ارز ترکیبی", stock: 10, price: 1000m);
        await V070VariantTestSupport.CreateVariantAsync(mixed, variantProduct, price: 100m, stock: 1);
        await V070VariantTestSupport.CreateVariantAsync(mixed, variantProduct, price: 200m, stock: 1);
        await V040TestSupport.SeedProductAsync(_factory, mixed.TenantId, "ساده ترکیبی", stock: 10, price: 1000m);

        using var change = await mixed.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/shop/change-currency", UriKind.Relative),
            new { fromCurrency = "IRR", targetCurrency = "IRT", mode = "AutoFixedRatio" })
            .ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, change.StatusCode);
        var body = await V040TestSupport.ReadJsonAsync(change);
        Assert.Equal(2, body.GetProperty("affectedVariantCount").GetInt32());

        // Plain-only shop → 0.
        var plain = await MerchantTestClient.CreateAsync(_factory, 930503);
        await V040TestSupport.SeedProductAsync(_factory, plain.TenantId, "فقط ساده", stock: 10, price: 1000m);

        using var plainChange = await plain.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/shop/change-currency", UriKind.Relative),
            new { fromCurrency = "IRR", targetCurrency = "IRT", mode = "AutoFixedRatio" })
            .ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, plainChange.StatusCode);
        var plainBody = await V040TestSupport.ReadJsonAsync(plainChange);
        Assert.Equal(0, plainBody.GetProperty("affectedVariantCount").GetInt32());
    }

    [PostgresFact]
    public async Task BulkDiscount_ReportsAffectedVariantCount_VariantMixedAndPlain()
    {
        // Mixed batch: variant product (2 rows) + plain product → 2.
        var mixed = await MerchantTestClient.CreateAsync(_factory, 930504);
        var variantProduct = await V040TestSupport.SeedProductAsync(
            _factory, mixed.TenantId, "تخفیف ترکیبی", stock: 10, price: 1000m);
        await V070VariantTestSupport.CreateVariantAsync(mixed, variantProduct, price: 1000m, stock: 1);
        await V070VariantTestSupport.CreateVariantAsync(mixed, variantProduct, price: 2000m, stock: 1);
        var plainProduct = await V040TestSupport.SeedProductAsync(
            _factory, mixed.TenantId, "تخفیف ساده", stock: 10, price: 1000m);

        using var apply = await mixed.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products/discount", UriKind.Relative),
            new
            {
                productIds = new[] { variantProduct, plainProduct },
                mode = "percent",
                value = 10m,
            }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, apply.StatusCode);
        var body = await V040TestSupport.ReadJsonAsync(apply);
        Assert.Equal(2, body.GetProperty("affectedVariantCount").GetInt32());

        // Variant-less batch → 0.
        var plain = await MerchantTestClient.CreateAsync(_factory, 930505);
        var onlyPlain = await V040TestSupport.SeedProductAsync(
            _factory, plain.TenantId, "فقط تخفیف ساده", stock: 10, price: 1000m);

        using var plainApply = await plain.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products/discount", UriKind.Relative),
            new
            {
                productIds = new[] { onlyPlain },
                mode = "percent",
                value = 10m,
            }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, plainApply.StatusCode);
        var plainBody = await V040TestSupport.ReadJsonAsync(plainApply);
        Assert.Equal(0, plainBody.GetProperty("affectedVariantCount").GetInt32());
    }

    // ---------------------------------------------------------------------------------------------
    // F3 — effectivePrice/effectiveStock on the merchant product DTO
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task ProductUpdate_CarriesEffectivePriceAndStock_OnlyForVariantProducts()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930507);
        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "قیمت موثر", stock: 50, price: 9999m);
        var cheap = await V070VariantTestSupport.CreateVariantAsync(
            merchant, productId, price: 800m, stock: 3);
        await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 1000m, stock: 4);

        using var update = await merchant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative),
            new { name = "قیمت موثر ویرایش‌شده", globalCategoryId = TestLeaves.Other }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, update.StatusCode);
        var body = await V040TestSupport.ReadJsonAsync(update);
        Assert.Equal(800m, body.GetProperty("effectivePrice").GetDecimal());
        Assert.Equal(7, body.GetProperty("effectiveStock").GetInt32());

        // The base row is untouched: display values are derived, never written back.
        Assert.Equal(9999m, body.GetProperty("price").GetDecimal());
        Assert.Equal(50, body.GetProperty("stock").GetInt32());

        // Deactivating the cheapest variant moves the minimum to the remaining active variant.
        using (var deactivate = await merchant.Client.PostAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants/{cheap.Id}/deactivate", UriKind.Relative),
            content: null).ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.OK, deactivate.StatusCode);
        }

        using var update2 = await merchant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative),
            new { name = "قیمت موثر ویرایش‌شده ۲", globalCategoryId = TestLeaves.Other }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, update2.StatusCode);
        var body2 = await V040TestSupport.ReadJsonAsync(update2);
        Assert.Equal(1000m, body2.GetProperty("effectivePrice").GetDecimal());
        Assert.Equal(4, body2.GetProperty("effectiveStock").GetInt32());

        // A plain product omits both fields entirely (byte-identical to v0.6.x).
        var plainId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "ساده بدون گونه", stock: 5, price: 100m);
        using var plainUpdate = await merchant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{plainId}", UriKind.Relative),
            new { name = "ساده ویرایش‌شده", globalCategoryId = TestLeaves.Other }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, plainUpdate.StatusCode);
        var plainBody = await V040TestSupport.ReadJsonAsync(plainUpdate);
        Assert.False(plainBody.TryGetProperty("effectivePrice", out _));
        Assert.False(plainBody.TryGetProperty("effectiveStock", out _));
    }

    // ---------------------------------------------------------------------------------------------
    // F4 — back-in-stock subscription is a variant_in_use delete guard
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task VariantDelete_WithPendingBackInStockSubscription_IsRefused409_UntilUnsubscribed()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930508);
        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "حذف با مشترک", stock: 0, price: 100m);
        var variant = await V070VariantTestSupport.CreateVariantAsync(
            merchant, productId, price: 100m, stock: 0);
        // A second active variant stays behind, so the last-active guard never masks the in-use guard.
        await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 100m, stock: 1);

        using var customer = await V070VariantTestSupport.CreateCustomerAsync(_factory, 930602);
        using (var subscribe = await V070VariantTestSupport.SubscribeBackInStockAsync(
            customer, merchant.Slug, productId, variant.Id).ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.OK, subscribe.StatusCode);
        }

        using var refused = await merchant.Client.DeleteAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants/{variant.Id}", UriKind.Relative))
            .ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        Assert.Equal(
            "variant_in_use",
            (await V040TestSupport.ReadJsonAsync(refused)).GetProperty("code").GetString());

        // The variant survives the refused delete.
        using var list = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants", UriKind.Relative)).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, list.StatusCode);
        var variants = await V040TestSupport.ReadJsonAsync(list);
        Assert.Contains(variants.EnumerateArray(), v => v.GetProperty("id").GetGuid() == variant.Id);

        // Unsubscribing (variant-scoped) releases the guard; the delete then succeeds.
        using (var unsubscribe = await customer.DeleteAsync(
            new Uri(
                $"/api/v1/storefront/{merchant.Slug}/products/{productId}/back-in-stock?variantId={variant.Id}",
                UriKind.Relative)).ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.NoContent, unsubscribe.StatusCode);
        }

        Assert.Equal(
            0,
            await V070VariantTestSupport.PendingSubscriptionCountAsync(
                _factory, merchant.TenantId, productId, variant.Id));

        using var deleted = await merchant.Client.DeleteAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants/{variant.Id}", UriKind.Relative))
            .ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.NoContent, deleted.StatusCode);
    }

    // ---------------------------------------------------------------------------------------------
    // L1 (PR-1 residual, qasec note 3) — the variant stock bracket is the write's own post-image
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task VariantStockAdjust_ConcurrentIncrements_ChainTheLedgerBracketWithoutOverlapOrGap()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 930509);
        var productId = await V040TestSupport.SeedProductAsync(
            _factory, merchant.TenantId, "براکت اتمیک موجودی", stock: 50, price: 100m);

        // Opening stock 0 owes no ledger row (0 → 0), so the concurrent moves below are the only rows
        // this variant ever has and the chain cannot borrow an opening entry.
        var variant = await V070VariantTestSupport.CreateVariantAsync(
            merchant, productId, price: 100m, stock: 0);
        Assert.Empty(await V070VariantTestSupport.VariantLedgerAsync(_factory, merchant.TenantId, variant.Id));

        var adjustUri = new Uri(
            $"/api/v1/merchant/products/{productId}/variants/{variant.Id}/stock-adjust", UriKind.Relative);

        // Two increments of the same variant, in flight together, each served by its own DbContext and
        // connection: the `UPDATE … RETURNING` bracket must not be disturbed by the sibling commit.
        var inFlight = new[]
        {
            merchant.Client.PostAsJsonAsync(adjustUri, new { delta = 5, reason = "restock-a" }),
            merchant.Client.PostAsJsonAsync(adjustUri, new { delta = 5, reason = "restock-b" }),
        };
        var responses = await Task.WhenAll(inFlight).ConfigureAwait(false);

        try
        {
            foreach (var response in responses)
            {
                var text = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
                Assert.True(
                    response.StatusCode == HttpStatusCode.OK,
                    $"Concurrent stock adjust failed ({(int)response.StatusCode}): {text}");
            }
        }
        finally
        {
            foreach (var response in responses)
            {
                response.Dispose();
            }
        }

        Assert.Equal(10, await V070VariantTestSupport.VariantStockAsync(_factory, merchant.TenantId, variant.Id));
        Assert.Equal(50, await V040TestSupport.StockOfAsync(merchant, productId));

        var ledger = await V070VariantTestSupport.VariantLedgerAsync(_factory, merchant.TenantId, variant.Id);
        Assert.Equal(2, ledger.Count);
        Assert.All(ledger, row => Assert.Equal(5, row.Delta));

        // The implied (before, after) pairs are exactly (0→5) and (5→10): contiguous, no overlap and no
        // gap, whichever order the two transactions committed in.
        var brackets = ledger
            .Select(row => (Before: row.StockAfter - row.Delta, After: row.StockAfter))
            .OrderBy(bracket => bracket.After)
            .ToList();
        Assert.Equal(2, brackets.Count);
        Assert.Equal((0, 5), brackets[0]);
        Assert.Equal((5, 10), brackets[1]);

        // A rejected move matches no row: no stock change and no ledger row.
        using (var rejected = await merchant.Client.PostAsJsonAsync(adjustUri, new { delta = -99 })
            .ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.Conflict, rejected.StatusCode);
            Assert.Equal(
                "insufficient_stock",
                (await V040TestSupport.ReadJsonAsync(rejected)).GetProperty("code").GetString());
        }

        Assert.Equal(10, await V070VariantTestSupport.VariantStockAsync(_factory, merchant.TenantId, variant.Id));
        Assert.Equal(2, (await V070VariantTestSupport.VariantLedgerAsync(_factory, merchant.TenantId, variant.Id)).Count);

        // An out-of-scope variant is a 404 and likewise writes nothing to the ledger.
        var otherMerchant = await MerchantTestClient.CreateAsync(_factory, 930513);
        using var foreign = await otherMerchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants/{variant.Id}/stock-adjust", UriKind.Relative),
            new { delta = 1 }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.NotFound, foreign.StatusCode);
        Assert.Equal(2, (await V070VariantTestSupport.VariantLedgerAsync(_factory, merchant.TenantId, variant.Id)).Count);
    }

    // ---------------------------------------------------------------------------------------------
    // L2 (PR-1 residual) — affectedVariantCount on the currency PREVIEW, identical to the apply
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task CurrencyPreview_ReportsAffectedVariantCount_MatchingTheApplyResult()
    {
        // (a) variant-only shop: three variant rows on one product.
        var variantsOnly = await MerchantTestClient.CreateAsync(_factory, 930510);
        var onlyVariantProduct = await V040TestSupport.SeedProductAsync(
            _factory, variantsOnly.TenantId, "پیش‌نمایش فقط گونه", stock: 10, price: 1000m);
        for (var index = 0; index < 3; index++)
        {
            await V070VariantTestSupport.CreateVariantAsync(
                variantsOnly, onlyVariantProduct, price: 100m + index, stock: 1);
        }

        await AssertPreviewCountMatchesApplyAsync(variantsOnly, expected: 3);

        // (b) variant-less shop: 0.
        var plain = await MerchantTestClient.CreateAsync(_factory, 930511);
        await V040TestSupport.SeedProductAsync(_factory, plain.TenantId, "پیش‌نمایش فقط ساده", stock: 10, price: 1000m);
        await AssertPreviewCountMatchesApplyAsync(plain, expected: 0);

        // (c) mixed set: two variant rows plus one variant-less product.
        var mixed = await MerchantTestClient.CreateAsync(_factory, 930512);
        var mixedVariantProduct = await V040TestSupport.SeedProductAsync(
            _factory, mixed.TenantId, "پیش‌نمایش ترکیبی", stock: 10, price: 1000m);
        await V070VariantTestSupport.CreateVariantAsync(mixed, mixedVariantProduct, price: 100m, stock: 1);
        await V070VariantTestSupport.CreateVariantAsync(mixed, mixedVariantProduct, price: 200m, stock: 1);
        await V040TestSupport.SeedProductAsync(_factory, mixed.TenantId, "ساده ترکیبی پیش‌نمایش", stock: 10, price: 1000m);
        await AssertPreviewCountMatchesApplyAsync(mixed, expected: 2);
    }

    private static async Task AssertPreviewCountMatchesApplyAsync(MerchantTestClient merchant, int expected)
    {
        using var preview = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/shop/currency-change-preview", UriKind.Relative),
            new { targetCurrency = "IRT", mode = "AutoFixedRatio" }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, preview.StatusCode);
        var previewBody = await V040TestSupport.ReadJsonAsync(preview);
        Assert.Equal(expected, previewBody.GetProperty("affectedVariantCount").GetInt32());

        using var apply = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/shop/change-currency", UriKind.Relative),
            new { fromCurrency = "IRR", targetCurrency = "IRT", mode = "AutoFixedRatio" }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, apply.StatusCode);
        var applyBody = await V040TestSupport.ReadJsonAsync(apply);
        Assert.Equal(expected, applyBody.GetProperty("affectedVariantCount").GetInt32());

        // The preview is not an estimate: both surfaces report the same integer from the same Compute().
        Assert.Equal(
            applyBody.GetProperty("affectedVariantCount").GetInt32(),
            previewBody.GetProperty("affectedVariantCount").GetInt32());
    }

    private async Task<List<JsonElement>> AlertsAsync(MerchantTestClient merchant, string eventType, Guid productId)
    {
        var payloads = await V070VariantTestSupport.OutboxPayloadsAsync(_factory, merchant.TenantId, eventType)
            .ConfigureAwait(false);
        return payloads
            .Where(p => p.TryGetProperty("productId", out var id) && id.GetGuid() == productId)
            .ToList();
    }
}
