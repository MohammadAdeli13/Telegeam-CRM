using System.IdentityModel.Tokens.Jwt;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.IdentityModel.Tokens;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// Phase-5 consolidated acceptance suite (ADR-0002 §5 C-01…C-17, ADR-0003 §5 T-01…T-20).
/// </summary>
/// <remarks>
/// <para>
/// Deliberately independent from <c>V021CurrencyTests</c>/<c>V021TmaOnlyTests</c>: this file walks
/// the same surface as a whole-system check, with the exact arithmetic from the ADR tables and the
/// security-shaped cases (tenant isolation, gate bypass, link budget, double submit) asserted
/// against a real PostgreSQL 16 instance.
/// </para>
/// <para>
/// Both fixtures are class fixtures, so every <c>[PostgresFact]</c> runs against a newly migrated
/// database; the in-memory provider is refused because <c>ExecuteUpdate</c> and transactions are the
/// features under test.
/// </para>
/// </remarks>
public sealed class V021CurrencyAndTmaTests : IClassFixture<CrmApiFactory>, IClassFixture<TmaEnforcedApiFactory>
{
    private const string _testSigningKey = "test-signing-key-at-least-32-bytes-long-0123456789";

    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;
    private readonly TmaEnforcedApiFactory _tmaFactory;

    public V021CurrencyAndTmaTests(CrmApiFactory factory, TmaEnforcedApiFactory tmaFactory)
    {
        _factory = factory;
        _tmaFactory = tmaFactory;
    }

    // ---------------------------------------------------------------------
    // 1. IRR 1000 -> IRT 100 for products, shipping price and free-above in
    //    one call, and the reverse conversion restores every value (C-07).
    // ---------------------------------------------------------------------
    [PostgresFact]
    public async Task Apply_IrRToIrt_ConvertsProductsShippingAndFreeAbove_AndReverseRestoresThem()
    {
        var shop = await CreateShopAsync(98301, "IRR");
        var productId = await CreateProductAsync(shop, "Lamp", price: 1000m, stock: 5);
        await CreateShippingMethodAsync(shop, "Post", price: 10000m, freeAbove: 50000m);

        var forward = await ApplyAsync(shop, "IRR", "IRT", "AutoFixedRatio");
        Assert.Equal(HttpStatusCode.OK, forward.StatusCode);

        var applied = await forward.Content.ReadFromJsonAsync<ResultDto>(_json);
        Assert.Equal("IRR", applied!.FromCurrency);
        Assert.Equal("IRT", applied.TargetCurrency);
        Assert.Equal(0.1m, applied.EffectiveExchangeRate);
        Assert.Equal(1m, applied.RoundingStep);
        Assert.Equal(1, applied.ProductCount);
        Assert.Equal(1, applied.ShippingMethodCount);
        Assert.Equal(0, applied.RoundedItems);
        Assert.InRange(applied.AppliedAt, DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddMinutes(5));

        Assert.Equal("IRT", (await GetShopAsync(shop)).Currency);
        Assert.Equal(100m, await GetProductPriceAsync(shop, productId));

        var forwardShipping = await GetShippingAsync(shop);
        Assert.Equal(1000m, forwardShipping.Price);
        Assert.Equal(5000m, forwardShipping.FreeAboveAmount);

        var reverse = await ApplyAsync(shop, "IRT", "IRR", "AutoFixedRatio");
        Assert.Equal(HttpStatusCode.OK, reverse.StatusCode);

        var restored = await reverse.Content.ReadFromJsonAsync<ResultDto>(_json);
        Assert.Equal(10m, restored!.EffectiveExchangeRate);
        Assert.Equal("IRR", (await GetShopAsync(shop)).Currency);
        Assert.Equal(1000m, await GetProductPriceAsync(shop, productId));

        var restoredShipping = await GetShippingAsync(shop);
        Assert.Equal(10000m, restoredShipping.Price);
        Assert.Equal(50000m, restoredShipping.FreeAboveAmount);
    }

    // ---------------------------------------------------------------------
    // 2. A historical order keeps its own Orders.Currency and amounts after
    //    the shop currency moves (C-11) while an open order does not block
    //    the change (C-12 / T-11).
    // ---------------------------------------------------------------------
    [PostgresFact]
    public async Task HistoricalOrder_KeepsItsCurrencyAndTotal_AfterTheShopCurrencyChanges()
    {
        var shop = await CreateShopAsync(98302, "IRR");
        var productId = await CreateProductAsync(shop, "Rug", price: 2500m, stock: 10);

        // An approval-pending order and an auto-confirmed order are both open during the change
        // (C-12 / T-11: open orders must not block a currency change).
        await PatchShopAsync(shop, new { requireOrderApproval = true });
        using var customer = await CreateCustomerClientAsync(98302);
        var pending = await PlaceOrderAsync(customer, shop, productId, quantity: 2);
        Assert.Equal("Pending", pending.Status);

        await PatchShopAsync(shop, new { requireOrderApproval = false });
        var confirmed = await PlaceOrderAsync(customer, shop, productId, quantity: 2);
        Assert.Equal("Confirmed", confirmed.Status);

        var order = pending;
        Assert.Equal("IRR", order.Currency);
        Assert.Equal(5000m, order.TotalAmount);

        var applied = await ApplyAsync(shop, "IRR", "IRT", "AutoFixedRatio");
        Assert.Equal(HttpStatusCode.OK, applied.StatusCode);

        // Re-read through the storefront: the snapshot is the unit of record, not the shop label.
        var reread = await customer.GetFromJsonAsync<OrderDto>(
            new Uri($"/api/v1/storefront/{shop.Slug}/orders/{order.Id}", UriKind.Relative), _json);
        Assert.Equal("IRR", reread!.Currency);
        Assert.Equal(5000m, reread.TotalAmount);

        // …and through the merchant panel, which maps the same snapshot.
        var merchantView = await shop.Client.GetFromJsonAsync<OrderDto>(
            new Uri($"/api/v1/merchant/orders/{order.Id}", UriKind.Relative), _json);
        Assert.Equal("IRR", merchantView!.Currency);
        Assert.Equal(5000m, merchantView.TotalAmount);

        var confirmedReread = await customer.GetFromJsonAsync<OrderDto>(
            new Uri($"/api/v1/storefront/{shop.Slug}/orders/{confirmed.Id}", UriKind.Relative), _json);
        Assert.Equal("IRR", confirmedReread!.Currency);
        Assert.Equal(5000m, confirmedReread.TotalAmount);

        // The catalogue moved to the new scale; the order did not.
        Assert.Equal("IRT", (await GetShopAsync(shop)).Currency);
        Assert.Equal(250m, await GetProductPriceAsync(shop, productId));
    }

    // ---------------------------------------------------------------------
    // 3. Floating conversion IRT -> USD applies 1 IRT = rate USD to products
    //    and shipping, and every invalid rate/step is refused without writing.
    // ---------------------------------------------------------------------
    [PostgresFact]
    public async Task FloatingConversion_IrtToUsd_UsesTheCallerRate_AndRejectsInvalidRatesAndSteps()
    {
        var shop = await CreateShopAsync(98303, "IRT");
        var productId = await CreateProductAsync(shop, "Saffron", price: 1_250_000m, stock: 5);
        await CreateShippingMethodAsync(shop, "Express", price: 50_000m, freeAbove: 100_000m);

        // exchangeRate <= 0 -> 400 invalid_exchange_rate.
        var zeroRate = await ApplyAsync(shop, "IRT", "USD", "CustomExchangeRate", exchangeRate: 0m);
        Assert.Equal(HttpStatusCode.BadRequest, zeroRate.StatusCode);
        Assert.Equal("invalid_exchange_rate", (await ReadProblemAsync(zeroRate)).Code);

        var negativeRate = await ApplyAsync(shop, "IRT", "USD", "CustomExchangeRate", exchangeRate: -1m);
        Assert.Equal(HttpStatusCode.BadRequest, negativeRate.StatusCode);
        Assert.Equal("invalid_exchange_rate", (await ReadProblemAsync(negativeRate)).Code);

        // Missing rate -> 400 exchange_rate_required.
        var missingRate = await ApplyAsync(shop, "IRT", "USD", "CustomExchangeRate");
        Assert.Equal(HttpStatusCode.BadRequest, missingRate.StatusCode);
        Assert.Equal("exchange_rate_required", (await ReadProblemAsync(missingRate)).Code);

        // 0.005 cannot be persisted for a 2-dp currency -> 400 invalid_rounding_step.
        var badStep = await ApplyAsync(
            shop, "IRT", "USD", "CustomExchangeRate", exchangeRate: 0.000017m, roundingStep: 0.005m);
        Assert.Equal(HttpStatusCode.BadRequest, badStep.StatusCode);
        Assert.Equal("invalid_rounding_step", (await ReadProblemAsync(badStep)).Code);

        // Nothing above was written: still IRT, still the old numbers.
        Assert.Equal("IRT", (await GetShopAsync(shop)).Currency);
        Assert.Equal(1_250_000m, await GetProductPriceAsync(shop, productId));

        // 1 IRT = 0.000017 USD, default step 0.01 for a 2-dp currency.
        var applied = await ApplyAsync(shop, "IRT", "USD", "CustomExchangeRate", exchangeRate: 0.000017m);
        Assert.Equal(HttpStatusCode.OK, applied.StatusCode);

        var result = await applied.Content.ReadFromJsonAsync<ResultDto>(_json);
        Assert.Equal(0.000017m, result!.EffectiveExchangeRate);
        Assert.Equal(0.01m, result.RoundingStep);
        Assert.Equal(0, result.RoundedItems); // 1_250_000 * 0.000017 = 21.25 exactly

        Assert.Equal("USD", (await GetShopAsync(shop)).Currency);
        Assert.Equal(21.25m, await GetProductPriceAsync(shop, productId));

        var shipping = await GetShippingAsync(shop);
        Assert.Equal(0.85m, shipping.Price);
        Assert.Equal(1.70m, shipping.FreeAboveAmount);

        // The response totals must describe the same arithmetic that was persisted.
        Assert.Equal(1, result.ProductTotals.ItemCount);
        Assert.Equal(1_250_000m, result.ProductTotals.BeforeTotal);
        Assert.Equal(21.25m, result.ProductTotals.AfterTotal);
        Assert.Equal(50_000m + 100_000m, result.ShippingTotals.BeforeTotal);
        Assert.Equal(0.85m + 1.70m, result.ShippingTotals.AfterTotal);
    }

    // ---------------------------------------------------------------------
    // 4. PATCH /merchant/shop can never relabel the money (C-01, C-02, C-03).
    // ---------------------------------------------------------------------
    [PostgresFact]
    public async Task PatchShop_WithADifferentCurrency_IsRefused_WithTheSameCurrency_IsANoOp()
    {
        var shop = await CreateShopAsync(98304, "IRR");
        var before = await GetShopAsync(shop);

        var refused = await shop.Client.PatchAsJsonAsync(
            new Uri("/api/v1/merchant/shop", UriKind.Relative),
            new { name = "Renamed by a rejected PATCH", currency = "USD" });

        Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);
        Assert.Equal(
            "currency_change_requires_conversion_endpoint",
            (await ReadProblemAsync(refused)).Code);

        var after = await GetShopAsync(shop);
        Assert.Equal("IRR", after.Currency);
        Assert.Equal(before.Name, after.Name); // no partial PATCH either
        Assert.Equal(before.UpdatedAt, after.UpdatedAt);

        var noOp = await shop.Client.PatchAsJsonAsync(
            new Uri("/api/v1/merchant/shop", UriKind.Relative),
            new { currency = "IRR" });

        Assert.Equal(HttpStatusCode.OK, noOp.StatusCode);
        var noOpShop = await noOp.Content.ReadFromJsonAsync<ShopDto>(_json);
        Assert.Equal("IRR", noOpShop!.Currency);
        Assert.Equal(before.UpdatedAt, noOpShop.UpdatedAt);
    }

    // ---------------------------------------------------------------------
    // 5. Tenant isolation: A's conversion never touches B, and A's token on a
    //    B-owned resource is a 404, never a 403 (C-17).
    // ---------------------------------------------------------------------
    [PostgresFact]
    public async Task CrossTenant_ConversionOfShopA_LeavesShopBUntouched_AndTouchesAre404()
    {
        var shopA = await CreateShopAsync(98305, "IRR");
        var shopB = await CreateShopAsync(98306, "IRR");

        var productA = await CreateProductAsync(shopA, "A product", price: 1000m, stock: 5);
        var productB = await CreateProductAsync(shopB, "B product", price: 2000m, stock: 5);

        // A preview for A must count only A's rows, even though B has rows in the same database.
        var preview = await PreviewAsync(shopA, "IRT", "AutoFixedRatio");
        Assert.Equal(HttpStatusCode.OK, preview.StatusCode);
        var previewDto = await preview.Content.ReadFromJsonAsync<PreviewDto>(_json);
        Assert.Equal(1, previewDto!.ProductCount);

        var applied = await ApplyAsync(shopA, "IRR", "IRT", "AutoFixedRatio");
        Assert.Equal(HttpStatusCode.OK, applied.StatusCode);

        Assert.Equal(100m, await GetProductPriceAsync(shopA, productA));

        Assert.Equal("IRR", (await GetShopAsync(shopB)).Currency);
        Assert.Equal(2000m, await GetProductPriceAsync(shopB, productB));

        // A's token against B's product: the global query filter hides it -> 404, never 403/200.
        var cross = await shopA.Client.GetAsync(
            new Uri($"/api/v1/merchant/products/{productB}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.NotFound, cross.StatusCode);
        Assert.Equal("product_not_found", (await ReadProblemAsync(cross)).Code);
    }

    // ---------------------------------------------------------------------
    // 6. Gate: deny-by-default, Telegram-issued only, health + redirect exempt,
    //    and tma-redirect leaks nothing (T-01…T-03, T-05, T-07, T-12, T-14, T-15).
    // ---------------------------------------------------------------------
    [PostgresFact]
    public async Task MiniAppGate_RefusesAnonymousAndNonTelegramTokens_AndKeepsTheExemptSurface()
    {
        var merchant = await MerchantTestClient.CreateAsync(_tmaFactory, 98307);
        using var anonymous = _tmaFactory.CreateClient();

        var catalog = await anonymous.GetAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/products", UriKind.Relative));
        Assert.Equal(HttpStatusCode.Unauthorized, catalog.StatusCode);
        Assert.Equal("telegram_auth_required", (await ReadProblemAsync(catalog)).Code);
        Assert.Contains("Bearer", catalog.Headers.WwwAuthenticate.ToString(), StringComparison.Ordinal);

        var shop = await anonymous.GetAsync(new Uri("/api/v1/merchant/shop", UriKind.Relative));
        Assert.Equal(HttpStatusCode.Unauthorized, shop.StatusCode);

        var storefront = await anonymous.GetAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.Unauthorized, storefront.StatusCode);

        // An authenticated principal that is *not* Telegram-issued is still refused.
        foreach (var token in new[]
                 {
                     CreateToken(merchant.TenantId, "dev", _testSigningKey),
                     CreateToken(merchant.TenantId, "tma", "a-completely-different-signing-key-32-bytes"),
                 })
        {
            using var client = _tmaFactory.CreateClient();
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);

            var refused = await client.GetAsync(
                new Uri($"/api/v1/storefront/{merchant.Slug}/products", UriKind.Relative));

            Assert.Equal(HttpStatusCode.Unauthorized, refused.StatusCode);
            Assert.Equal("telegram_auth_required", (await ReadProblemAsync(refused)).Code);
        }

        // The compose healthcheck path stays open (ADR-0003 B-1).
        var health = await anonymous.GetAsync(new Uri("/api/v1/health", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, health.StatusCode);
        Assert.Equal("healthy", (await health.Content.ReadFromJsonAsync<HealthDto>(_json))!.Status);

        // The public redirect resolves the same shop without a token and leaks no catalogue data.
        var redirect = await anonymous.GetAsync(
            new Uri($"/api/v1/public/tma-redirect?shopSlug={merchant.Slug}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, redirect.StatusCode);
        Assert.Equal("no-store", redirect.Headers.CacheControl?.ToString());

        var body = await redirect.Content.ReadAsStringAsync();
        using var document = JsonDocument.Parse(body);
        var keys = document.RootElement
            .EnumerateObject()
            .Select(p => p.Name)
            .OrderBy(n => n, StringComparer.Ordinal)
            .ToList();

        Assert.Equal(["found", "miniAppUrl", "shopName", "shopSlug"], keys);
        Assert.True(document.RootElement.GetProperty("found").GetBoolean());
        Assert.Equal(
            $"https://t.me/jarasapp_bot/shop?startapp=shop_{merchant.Slug}",
            document.RootElement.GetProperty("miniAppUrl").GetString());

        Assert.DoesNotContain("\"price\"", body, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("\"product", body, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("\"categor", body, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("\"total", body, StringComparison.OrdinalIgnoreCase);

        var missingSlug = await anonymous.GetAsync(
            new Uri("/api/v1/public/tma-redirect", UriKind.Relative));
        Assert.Equal(HttpStatusCode.BadRequest, missingSlug.StatusCode);
        Assert.Equal("invalid_shop_slug", (await ReadProblemAsync(missingSlug)).Code);
    }

    // ---------------------------------------------------------------------
    // 7. Short-id + startapp budget: 22 chars, decodable, <= 64 with the
    //    longest product-link slug, and 21/23-character tokens are 404 (T-16, T-20).
    // ---------------------------------------------------------------------
    [PostgresFact]
    public async Task ShortIdAndStartAppBudget_HoldForTheLongestSlug_AndMalformedTokensAre404()
    {
        // 32 characters is the longest slug a product deep link is produced for (ADR-0003 §3.3).
        var slug = Guid.NewGuid().ToString("N");
        Assert.Equal(32, slug.Length);

        var shop = await CreateShopAsync(98308, "IRR", slug);
        var productId = await CreateProductAsync(shop, "Compact camera", price: 900m, stock: 5);

        var detail = await shop.Client.GetFromJsonAsync<ProductDetailDto>(
            new Uri($"/api/v1/storefront/{shop.Slug}/products/{productId}", UriKind.Relative), _json);

        Assert.NotNull(detail);
        Assert.Equal(22, detail!.ShortId.Length);
        Assert.Matches("^[A-Za-z0-9_-]{22}$", detail.ShortId);

        // The token in the link decodes back to the product it belongs to…
        Assert.True(ProductShortId.TryDecode(detail.ShortId, out var decoded));
        Assert.Equal(productId, decoded);
        Assert.True(MiniAppLinkBuilder.TryDecodeProductId(detail.ShortId, out var decodedFromLink));
        Assert.Equal(productId, decodedFromLink);

        // …and the whole startapp payload stays inside Telegram's 64-character budget.
        Assert.NotNull(detail.MiniAppProductUrl);
        const string marker = "?startapp=";
        var startApp = detail.MiniAppProductUrl![(detail.MiniAppProductUrl.IndexOf(marker, StringComparison.Ordinal) + marker.Length)..];
        Assert.Equal($"shop_{slug}__p_{detail.ShortId}", startApp);
        Assert.Equal(31 + slug.Length, startApp.Length); // 63 for a 32-char slug
        Assert.True(startApp.Length <= 64, $"startapp payload is {startApp.Length} characters");

        // Reading by short id is the same product; a 21/23-character token is a 404, never a 400.
        var byShortId = await shop.Client.GetFromJsonAsync<ProductDetailDto>(
            new Uri($"/api/v1/storefront/{shop.Slug}/products/{detail.ShortId}", UriKind.Relative), _json);
        Assert.Equal(productId, byShortId!.Id);
        Assert.Equal(detail.Price, byShortId.Price);

        foreach (var malformed in new[] { detail.ShortId[..21], detail.ShortId + "A", "not-a-product-id" })
        {
            var response = await shop.Client.GetAsync(
                new Uri($"/api/v1/storefront/{shop.Slug}/products/{malformed}", UriKind.Relative));

            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            Assert.Equal("product_not_found", (await ReadProblemAsync(response)).Code);
        }
    }

    // ---------------------------------------------------------------------
    // 8. Storefront sort/filter contract: newest, price_asc, price_desc,
    //    inStockOnly, and an invalid sortBy is a 400 (not a silent default).
    // ---------------------------------------------------------------------
    [PostgresFact]
    public async Task StorefrontSortAndFilter_AreDeterministic_AndInvalidSortByIs400()
    {
        var shop = await CreateShopAsync(98309, "IRR");
        var alpha = await CreateProductAsync(shop, "Alpha", price: 300m, stock: 5);
        var bravo = await CreateProductAsync(shop, "Bravo", price: 100m, stock: 5);
        var charlie = await CreateProductAsync(shop, "Charlie", price: 200m, stock: 0);

        // CreatedAt is the only ordering key that the API cannot be asked to set, so pin it
        // explicitly instead of trusting wall-clock precision between three HTTP calls.
        await SetCreatedAtAsync(alpha, new DateTimeOffset(2026, 1, 1, 0, 0, 0, TimeSpan.Zero));
        await SetCreatedAtAsync(bravo, new DateTimeOffset(2026, 2, 1, 0, 0, 0, TimeSpan.Zero));
        await SetCreatedAtAsync(charlie, new DateTimeOffset(2026, 3, 1, 0, 0, 0, TimeSpan.Zero));

        using var anonymous = _factory.CreateClient();

        Assert.Equal(
            ["Charlie", "Bravo", "Alpha"],
            await ListNamesAsync(anonymous, shop.Slug, "sortBy=newest"));
        Assert.Equal(
            ["Bravo", "Charlie", "Alpha"],
            await ListNamesAsync(anonymous, shop.Slug, "sortBy=price_asc"));
        Assert.Equal(
            ["Alpha", "Charlie", "Bravo"],
            await ListNamesAsync(anonymous, shop.Slug, "sortBy=price_desc"));

        // inStockOnly drops the zero-stock row but keeps the requested order.
        Assert.Equal(
            ["Bravo", "Alpha"],
            await ListNamesAsync(anonymous, shop.Slug, "sortBy=price_asc&inStockOnly=true"));

        var invalid = await anonymous.GetAsync(
            new Uri($"/api/v1/storefront/{shop.Slug}/products?sortBy=cheapest", UriKind.Relative));
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        Assert.Equal("invalid_sort_by", (await ReadProblemAsync(invalid)).Code);
    }

    // ---------------------------------------------------------------------
    // 9. KeepRawNumbers: rejected without the acknowledgement, label-only with it (C-09).
    // ---------------------------------------------------------------------
    [PostgresFact]
    public async Task KeepRawNumbers_RequiresTheAcknowledgement_AndThenOnlyRelabels()
    {
        var shop = await CreateShopAsync(98310, "IRR");
        var productId = await CreateProductAsync(shop, "Untouched", price: 1_250_000m, stock: 5);

        var preview = await PreviewAsync(shop, "USD", "KeepRawNumbers");
        Assert.Equal(HttpStatusCode.OK, preview.StatusCode);
        var previewDto = await preview.Content.ReadFromJsonAsync<PreviewDto>(_json);
        Assert.True(previewDto!.RequiresAcknowledgeNoConversion);
        Assert.Equal(0, previewDto.RoundedItems);
        Assert.Empty(previewDto.Samples);
        Assert.Equal(1m, previewDto.EffectiveExchangeRate);

        var refused = await ApplyAsync(shop, "IRR", "USD", "KeepRawNumbers");
        Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);
        Assert.Equal("acknowledge_no_conversion_required", (await ReadProblemAsync(refused)).Code);
        Assert.Equal("IRR", (await GetShopAsync(shop)).Currency);

        var applied = await ApplyAsync(shop, "IRR", "USD", "KeepRawNumbers", acknowledgeNoConversion: true);
        Assert.Equal(HttpStatusCode.OK, applied.StatusCode);

        var result = await applied.Content.ReadFromJsonAsync<ResultDto>(_json);
        Assert.Equal(0, result!.RoundedItems);
        Assert.Empty(result.Samples);
        Assert.Equal(1m, result.EffectiveExchangeRate);
        Assert.Equal(0m, result.RoundingStep);

        Assert.Equal("USD", (await GetShopAsync(shop)).Currency);
        Assert.Equal(1_250_000m, await GetProductPriceAsync(shop, productId)); // label only
    }

    // ---------------------------------------------------------------------
    // 10. Double apply: the second identical submit is a stale preview and the
    //     prices are converted exactly once (C-05).
    // ---------------------------------------------------------------------
    [PostgresFact]
    public async Task ApplyTwice_SecondCallIsStale_AndPricesAreConvertedExactlyOnce()
    {
        var shop = await CreateShopAsync(98311, "IRR");
        var productId = await CreateProductAsync(shop, "Single conversion", price: 5000m, stock: 5);

        var first = await ApplyAsync(shop, "IRR", "IRT", "AutoFixedRatio");
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);

        var second = await ApplyAsync(shop, "IRR", "IRT", "AutoFixedRatio");
        Assert.Equal(HttpStatusCode.BadRequest, second.StatusCode);

        var problem = await ReadProblemAsync(second);
        Assert.Equal("currency_change_stale_preview", problem.Code);
        Assert.Equal("IRT", problem.CurrentCurrency);

        Assert.Equal("IRT", (await GetShopAsync(shop)).Currency);
        Assert.Equal(500m, await GetProductPriceAsync(shop, productId)); // 5000 -> 500, not 50
    }

    // ---------------------------------------------------------------------
    // 11. Error contract: every v0.2.1 currency code maps to exactly one
    //     status, and an overflowing conversion writes nothing (C-08, C-15,
    //     ADR-0002 §3.9).
    // ---------------------------------------------------------------------
    [PostgresFact]
    public async Task CurrencyErrorContract_MapsEveryCodeToItsStatus_AndOverflowWritesNothing()
    {
        var shop = await CreateShopAsync(98312, "IRR");
        await CreateProductAsync(shop, "Cheap", price: 1000m, stock: 5);

        Assert.Equal("currency_unchanged", (await ReadProblemAsync(
            await PreviewAsync(shop, "IRR", "AutoFixedRatio"))).Code);
        Assert.Equal("unsupported_currency", (await ReadProblemAsync(
            await PreviewAsync(shop, "GBP", "AutoFixedRatio"))).Code);
        Assert.Equal("invalid_conversion_mode", (await ReadProblemAsync(
            await PreviewAsync(shop, "IRT", "fixed"))).Code);
        Assert.Equal("mode_not_supported_for_currency_pair", (await ReadProblemAsync(
            await PreviewAsync(shop, "IRT", "CustomExchangeRate", exchangeRate: 0.1m))).Code);
        Assert.Equal("exchange_rate_not_allowed", (await ReadProblemAsync(
            await PreviewAsync(shop, "IRT", "AutoFixedRatio", exchangeRate: 0.1m))).Code);
        Assert.Equal("exchange_rate_not_allowed", (await ReadProblemAsync(
            await PreviewAsync(shop, "USD", "KeepRawNumbers", exchangeRate: 0.5m))).Code);
        Assert.Equal("invalid_rounding_step", (await ReadProblemAsync(
            await PreviewAsync(shop, "IRT", "AutoFixedRatio", roundingStep: 0.5m))).Code);

        // `PATCH /merchant/shop` keeps its FluentValidation behaviour for an unsupported code: a field
        // map on `currency` (400), not the domain `unsupported_currency` code (ADR-0002 §3.8).
        var patch = await shop.Client.PatchAsJsonAsync(
            new Uri("/api/v1/merchant/shop", UriKind.Relative),
            new { currency = "GBP" });
        Assert.Equal(HttpStatusCode.BadRequest, patch.StatusCode);

        var patchProblem = await ReadProblemAsync(patch);
        Assert.NotNull(patchProblem.Errors);
        Assert.Contains("currency", patchProblem.Errors!.Keys, StringComparer.OrdinalIgnoreCase);
        Assert.Equal("IRR", (await GetShopAsync(shop)).Currency);

        // C-15: 1_000_000_000_000_000 IRT × 10 leaves numeric(18,2); nothing may be written.
        var richShop = await CreateShopAsync(98313, "IRT");
        var richProduct = await CreateProductAsync(richShop, "Overflow", price: 1_000_000_000_000_000m, stock: 5);

        var overflow = await ApplyAsync(richShop, "IRT", "IRR", "AutoFixedRatio");
        Assert.Equal(HttpStatusCode.BadRequest, overflow.StatusCode);

        var overflowProblem = await ReadProblemAsync(overflow);
        Assert.Equal("conversion_overflow", overflowProblem.Code);
        Assert.Equal(richProduct, overflowProblem.ProductId); // first offending row is named

        Assert.Equal("IRT", (await GetShopAsync(richShop)).Currency);
        Assert.Equal(1_000_000_000_000_000m, await GetProductPriceAsync(richShop, richProduct));
    }

    // ---------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------
    private static async Task<ProblemDto> ReadProblemAsync(HttpResponseMessage response) =>
        await response.Content.ReadFromJsonAsync<ProblemDto>(_json)
        ?? throw new InvalidOperationException($"Expected a problem body, got {response.StatusCode}.");

    private static Task<HttpResponseMessage> ApplyAsync(
        ShopClient shop,
        string fromCurrency,
        string targetCurrency,
        string mode,
        decimal? exchangeRate = null,
        decimal? roundingStep = null,
        bool? acknowledgeNoConversion = null) =>
        PostAsync(shop, "/api/v1/merchant/shop/change-currency", new
        {
            fromCurrency,
            targetCurrency,
            mode,
            exchangeRate,
            roundingStep,
            acknowledgeNoConversion,
        });

    private static Task<HttpResponseMessage> PreviewAsync(
        ShopClient shop,
        string targetCurrency,
        string mode,
        decimal? exchangeRate = null,
        decimal? roundingStep = null) =>
        PostAsync(shop, "/api/v1/merchant/shop/currency-change-preview", new
        {
            targetCurrency,
            mode,
            exchangeRate,
            roundingStep,
        });

    private static Task<HttpResponseMessage> PostAsync(ShopClient shop, string path, object body) =>
        shop.Client.PostAsJsonAsync(new Uri(path, UriKind.Relative), body);

    private static async Task PatchShopAsync(ShopClient shop, object body)
    {
        var response = await shop.Client.PatchAsJsonAsync(
            new Uri("/api/v1/merchant/shop", UriKind.Relative), body);

        Assert.True(
            response.StatusCode == HttpStatusCode.OK,
            $"Shop PATCH failed: {(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");
    }

    private static async Task<ShopDto> GetShopAsync(ShopClient shop) =>
        (await shop.Client.GetFromJsonAsync<ShopDto>(
            new Uri("/api/v1/merchant/shop", UriKind.Relative), _json))!;

    private static async Task<decimal> GetProductPriceAsync(ShopClient shop, Guid productId)
    {
        var product = await shop.Client.GetFromJsonAsync<ProductDto>(
            new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative), _json);

        Assert.NotNull(product);
        return product!.Price;
    }

    private static async Task<ShippingMethodDto> GetShippingAsync(ShopClient shop)
    {
        var methods = await shop.Client.GetFromJsonAsync<List<ShippingMethodDto>>(
            new Uri("/api/v1/merchant/shipping-methods", UriKind.Relative), _json);

        Assert.NotNull(methods);
        return Assert.Single(methods!);
    }

    private static async Task<List<string>> ListNamesAsync(HttpClient client, string slug, string query)
    {
        var page = await client.GetFromJsonAsync<PagedDto<StorefrontProductDto>>(
            new Uri($"/api/v1/storefront/{slug}/products?{query}", UriKind.Relative), _json);

        Assert.NotNull(page);
        return page!.Items.Select(p => p.Name).ToList();
    }

    private async Task SetCreatedAtAsync(Guid productId, DateTimeOffset createdAt)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var product = await db.Products.IgnoreQueryFilters().FirstAsync(p => p.Id == productId);
        product.CreatedAt = createdAt;
        await db.SaveChangesAsync();
    }

    private async Task<ShopClient> CreateShopAsync(long telegramUserId, string currency, string? slug = null)
    {
        // Not `using`: the client is returned to the test and must outlive this method.
        var anonymous = _factory.CreateClient();

        var login = await anonymous.PostAsJsonAsync(
            new Uri("/api/v1/auth/telegram", UriKind.Relative),
            new { initData = InitDataBuilder.Build(telegramUserId: telegramUserId) });
        login.EnsureSuccessStatusCode();
        var auth = await login.Content.ReadFromJsonAsync<AuthDto>(_json);

        anonymous.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", auth!.AccessToken);

        var shopSlug = slug ?? $"shop-{Guid.NewGuid():N}"[..20];
        var created = await anonymous.PostAsJsonAsync(
            new Uri("/api/v1/merchants", UriKind.Relative),
            new { name = $"Shop {shopSlug}", slug = shopSlug, defaultLanguage = "fa", currency });

        Assert.True(
            created.StatusCode == HttpStatusCode.Created,
            $"Shop creation failed: {(int)created.StatusCode} {await created.Content.ReadAsStringAsync()}");
        var merchant = await created.Content.ReadFromJsonAsync<MerchantDto>(_json);

        // The login token carries no tenant; switch to the new shop so the Merchant policy applies.
        var switched = await anonymous.PostAsJsonAsync(
            new Uri("/api/v1/auth/switch-tenant", UriKind.Relative),
            new { tenantId = merchant!.Id });
        switched.EnsureSuccessStatusCode();
        var scoped = await switched.Content.ReadFromJsonAsync<AuthDto>(_json);

        anonymous.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", scoped!.AccessToken);

        return new ShopClient(anonymous, merchant.Id, shopSlug);
    }

    private async Task<HttpClient> CreateCustomerClientAsync(long telegramUserId)
    {
        var client = _factory.CreateClient();
        var login = await client.PostAsJsonAsync(
            new Uri("/api/v1/auth/telegram", UriKind.Relative),
            new { initData = InitDataBuilder.Build(telegramUserId: telegramUserId) });

        login.EnsureSuccessStatusCode();
        var auth = await login.Content.ReadFromJsonAsync<AuthDto>(_json);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", auth!.AccessToken);
        return client;
    }

    private static async Task<Guid> CreateProductAsync(
        ShopClient shop,
        string name,
        decimal price,
        int stock,
        bool isActive = true)
    {
        var categorySlug = $"cat-{Guid.NewGuid():N}"[..16];
        var category = await shop.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = categorySlug, slug = categorySlug, isActive = true });
        category.EnsureSuccessStatusCode();
        var categoryId = (await category.Content.ReadFromJsonAsync<IdDto>(_json))!.Id;

        var response = await shop.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name, price, stock, isActive });

        Assert.True(
            response.StatusCode == HttpStatusCode.Created,
            $"Product creation failed: {(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");

        return (await response.Content.ReadFromJsonAsync<IdDto>(_json))!.Id;
    }

    private static async Task CreateShippingMethodAsync(
        ShopClient shop,
        string name,
        decimal price,
        decimal? freeAbove)
    {
        var response = await shop.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/shipping-methods", UriKind.Relative),
            new { name, price, freeAboveAmount = freeAbove, isActive = true });

        Assert.True(
            response.StatusCode == HttpStatusCode.Created,
            $"Shipping method creation failed: {(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");
    }

    private static async Task<OrderDto> PlaceOrderAsync(
        HttpClient customer,
        ShopClient shop,
        Guid productId,
        int quantity)
    {
        using var request = new HttpRequestMessage(
            HttpMethod.Post,
            new Uri($"/api/v1/storefront/{shop.Slug}/orders", UriKind.Relative))
        {
            Content = JsonContent.Create(new
            {
                items = new[] { new { productId, quantity } },
                addressId = await CustomerAddressTestData.CreateAsync(customer, shop.Slug),
                phone = StorefrontOrderTestData.BuyerPhone,
            }),
        };
        request.Headers.Add("Idempotency-Key", $"qa-{Guid.NewGuid():N}");

        var response = await customer.SendAsync(request);
        var text = await response.Content.ReadAsStringAsync();
        Assert.True(
            response.StatusCode == HttpStatusCode.Created,
            $"Order placement failed: {(int)response.StatusCode} {text}");
        return JsonSerializer.Deserialize<OrderDto>(text, _json)!;
    }

    /// <summary>Mints a structurally valid token with a chosen <c>amr</c> and signing key.</summary>
    private static string CreateToken(Guid tenantId, string authMethod, string signingKey)
    {
        var key = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(signingKey));
        var credentials = new SigningCredentials(key, SecurityAlgorithms.HmacSha256);

        var claims = new[]
        {
            new Claim("sub", Guid.NewGuid().ToString()),
            new Claim("telegram_user_id", "98399"),
            new Claim("tenant_id", tenantId.ToString()),
            new Claim("role", "MerchantOwner"),
            new Claim("amr", authMethod),
        };

        var token = new JwtSecurityToken(
            issuer: "telegram-crm-tests",
            audience: "telegram-crm-tests-web",
            claims: claims,
            notBefore: DateTime.UtcNow,
            expires: DateTime.UtcNow.AddMinutes(30),
            signingCredentials: credentials);

        return new JwtSecurityTokenHandler().WriteToken(token);
    }

    private sealed record ShopClient(HttpClient Client, Guid TenantId, string Slug);

    private sealed record AuthDto(string AccessToken);

    private sealed record MerchantDto(Guid Id, string Slug, string Name, string Currency);

    private sealed record IdDto(Guid Id);

    private sealed record ShopDto(string Name, string Currency, DateTimeOffset UpdatedAt);

    private sealed record ProductDto(Guid Id, decimal Price, string ShortId);

    private sealed record ProductDetailDto(Guid Id, decimal Price, string ShortId, string? MiniAppProductUrl);

    private sealed record StorefrontProductDto(Guid Id, string Name, decimal Price, int Stock, string ShortId);

    private sealed record ShippingMethodDto(Guid Id, decimal Price, decimal? FreeAboveAmount);

    private sealed record PagedDto<T>(List<T> Items, int Total);

    private sealed record HealthDto(string Status);

    private sealed record SampleDto(
        string ItemType,
        Guid ItemId,
        string Name,
        string AmountKind,
        decimal OldAmount,
        decimal NewAmount);

    private sealed record TotalsDto(int ItemCount, decimal BeforeTotal, decimal AfterTotal);

    private sealed record PreviewDto(
        string FromCurrency,
        string TargetCurrency,
        decimal EffectiveExchangeRate,
        decimal RoundingStep,
        int ProductCount,
        int ShippingMethodCount,
        int RoundedItems,
        List<SampleDto> Samples,
        TotalsDto ProductTotals,
        TotalsDto ShippingTotals,
        bool RequiresAcknowledgeNoConversion);

    private sealed record ResultDto(
        string FromCurrency,
        string TargetCurrency,
        decimal EffectiveExchangeRate,
        decimal RoundingStep,
        int ProductCount,
        int ShippingMethodCount,
        int RoundedItems,
        List<SampleDto> Samples,
        TotalsDto ProductTotals,
        TotalsDto ShippingTotals,
        DateTimeOffset AppliedAt);

    private sealed record OrderDto(Guid Id, string Currency, decimal TotalAmount, string Status);

    private sealed record ProblemDto(
        string? Code,
        string? CurrentCurrency,
        Guid? ProductId,
        Dictionary<string, string[]>? Errors);
}
