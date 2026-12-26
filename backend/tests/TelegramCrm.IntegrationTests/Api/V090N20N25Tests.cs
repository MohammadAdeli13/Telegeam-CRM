using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.9.0 N20–N25: axis 1–5 contract edges.
///
/// - N20: Digital × Variant isolation — (ProductId, VariantId) isolation with zero fallback.
/// - N21: 422 stock_managed_by_code_pool on PATCH .../variants/{variantId}/stock-adjust.
/// - N22: 409 variant_in_use when a variant is referenced only by config, only by codes, or only by an
///   OrderDigitalDelivery; 19/20 seat concurrent renew-vs-accept race under FOR UPDATE (one 200, one 409).
/// - N23: Price = null inheritance + currency change on variants.
/// - N24: variants/bulk atomic rollback — one bad variant rolls back the whole transaction.
/// - N25: invitation 24h lock, 403 staff_access_expired on switch-tenant + shop list, 20-seat cap FOR UPDATE;
///   raw order-detail JSON carries variantSku to the merchant only, never to the customer projection.
/// </summary>
public sealed class V090N20N25Tests : IClassFixture<CrmApiFactory>
{
    private static readonly string[] _ordersReadOnly = ["orders.read"];
    private static readonly string[] _pcodes = ["P-CODE-1", "P-CODE-2", "P-CODE-3"];
    private static readonly string[] _vcodes = ["V-CODE-1", "V-CODE-2"];
    private static readonly string[] _variantPoolCodes = ["VARIANT-POOL-1", "VARIANT-POOL-2"];
    private static readonly string[] _variantBCodes = ["VB-CODE-1"];

    public V090N20N25Tests(CrmApiFactory factory)
    {
    }

    // ---------------------------------------------------------------------------------------------
    // N20 — Axis 1: (ProductId, VariantId) isolation, zero fallback between variant and product-level
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task N20_DigitalVariant_Isolation_ZeroFallback_BetweenVariantAndProductLevel()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 920001);

        // Product-level digital config only (no variant).
        var productId = await V060DigitalTestSupport.CreateProductAsync(merchant, "دیجیتال سطح محصول", 100m, stock: 10);
        using var enableProductLevel = await merchant.Client.PutAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-delivery", UriKind.Relative),
            new { enabled = true, deliveryType = "CodePool", syncStockWithCodePool = false }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, enableProductLevel.StatusCode);

        // Add codes to the product-level pool.
        using var addProductCodes = await merchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-codes", UriKind.Relative),
            new { codes = _pcodes }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, addProductCodes.StatusCode);

        // Variant with its own digital config (variantId as query parameter).
        var createdVariant = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 90m, stock: 5);
        var variantId = createdVariant.Id;
        using var enableVariantLevel = await merchant.Client.PutAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-delivery?variantId={variantId}", UriKind.Relative),
            new { enabled = true, deliveryType = "CodePool", syncStockWithCodePool = false }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, enableVariantLevel.StatusCode);

        using var addVariantCodes = await merchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-codes?variantId={variantId}", UriKind.Relative),
            new { codes = _vcodes }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, addVariantCodes.StatusCode);

        // A second variant owns an independent config and pool; neither variant may read the other's codes.
        var variantB = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 80m, stock: 5);
        using var enableVariantB = await merchant.Client.PutAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-delivery?variantId={variantB.Id}", UriKind.Relative),
            new { enabled = true, deliveryType = "CodePool", syncStockWithCodePool = false }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, enableVariantB.StatusCode);
        using var addVariantBCodes = await merchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-codes?variantId={variantB.Id}", UriKind.Relative),
            new { codes = _variantBCodes }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, addVariantBCodes.StatusCode);

        // List variant A codes — must see only V-codes.
        using var listVariant = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-codes?variantId={variantId}&reveal=true", UriKind.Relative)).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, listVariant.StatusCode);
        var variantPage = await listVariant.Content.ReadFromJsonAsync<V060DigitalTestSupport.CodePageDto>();
        Assert.Equal(2, variantPage!.Items.Count);
        Assert.Equal(_vcodes.Order(StringComparer.Ordinal), variantPage.Items.Select(c => c.Value).Order(StringComparer.Ordinal));

        using var listVariantB = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-codes?variantId={variantB.Id}&reveal=true", UriKind.Relative)).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, listVariantB.StatusCode);
        var variantBPage = await listVariantB.Content.ReadFromJsonAsync<V060DigitalTestSupport.CodePageDto>();
        Assert.Equal(_variantBCodes, variantBPage!.Items.Select(c => c.Value));

        // List product codes — must see only P-codes, never either variant pool.
        using var listProduct = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-codes?reveal=true", UriKind.Relative)).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, listProduct.StatusCode);
        var productPage = await listProduct.Content.ReadFromJsonAsync<V060DigitalTestSupport.CodePageDto>();
        Assert.Equal(3, productPage!.Items.Count);
        Assert.Equal(_pcodes.Order(StringComparer.Ordinal), productPage.Items.Select(c => c.Value).Order(StringComparer.Ordinal));

        using var getProductConfig = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-delivery", UriKind.Relative)).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, getProductConfig.StatusCode);
        using var getVariantAConfig = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-delivery?variantId={variantId}", UriKind.Relative)).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, getVariantAConfig.StatusCode);
        using var getVariantBConfig = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-delivery?variantId={variantB.Id}", UriKind.Relative)).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, getVariantBConfig.StatusCode);
        var productConfig = await getProductConfig.Content.ReadFromJsonAsync<V060DigitalTestSupport.DigitalConfigDto>();
        var variantAConfig = await getVariantAConfig.Content.ReadFromJsonAsync<V060DigitalTestSupport.DigitalConfigDto>();
        var variantBConfig = await getVariantBConfig.Content.ReadFromJsonAsync<V060DigitalTestSupport.DigitalConfigDto>();
        Assert.True(productConfig!.Enabled);
        Assert.True(variantAConfig!.Enabled);
        Assert.True(variantBConfig!.Enabled);
        Assert.Equal(3, productConfig.FreeCodeCount);
        Assert.Equal(2, variantAConfig.FreeCodeCount);
        Assert.Equal(1, variantBConfig.FreeCodeCount);
    }

    // ---------------------------------------------------------------------------------------------
    // N21 — Axis 1: variant code-pool writes atomically sync variant stock, ledger and channel revision
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task DigitalCodePool_VariantAddDelete_SyncsOnlyVariantStockAndLedger()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 920012);
        var productId = await V060DigitalTestSupport.CreateProductAsync(merchant, "تنوع کدپول", 100m, stock: 7);
        var variant = await V070VariantTestSupport.CreateVariantAsync(
            merchant, productId, price: 90m, stock: 0, label: "Code pool variant");

        using (var enable = await merchant.Client.PutAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-delivery?variantId={variant.Id}", UriKind.Relative),
            new { enabled = true, deliveryType = "CodePool", syncStockWithCodePool = true }).ConfigureAwait(false))
        {
            Assert.Equal(HttpStatusCode.OK, enable.StatusCode);
        }

        long revisionBeforeAdd;
        using (var beforeScope = factory.Services.CreateScope())
        {
            beforeScope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
            var beforeDb = beforeScope.ServiceProvider.GetRequiredService<CrmDbContext>();
            revisionBeforeAdd = await beforeDb.Products.IgnoreQueryFilters()
                .Where(p => p.Id == productId)
                .Select(p => p.ChannelRevision)
                .SingleAsync();
        }

        using var add = await merchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-codes?variantId={variant.Id}", UriKind.Relative),
            new { codes = _variantPoolCodes }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, add.StatusCode);

        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var product = await db.Products.IgnoreQueryFilters().SingleAsync(p => p.Id == productId);
        var storedVariant = await db.ProductVariants.IgnoreQueryFilters().SingleAsync(v => v.Id == variant.Id);
        Assert.Equal(7, product.Stock);
        Assert.Equal(2, storedVariant.Stock);
        var revisionAfterAdd = product.ChannelRevision;
        Assert.True(revisionAfterAdd > revisionBeforeAdd);

        var movements = await db.StockMovements.IgnoreQueryFilters()
            .Where(m => m.ProductId == productId && m.Source == StockMovementSource.DigitalCodeAdded)
            .ToListAsync();
        Assert.Equal(2, movements.Count);
        Assert.All(movements, movement =>
        {
            Assert.Equal(1, movement.Delta);
            Assert.Equal(variant.Id, movement.VariantId);
        });

        using var stockHistory = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/products/{productId}/stock-history", UriKind.Relative)).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, stockHistory.StatusCode);
        var stockHistoryJson = await stockHistory.Content.ReadAsStringAsync().ConfigureAwait(false);
        using var stockHistoryDoc = JsonDocument.Parse(stockHistoryJson);
        var addedHistory = stockHistoryDoc.RootElement.GetProperty("items").EnumerateArray()
            .Where(item => item.GetProperty("source").GetString() == "DigitalCodeAdded")
            .ToList();
        Assert.Equal(2, addedHistory.Count);
        Assert.All(addedHistory, item =>
        {
            Assert.Equal(variant.Id, item.GetProperty("variantId").GetGuid());
            Assert.Equal("Code pool variant", item.GetProperty("variantLabel").GetString());
        });

        var codeId = await db.ProductDigitalCodes.IgnoreQueryFilters()
            .Where(code => code.ProductId == productId && code.VariantId == variant.Id)
            .Select(code => code.Id)
            .FirstAsync();
        using var delete = await merchant.Client.DeleteAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-codes/{codeId}?variantId={variant.Id}", UriKind.Relative))
            .ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.NoContent, delete.StatusCode);

        await db.Entry(product).ReloadAsync();
        await db.Entry(storedVariant).ReloadAsync();
        Assert.Equal(7, product.Stock);
        Assert.Equal(1, storedVariant.Stock);
        Assert.True(product.ChannelRevision > revisionAfterAdd);
        var removed = await db.StockMovements.IgnoreQueryFilters()
            .SingleAsync(m => m.ProductId == productId && m.Source == StockMovementSource.DigitalCodeRemoved);
        Assert.Equal(-1, removed.Delta);
        Assert.Equal(variant.Id, removed.VariantId);
    }

    // ---------------------------------------------------------------------------------------------
    // N22 — Axis 1: 422 stock_managed_by_code_pool on POST .../variants/{variantId}/stock-adjust
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task N21_StockAdjust_422_StockManagedByCodePool_WhenSyncStockWithCodePoolTrue()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 920002);
        var productId = await V060DigitalTestSupport.CreateProductAsync(merchant, "کدپول استوک", 100m, stock: 10);
        var createdVariant = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 90m, stock: 5);
        var variantId = createdVariant.Id;

        // Enable digital delivery with SyncStockWithCodePool = true on the variant.
        using var enable = await merchant.Client.PutAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-delivery?variantId={variantId}", UriKind.Relative),
            new { enabled = true, deliveryType = "CodePool", syncStockWithCodePool = true }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, enable.StatusCode);

        // stock-adjust on a variant with SyncStockWithCodePool == true must return 422 stock_managed_by_code_pool.
        using var adjust = await merchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants/{variantId}/stock-adjust", UriKind.Relative),
            new { delta = 10, reason = "کاهش استوک" }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, adjust.StatusCode);
        var body = await adjust.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("stock_managed_by_code_pool", body.GetProperty("code").GetString());
    }

    // ---------------------------------------------------------------------------------------------
    // N22 — Axis 1/5: 409 variant_in_use when deleting a variant that has digital config/codes/delivery
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task N22_DeleteVariant_409_VariantInUse_WhenDigitalConfigExists()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 920003);
        var productId = await V060DigitalTestSupport.CreateProductAsync(merchant, "دار تنوع", 100m, stock: 10);
        var createdVariant = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 90m, stock: 5);
        var variantId = createdVariant.Id;

        // Enable digital delivery on the variant (creates ProductDigitalConfig row).
        using var enable = await merchant.Client.PutAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-delivery?variantId={variantId}", UriKind.Relative),
            new { enabled = true, deliveryType = "CodePool", syncStockWithCodePool = false }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, enable.StatusCode);

        // Deleting a variant with digital config must return 409 variant_in_use.
        using var del = await merchant.Client.DeleteAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants/{variantId}", UriKind.Relative)).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Conflict, del.StatusCode);
        var body = await del.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("variant_in_use", body.GetProperty("code").GetString());
    }

    [PostgresFact]
    public async Task N22_DeleteVariant_409_VariantInUse_WhenOnlyDigitalCodesExist()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 920013);
        var productId = await V060DigitalTestSupport.CreateProductAsync(merchant, "فقط کد دیجیتال", 100m, stock: 10);
        // stock: 0 → no opening StockMovement row, so the codes are the variant's only reference.
        var createdVariant = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 90m, stock: 0);
        var variantId = createdVariant.Id;

        // Add codes directly to the variant pool without ever creating a ProductDigitalConfig row.
        using var addCodes = await merchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-codes?variantId={variantId}", UriKind.Relative),
            new { codes = _vcodes }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, addCodes.StatusCode);

        // Precondition: the ONLY references to this variant are its two codes.
        using (var scope = factory.Services.CreateScope())
        {
            scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            Assert.Equal(2, await db.ProductDigitalCodes.IgnoreQueryFilters().CountAsync(c => c.VariantId == variantId));
            Assert.False(await db.ProductDigitalConfigs.IgnoreQueryFilters().AnyAsync(c => c.VariantId == variantId));
            Assert.False(await db.OrderDigitalDeliveries.IgnoreQueryFilters().AnyAsync(d => d.VariantId == variantId));
            Assert.False(await db.OrderItems.IgnoreQueryFilters().AnyAsync(i => i.VariantId == variantId));
            Assert.False(await db.StockMovements.IgnoreQueryFilters().AnyAsync(m => m.VariantId == variantId));
            Assert.False(await db.BackInStockSubscriptions.IgnoreQueryFilters().AnyAsync(s => s.VariantId == variantId));
        }

        using var del = await merchant.Client.DeleteAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants/{variantId}", UriKind.Relative)).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Conflict, del.StatusCode);
        var body = await del.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("variant_in_use", body.GetProperty("code").GetString());
    }

    [PostgresFact]
    public async Task N22_DeleteVariant_409_VariantInUse_WhenOnlyOrderDigitalDeliveryExists()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 920014);
        var productId = await V060DigitalTestSupport.CreateProductAsync(merchant, "فقط تحویل دیجیتال", 100m, stock: 10);
        // stock: 0 → no opening StockMovement row, so the delivery row is the variant's only reference.
        var createdVariant = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 90m, stock: 0);
        var variantId = createdVariant.Id;
        var orderedVariant = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 95m, stock: 2);

        // Seed a real order line against the sibling variant so FK-valid Order/OrderItem rows exist.
        using var customer = await V070VariantTestSupport.CreateCustomerAsync(factory, 9200141);
        var addressId = await CustomerAddressTestData.CreateAsync(customer, merchant.Slug);
        var (orderStatus, orderBody) = await V070VariantTestSupport.PlaceOrderAsync(
            customer, merchant.Slug, productId, quantity: 1, variantId: orderedVariant.Id, addressId).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Created, orderStatus);
        var order = V070VariantTestSupport.Parse(orderBody);
        var orderId = order.GetProperty("id").GetGuid();
        var orderItemId = order.GetProperty("items")[0].GetProperty("id").GetGuid();

        using (var scope = factory.Services.CreateScope())
        {
            scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            var now = DateTimeOffset.UtcNow;
            db.OrderDigitalDeliveries.Add(new TelegramCrm.Domain.Entities.OrderDigitalDelivery
            {
                TenantId = merchant.TenantId,
                OrderId = orderId,
                OrderItemId = orderItemId,
                ProductId = productId,
                VariantId = variantId,
                DeliveryType = DigitalDeliveryType.CodePool,
                Status = DigitalDeliveryStatus.Pending,
                DeliveredItemsJson = "[]",
                CreatedAt = now,
                UpdatedAt = now,
            });
            await db.SaveChangesAsync();
        }

        // Precondition: the ONLY reference to this variant is the OrderDigitalDelivery row.
        using (var scope = factory.Services.CreateScope())
        {
            scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            Assert.True(await db.OrderDigitalDeliveries.IgnoreQueryFilters().AnyAsync(d => d.VariantId == variantId));
            Assert.False(await db.ProductDigitalConfigs.IgnoreQueryFilters().AnyAsync(c => c.VariantId == variantId));
            Assert.False(await db.ProductDigitalCodes.IgnoreQueryFilters().AnyAsync(c => c.VariantId == variantId));
            Assert.False(await db.OrderItems.IgnoreQueryFilters().AnyAsync(i => i.VariantId == variantId));
            Assert.False(await db.StockMovements.IgnoreQueryFilters().AnyAsync(m => m.VariantId == variantId));
            Assert.False(await db.BackInStockSubscriptions.IgnoreQueryFilters().AnyAsync(s => s.VariantId == variantId));
        }

        using var del = await merchant.Client.DeleteAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants/{variantId}", UriKind.Relative)).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Conflict, del.StatusCode);
        var body = await del.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("variant_in_use", body.GetProperty("code").GetString());
    }

    // ---------------------------------------------------------------------------------------------
    // N23 — Axis 2/5: Price = null inheritance + currency change on variants
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task N23_Variant_PriceNull_InheritsProductPrice_AndCurrencyChange()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 920004);
        var productId = await V060DigitalTestSupport.CreateProductAsync(merchant, "قیمت صفر", 100m, stock: 10);

        // Variant with Price = null through the raw API (inherits base price).
        using var createVariant = await merchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants", UriKind.Relative),
            new { price = (decimal?)null, stock = 5, label = "ناشناس", sku = "PRIVATE-SKU", costPrice = 12.34m }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Created, createVariant.StatusCode);
        var createdBody = await createVariant.Content.ReadFromJsonAsync<JsonElement>();
        var variantId = createdBody.GetProperty("id").GetGuid();

        using var getVariant = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants", UriKind.Relative)).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, getVariant.StatusCode);
        var variants = await getVariant.Content.ReadFromJsonAsync<JsonElement>();
        var variant = variants.EnumerateArray().First(v => v.GetProperty("id").GetGuid() == variantId);
        Assert.Equal(100m, variant.GetProperty("effectivePrice").GetDecimal()); // inherits product price
        Assert.True(variant.GetProperty("inheritsBasePrice").GetBoolean());

        using var storefront = factory.CreateClient();
        using var storefrontResponse = await storefront.GetAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/products/{productId}", UriKind.Relative)).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, storefrontResponse.StatusCode);
        var storefrontJson = await storefrontResponse.Content.ReadAsStringAsync().ConfigureAwait(false);
        Assert.DoesNotContain("variantSku", storefrontJson, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("\"sku\"", storefrontJson, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("costPrice", storefrontJson, StringComparison.OrdinalIgnoreCase);

        // Currency change on product propagates to variant (variant inherits).
        using var changeCurrency = await merchant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative),
            new { currency = "USD", globalCategoryId = TestLeaves.Other }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, changeCurrency.StatusCode);

        using var getVariantAgain = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants", UriKind.Relative)).ConfigureAwait(false);
        var variantsAgain = await getVariantAgain.Content.ReadFromJsonAsync<JsonElement>();
        var variantAgain = variantsAgain.EnumerateArray().First(v => v.GetProperty("id").GetGuid() == variantId);
        Assert.Equal(100m, variantAgain.GetProperty("effectivePrice").GetDecimal());
    }

    // ---------------------------------------------------------------------------------------------
    // N24 — Axis 3: variants/bulk atomic rollback — one bad variant rolls back everything
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task N24_BulkCreate_AtomicRollback_OnBadVariant()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 920005);
        var productId = await V060DigitalTestSupport.CreateProductAsync(merchant, "بک ام락", 100m, stock: 10);

        // First variant is valid, second has invalid data — whole batch must roll back.
        using var bulk = await merchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants/bulk", UriKind.Relative),
            new
            {
                variants = new[]
                {
                    new { label = "چرخه اول", price = 90m, stock = 5 },
                    new { label = "", price = -1m, stock = -1 } // invalid: empty label, negative price/stock
                }
            }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.BadRequest, bulk.StatusCode);
        var bulkBody = await bulk.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("validation_error", bulkBody.GetProperty("code").GetString());

        // No variants were created — atomic rollback.
        using var list = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/products/{productId}/variants", UriKind.Relative)).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, list.StatusCode);
        var variants = await list.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(0, variants.GetArrayLength());
    }

    // ---------------------------------------------------------------------------------------------
    // N25 — Axis 4/5: invitation 24h lock, 403 staff_access_expired, 20-seat cap FOR UPDATE
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task N25_Invitation_24hLock_CannotReAccept()
    {
        await using var factory = new CrmApiFactory();
        var owner = await MerchantTestClient.CreateAsync(factory, 920006);

        // Mint an invitation.
        var (_, token) = await CreateInvitationAsync(owner.Client);

        // First acceptance succeeds.
        var consumer = await V060DigitalTestSupport.CreateCustomerAsync(factory, 9200061);
        var accept1 = await AcceptInvitationAsync(consumer, token);
        Assert.Equal(HttpStatusCode.OK, accept1.status);

        // Second acceptance of same token fails (already consumed / 24h lock).
        var accept2 = await AcceptInvitationAsync(consumer, token);
        Assert.Equal(HttpStatusCode.Forbidden, accept2.status);
    }

    [PostgresFact]
    public async Task N25_SwitchTenant_403_StaffAccessExpired()
    {
        await using var factory = new CrmApiFactory();
        var owner = await MerchantTestClient.CreateAsync(factory, 920007);

        // Invite a staff member and accept it.
        var (_, token) = await CreateInvitationAsync(owner.Client);
        var staffClient = await V060DigitalTestSupport.CreateCustomerAsync(factory, 9200071);
        var accept = await AcceptInvitationAsync(staffClient, token);
        Assert.Equal(HttpStatusCode.OK, accept.status);

        // Expire the staff membership directly in the DB.
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(owner.TenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var staffUser = await db.TenantMembers
            .Include(m => m.User)
            .FirstAsync(m => m.TenantId == owner.TenantId && m.User!.TelegramUserId == 9200071);
        staffUser.AccessExpiresAtUtc = DateTimeOffset.UtcNow.AddDays(-1); // expired yesterday
        await db.SaveChangesAsync();

        // switch-tenant as the expired staff must return 403 staff_access_expired.
        using var switchResp = await staffClient.PostAsJsonAsync(
            new Uri("/api/v1/auth/switch-tenant", UriKind.Relative),
            new { tenantId = owner.TenantId }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Forbidden, switchResp.StatusCode);
        var body = await switchResp.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("staff_access_expired", body.GetProperty("code").GetString());
    }

    [PostgresFact]
    public async Task N25_StaffList_ShowsExpiredStatus()
    {
        await using var factory = new CrmApiFactory();
        var owner = await MerchantTestClient.CreateAsync(factory, 920008);

        // Invite a staff member and accept it.
        var (_, token) = await CreateInvitationAsync(owner.Client);
        var staffClient = await V060DigitalTestSupport.CreateCustomerAsync(factory, 9200081);
        var accept = await AcceptInvitationAsync(staffClient, token);
        Assert.Equal(HttpStatusCode.OK, accept.status);

        // Expire the staff membership directly in the DB.
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(owner.TenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var staffUser = await db.TenantMembers
            .Include(m => m.User)
            .FirstAsync(m => m.TenantId == owner.TenantId && m.User!.TelegramUserId == 9200081);
        staffUser.AccessExpiresAtUtc = DateTimeOffset.UtcNow.AddDays(-1);
        await db.SaveChangesAsync();

        // Staff list should identify this exact member with the contract field name.
        using var list = await owner.Client.GetAsync(
            new Uri("/api/v1/merchant/staff", UriKind.Relative)).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, list.StatusCode);
        var staffList = await list.Content.ReadFromJsonAsync<JsonElement>();
        var member = Assert.Single(staffList.EnumerateArray(),
            item => item.GetProperty("userId").GetGuid() == staffUser.UserId);
        Assert.True(member.GetProperty("isAccessExpired").GetBoolean());
        Assert.False(member.TryGetProperty("isExpired", out _));
    }

    [PostgresFact]
    public async Task N25_PatchExpiredStaff_RenewalAtCapacity_Returns409StaffLimitReached()
    {
        await using var factory = new CrmApiFactory();
        var owner = await MerchantTestClient.CreateAsync(factory, 920010);
        var (_, token) = await CreateInvitationAsync(owner.Client);
        var staffClient = await V060DigitalTestSupport.CreateCustomerAsync(factory, 9200101);
        var accept = await AcceptInvitationAsync(staffClient, token);
        Assert.Equal(HttpStatusCode.OK, accept.status);

        Guid staffUserId;
        DateTimeOffset priorExpiry;
        using (var scope = factory.Services.CreateScope())
        {
            scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(owner.TenantId);
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            var member = await db.TenantMembers.Include(m => m.User)
                .FirstAsync(m => m.TenantId == owner.TenantId && m.User!.TelegramUserId == 9200101);
            staffUserId = member.UserId;
            priorExpiry = DateTimeOffset.UtcNow.AddDays(-1);
            priorExpiry = new DateTimeOffset(priorExpiry.Ticks - (priorExpiry.Ticks % 10), TimeSpan.Zero);
            member.AccessExpiresAtUtc = priorExpiry;

            var now = DateTimeOffset.UtcNow;
            for (var i = 0; i < 20; i++)
            {
                var user = new TelegramCrm.Domain.Entities.User
                {
                    TelegramUserId = 9200200 + i,
                    FirstName = "Capacity",
                    LastName = "Staff",
                    CreatedAt = now,
                    UpdatedAt = now,
                };
                db.Users.Add(user);
                db.TenantMembers.Add(new TelegramCrm.Domain.Entities.TenantMember
                {
                    TenantId = owner.TenantId,
                    UserId = user.Id,
                    Role = MemberRole.MerchantStaff,
                    PermissionsJson = "[\"orders.read\"]",
                    CreatedAt = now,
                    UpdatedAt = now,
                });
            }

            await db.SaveChangesAsync();
        }

        using var renewal = await owner.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/staff/{staffUserId}", UriKind.Relative),
            new { permissions = _ordersReadOnly, accessDurationMode = "days_from_now", accessDurationDays = 30 })
            .ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Conflict, renewal.StatusCode);
        var body = await renewal.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("staff_limit_reached", body.GetProperty("code").GetString());

        using var verifyScope = factory.Services.CreateScope();
        verifyScope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(owner.TenantId);
        var verifyDb = verifyScope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var persisted = await verifyDb.TenantMembers.IgnoreQueryFilters()
            .SingleAsync(m => m.TenantId == owner.TenantId && m.UserId == staffUserId);
        Assert.Equal(priorExpiry, persisted.AccessExpiresAtUtc);
    }

    [PostgresFact]
    public async Task N25_PatchStaff_CannotModifyOwner()
    {
        await using var factory = new CrmApiFactory();
        var owner = await MerchantTestClient.CreateAsync(factory, 920009);

        // Find the owner's User.Id (not TenantId) to PATCH /staff/{userId}.
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(owner.TenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var ownerMember = await db.TenantMembers
            .Include(m => m.User)
            .FirstAsync(m => m.TenantId == owner.TenantId && m.Role == MemberRole.MerchantOwner);
        var ownerUserId = ownerMember.UserId;

        // PATCH staff on the owner must return cannot_modify_owner (409 Conflict).
        using var patchOwner = await owner.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/staff/{ownerUserId}", UriKind.Relative),
            new { accessDurationMode = "Timed", accessDurationDays = 30 }).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Conflict, patchOwner.StatusCode);
        var body = await patchOwner.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("cannot_modify_owner", body.GetProperty("code").GetString());
    }

    // ---------------------------------------------------------------------------------------------
    // N25 (contract §4 table) — raw order-detail JSON: merchant-only variantSku never reaches the
    // customer projection; the merchant projection still carries it on a variant line.
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task N25_CustomerOrderDetail_RawJson_OmitsVariantSkuSkuCostPrice()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 920015);
        var productId = await V060DigitalTestSupport.CreateProductAsync(merchant, "جزئیات سفارش مشتری", 100m, stock: 10);
        var variant = await V070VariantTestSupport.CreateVariantAsync(
            merchant, productId, price: 90m, stock: 5, sku: "CUSTOMER-SKU-SECRET", costPrice: 42m);

        using var customer = await V070VariantTestSupport.CreateCustomerAsync(factory, 9200151);
        var addressId = await CustomerAddressTestData.CreateAsync(customer, merchant.Slug);
        var (status, body) = await V070VariantTestSupport.PlaceOrderAsync(
            customer, merchant.Slug, productId, quantity: 1, variantId: variant.Id, addressId).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Created, status);
        var orderId = V070VariantTestSupport.Parse(body).GetProperty("id").GetGuid();

        using var detail = await customer.GetAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/orders/{orderId}", UriKind.Relative)).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, detail.StatusCode);
        var json = await detail.Content.ReadAsStringAsync().ConfigureAwait(false);
        var parsed = V070VariantTestSupport.Parse(json);

        // The variant line is present, so the absence assertions below are not vacuous.
        var item = Assert.Single(parsed.GetProperty("items").EnumerateArray());
        Assert.Equal(variant.Id, item.GetProperty("variantId").GetGuid());

        var keys = CollectJsonKeys(parsed);
        Assert.False(keys.Contains("variantSku"), "customer order detail JSON must not carry 'variantSku'");
        Assert.False(keys.Contains("sku"), "customer order detail JSON must not carry 'sku'");
        Assert.False(keys.Contains("costPrice"), "customer order detail JSON must not carry 'costPrice'");
        Assert.DoesNotContain("CUSTOMER-SKU-SECRET", json, StringComparison.Ordinal);
    }

    [PostgresFact]
    public async Task N25_MerchantOrderDetail_RawJson_IncludesVariantSku_ForVariantLine()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 920016);
        var productId = await V060DigitalTestSupport.CreateProductAsync(merchant, "جزئیات سفارش فروشنده", 100m, stock: 10);
        var variant = await V070VariantTestSupport.CreateVariantAsync(
            merchant, productId, price: 90m, stock: 5, sku: "MERCHANT-SKU-777", costPrice: 42m);

        using var customer = await V070VariantTestSupport.CreateCustomerAsync(factory, 9200161);
        var addressId = await CustomerAddressTestData.CreateAsync(customer, merchant.Slug);
        var (status, body) = await V070VariantTestSupport.PlaceOrderAsync(
            customer, merchant.Slug, productId, quantity: 1, variantId: variant.Id, addressId).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.Created, status);
        var orderId = V070VariantTestSupport.Parse(body).GetProperty("id").GetGuid();

        using var detail = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/orders/{orderId}", UriKind.Relative)).ConfigureAwait(false);
        Assert.Equal(HttpStatusCode.OK, detail.StatusCode);
        var parsed = V070VariantTestSupport.Parse(
            await detail.Content.ReadAsStringAsync().ConfigureAwait(false));

        var item = Assert.Single(parsed.GetProperty("items").EnumerateArray());
        Assert.Equal(variant.Id, item.GetProperty("variantId").GetGuid());
        Assert.Equal("MERCHANT-SKU-777", item.GetProperty("variantSku").GetString());
    }

    // ---------------------------------------------------------------------------------------------
    // N22 (contract §8 line 207) — 19/20 seats: one expired member + two simultaneous contenders
    // (renew expired vs accept fresh invite) under FOR UPDATE → exactly one 200, one 409.
    // ---------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task N22_ConcurrentRenewAndAccept_At19Of20Seats_ExactlyOne200_One409StaffLimitReached()
    {
        await using var factory = new CrmApiFactory();
        var owner = await MerchantTestClient.CreateAsync(factory, 920017);

        // 20 members total: 19 active staff seats + 1 expired staff member (cap is 20).
        var (_, expiredToken) = await CreateInvitationAsync(owner.Client);
        using var expiredClient = await V060DigitalTestSupport.CreateCustomerAsync(factory, 9200171);
        var expiredAccept = await AcceptInvitationAsync(expiredClient, expiredToken);
        Assert.Equal(HttpStatusCode.OK, expiredAccept.status);

        var (_, contenderToken) = await CreateInvitationAsync(owner.Client);
        using var contender = await V060DigitalTestSupport.CreateCustomerAsync(factory, 9200172);

        Guid expiredUserId;
        using (var scope = factory.Services.CreateScope())
        {
            scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(owner.TenantId);
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            var expiredMember = await db.TenantMembers.Include(m => m.User)
                .FirstAsync(m => m.TenantId == owner.TenantId && m.User!.TelegramUserId == 9200171);
            expiredUserId = expiredMember.UserId;
            expiredMember.AccessExpiresAtUtc = DateTimeOffset.UtcNow.AddDays(-1);

            var now = DateTimeOffset.UtcNow;
            for (var i = 0; i < 19; i++)
            {
                var user = new TelegramCrm.Domain.Entities.User
                {
                    TelegramUserId = 9200500 + i,
                    FirstName = "Race",
                    LastName = "Staff",
                    CreatedAt = now,
                    UpdatedAt = now,
                };
                db.Users.Add(user);
                db.TenantMembers.Add(new TelegramCrm.Domain.Entities.TenantMember
                {
                    TenantId = owner.TenantId,
                    UserId = user.Id,
                    Role = MemberRole.MerchantStaff,
                    PermissionsJson = "[\"orders.read\"]",
                    CreatedAt = now,
                    UpdatedAt = now,
                });
            }

            await db.SaveChangesAsync();
        }

        // Both requests would bring active staff from 19 to 20; the tenant-row FOR UPDATE lock serialises them.
        var renewTask = owner.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/staff/{expiredUserId}", UriKind.Relative),
            new { permissions = _ordersReadOnly, accessDurationMode = "days_from_now", accessDurationDays = 30 });
        var acceptTask = contender.PostAsync(
            new Uri($"/api/v1/invitations/{contenderToken}/accept", UriKind.Relative),
            content: null);

        var responses = await Task.WhenAll(renewTask, acceptTask).ConfigureAwait(false);
        using var renewResponse = responses[0];
        using var acceptResponse = responses[1];

        var statuses = new[] { renewResponse.StatusCode, acceptResponse.StatusCode };
        Assert.Equal(1, statuses.Count(s => s == HttpStatusCode.OK));
        Assert.Equal(1, statuses.Count(s => s == HttpStatusCode.Conflict));

        var loser = renewResponse.StatusCode == HttpStatusCode.Conflict ? renewResponse : acceptResponse;
        var loserBody = await loser.Content.ReadFromJsonAsync<JsonElement>().ConfigureAwait(false);
        Assert.Equal("staff_limit_reached", loserBody.GetProperty("code").GetString());

        using var verifyScope = factory.Services.CreateScope();
        verifyScope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(owner.TenantId);
        var verifyDb = verifyScope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var activeCount = await verifyDb.TenantMembers.IgnoreQueryFilters()
            .CountAsync(m => m.TenantId == owner.TenantId
                && m.Role == MemberRole.MerchantStaff
                && (m.AccessExpiresAtUtc == null || m.AccessExpiresAtUtc > DateTimeOffset.UtcNow));
        Assert.Equal(20, activeCount);
    }

    // ---------------------------------------------------------------- helpers

    private static HashSet<string> CollectJsonKeys(JsonElement element)
    {
        var keys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        Collect(element, keys);
        return keys;

        static void Collect(JsonElement node, HashSet<string> sink)
        {
            if (node.ValueKind == JsonValueKind.Object)
            {
                foreach (var property in node.EnumerateObject())
                {
                    sink.Add(property.Name);
                    Collect(property.Value, sink);
                }
            }
            else if (node.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in node.EnumerateArray())
                {
                    Collect(item, sink);
                }
            }
        }
    }

    private static async Task<(Guid id, string token)> CreateInvitationAsync(HttpClient client)
    {
        using var mint = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/staff/invitations", UriKind.Relative),
            new { permissions = _ordersReadOnly, label = "N25 invite", accessDurationDays = 7 }).ConfigureAwait(false);
        mint.EnsureSuccessStatusCode();
        var body = await mint.Content.ReadFromJsonAsync<JsonElement>();
        var link = body.GetProperty("link").GetString()!;
        var marker = "?startapp=inv_";
        var idx = link.IndexOf(marker, StringComparison.Ordinal);
        var token = link[(idx + marker.Length)..];
        var invitationId = body.GetProperty("invitation").GetProperty("id").GetGuid();
        return (invitationId, token);
    }

    private static async Task<(HttpStatusCode status, string? body)> AcceptInvitationAsync(HttpClient client, string token)
    {
        using var accept = await client.PostAsync(
            new Uri($"/api/v1/invitations/{token}/accept", UriKind.Relative),
            content: null).ConfigureAwait(false);
        var body = await accept.Content.ReadAsStringAsync().ConfigureAwait(false);
        return (accept.StatusCode, body);
    }
}
