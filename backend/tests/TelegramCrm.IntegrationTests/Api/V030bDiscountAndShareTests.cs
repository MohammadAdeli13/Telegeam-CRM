using System.Data.Common;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;
using Xunit.Abstractions;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.3.0-b W4 + W5 (ADR-0008 §4–§5): bulk discount over a category subtree or a product selection, and the
/// server-rendered QR / prepared channel post share surface.
/// </summary>
/// <remarks>
/// Every row-level outcome of the bulk operation is a report row, so these tests assert the report <em>and</em> the
/// stored state after it — a "skipped" claim with a written row would be the real bug.
/// </remarks>
public sealed class V030bDiscountAndShareTests : IClassFixture<CrmApiFactory>
{
    private const int _defaultQrSize = QrCodeSvg.DefaultSize;

    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public V030bDiscountAndShareTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    // -----------------------------------------------------------------------
    // W4 — bulk discount
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task PercentDiscount_IsVisibleInStorefrontFiltersSortAndDetail_AndClearRemovesStrike()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96329);
        var category = await CreateCategoryAsync(merchant.Client, "Storefront discount");
        var product = await CreateProductAsync(merchant.Client, category.Id, "Effective strike", 1_000m);

        var applied = await ApplyAsync(merchant.Client, new { productIds = new[] { product.Id }, mode = "percent", value = 10m });
        Assert.Equal(900m, Assert.Single(applied.Items).NewPrice);

        using var storefront = _factory.CreateClient();
        var listPath = $"/api/v1/storefront/{merchant.Slug}/products";
        using (var sale = await storefront.GetAsync(new Uri($"{listPath}?onSaleOnly=true&pageSize=50", UriKind.Relative)))
        {
            sale.EnsureSuccessStatusCode();
            using var json = JsonDocument.Parse(await sale.Content.ReadAsStringAsync());
            var item = Assert.Single(json.RootElement.GetProperty("items").EnumerateArray());
            Assert.Equal(1_000m, item.GetProperty("compareAtPrice").GetDecimal());
        }

        using (var sorted = await storefront.GetAsync(new Uri($"{listPath}?sortBy=discount_desc&pageSize=50", UriKind.Relative)))
        {
            sorted.EnsureSuccessStatusCode();
            using var json = JsonDocument.Parse(await sorted.Content.ReadAsStringAsync());
            Assert.Equal(product.Id, json.RootElement.GetProperty("items")[0].GetProperty("id").GetGuid());
            Assert.Equal(1_000m, json.RootElement.GetProperty("items")[0].GetProperty("compareAtPrice").GetDecimal());
        }

        using (var detail = await storefront.GetAsync(new Uri($"{listPath}/{product.Id}", UriKind.Relative)))
        {
            detail.EnsureSuccessStatusCode();
            using var json = JsonDocument.Parse(await detail.Content.ReadAsStringAsync());
            Assert.Equal(1_000m, json.RootElement.GetProperty("compareAtPrice").GetDecimal());
        }

        await ApplyAsync(merchant.Client, new { productIds = new[] { product.Id }, mode = "clear" });
        using (var cleared = await storefront.GetAsync(new Uri($"{listPath}?onSaleOnly=true&pageSize=50", UriKind.Relative)))
        {
            cleared.EnsureSuccessStatusCode();
            using var json = JsonDocument.Parse(await cleared.Content.ReadAsStringAsync());
            Assert.Empty(json.RootElement.GetProperty("items").EnumerateArray());
        }
        using (var detail = await storefront.GetAsync(new Uri($"{listPath}/{product.Id}", UriKind.Relative)))
        {
            detail.EnsureSuccessStatusCode();
            using var json = JsonDocument.Parse(await detail.Content.ReadAsStringAsync());
            Assert.Equal(1_000m, json.RootElement.GetProperty("price").GetDecimal());
            Assert.False(json.RootElement.TryGetProperty("compareAtPrice", out var compareAt) &&
                compareAt.ValueKind != JsonValueKind.Null);
        }
    }

    [PostgresFact]
    public async Task Merchant_OnSaleOnly_IncludesBulkDiscountsAndLegacyCompareAt_AndClearRemovesOnlyBulkDiscount()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96330);
        var category = await CreateCategoryAsync(merchant.Client, "Merchant discount filter");
        var bulkDiscounted = await CreateProductAsync(merchant.Client, category.Id, "Bulk discounted", 1_000m);
        var legacyCompareAt = await CreateProductWithCompareAtAsync(
            merchant.Client, category.Id, "Legacy compare-at", 500m, 600m);

        await ApplyAsync(
            merchant.Client,
            new { productIds = new[] { bulkDiscounted.Id }, mode = "percent", value = 10m });

        var discounted = await GetMerchantSaleProductsAsync(merchant.Client);
        var discountedBulkProduct = Assert.Single(discounted, product => product.Id == bulkDiscounted.Id);
        Assert.Equal(900m, discountedBulkProduct.Price);
        Assert.Null(discountedBulkProduct.CompareAtPrice);
        Assert.Equal(1_000m, discountedBulkProduct.DiscountBasePrice);
        Assert.Contains(discounted, product => product.Id == legacyCompareAt.Id);

        await ApplyAsync(
            merchant.Client,
            new { productIds = new[] { bulkDiscounted.Id }, mode = "clear" });

        var afterClear = await GetMerchantSaleProductsAsync(merchant.Client);
        Assert.DoesNotContain(afterClear, product => product.Id == bulkDiscounted.Id);
        var remainingLegacyProduct = Assert.Single(afterClear);
        Assert.Equal(legacyCompareAt.Id, remainingLegacyProduct.Id);
        Assert.Equal(500m, remainingLegacyProduct.Price);
        Assert.Equal(600m, remainingLegacyProduct.CompareAtPrice);
        Assert.Null(remainingLegacyProduct.DiscountBasePrice);
    }

    [PostgresFact]
    public async Task PercentApply_IsIdempotent_RecomputesFromTheCapturedBase_AndClearRestoresIt()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96301);
        var category = await CreateCategoryAsync(merchant.Client, "Percent");
        var product = await CreateProductAsync(merchant.Client, category.Id, "Kettle", 1_000m);

        var first = await ApplyAsync(merchant.Client, new { productIds = new[] { product.Id }, mode = "percent", value = 10m });
        Assert.Equal("IRR", first.Currency);
        Assert.Equal(1, first.UpdatedCount);
        Assert.Equal(0, first.SkippedCount);

        var firstRow = Assert.Single(first.Items);
        Assert.Equal(product.Id, firstRow.ProductId);
        Assert.Equal("updated", firstRow.Status);
        Assert.Null(firstRow.Reason);
        Assert.Equal(1_000m, firstRow.OldPrice);
        Assert.Equal(900m, firstRow.NewPrice);

        var stored = await GetProductAsync(merchant.Client, product.Id);
        Assert.Equal(900m, stored.Price);
        Assert.Equal(1_000m, stored.DiscountBasePrice);

        // Re-applying the same discount derives the same price from the captured base: one skip, no write, and no
        // compounding (900 → 810 would be the bug this column exists to prevent).
        var second = await ApplyAsync(merchant.Client, new { productIds = new[] { product.Id }, mode = "percent", value = 10m });
        Assert.Equal(0, second.UpdatedCount);
        Assert.Equal(1, second.SkippedCount);
        var secondRow = Assert.Single(second.Items);
        Assert.Equal("skipped", secondRow.Status);
        Assert.Equal("unchanged", secondRow.Reason);
        Assert.Null(secondRow.NewPrice);
        Assert.Equal(900m, (await GetProductAsync(merchant.Client, product.Id)).Price);

        // A different percentage is computed from 1,000, not from the discounted 900.
        var third = await ApplyAsync(merchant.Client, new { productIds = new[] { product.Id }, mode = "percent", value = 20m });
        Assert.Equal(800m, Assert.Single(third.Items).NewPrice);

        // clear ignores the supplied value, restores the base and forgets it.
        var cleared = await ApplyAsync(merchant.Client, new { productIds = new[] { product.Id }, mode = "clear", value = 5m });
        Assert.Equal(1, cleared.UpdatedCount);
        Assert.Equal(1_000m, Assert.Single(cleared.Items).NewPrice);

        var afterClear = await GetProductAsync(merchant.Client, product.Id);
        Assert.Equal(1_000m, afterClear.Price);
        Assert.Null(afterClear.DiscountBasePrice);

        var clearedAgain = await ApplyAsync(merchant.Client, new { productIds = new[] { product.Id }, mode = "clear" });
        Assert.Equal(0, clearedAgain.UpdatedCount);
        Assert.Equal("no_discount", Assert.Single(clearedAgain.Items).Reason);
    }

    [PostgresFact]
    public async Task FixedApply_RoundsAwayFromZeroToWholeUnitsOfTheShopCurrency()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96302);
        var category = await CreateCategoryAsync(merchant.Client, "Rounding");
        var fixedProduct = await CreateProductAsync(merchant.Client, category.Id, "Fixed", 1_000m);
        var percentProduct = await CreateProductAsync(merchant.Client, category.Id, "Percent", 999m);

        // 1,000 − 333.3 = 666.7 → 667 (the shop currency is IRR, whose rounding step is one whole unit).
        var fixedResult = await ApplyAsync(
            merchant.Client,
            new { productIds = new[] { fixedProduct.Id }, mode = "fixed", value = 333.3m });
        Assert.Equal(667m, Assert.Single(fixedResult.Items).NewPrice);
        Assert.Equal(667m, (await GetProductAsync(merchant.Client, fixedProduct.Id)).Price);

        // 999 × 0.9 = 899.1 → 899.
        var percentResult = await ApplyAsync(
            merchant.Client,
            new { productIds = new[] { percentProduct.Id }, mode = "percent", value = 10m });
        Assert.Equal(899m, Assert.Single(percentResult.Items).NewPrice);
    }

    [PostgresFact]
    public async Task CategoryTarget_IncludesEveryDescendant_AndLeavesOtherCategoriesAlone()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96303);
        var root = await CreateCategoryAsync(merchant.Client, "Root");
        var child = await CreateCategoryAsync(merchant.Client, "Child", root.Id);
        var grandchild = await CreateCategoryAsync(merchant.Client, "Grandchild", child.Id);
        var elsewhere = await CreateCategoryAsync(merchant.Client, "Elsewhere");

        var inRoot = await CreateProductAsync(merchant.Client, root.Id, "Root product", 500m);
        var inChild = await CreateProductAsync(merchant.Client, child.Id, "Child product", 500m);
        var inGrandchild = await CreateProductAsync(merchant.Client, grandchild.Id, "Grandchild product", 500m);
        var untouched = await CreateProductAsync(merchant.Client, elsewhere.Id, "Other product", 500m);

        var result = await ApplyAsync(merchant.Client, new { categoryId = root.Id, mode = "percent", value = 10m });

        Assert.Equal(3, result.UpdatedCount);
        Assert.Equal(0, result.SkippedCount);
        Assert.Equal(3, result.Items.Count);

        foreach (var id in new[] { inRoot.Id, inChild.Id, inGrandchild.Id })
        {
            Assert.Equal(450m, (await GetProductAsync(merchant.Client, id)).Price);
        }

        Assert.Equal(500m, (await GetProductAsync(merchant.Client, untouched.Id)).Price);
    }

    [PostgresFact]
    public async Task SkipPolicy_ReportsEveryReason_AndStillUpdatesTheOtherRows()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96304);
        var category = await CreateCategoryAsync(merchant.Client, "Skips");
        var normal = await CreateProductAsync(merchant.Client, category.Id, "Normal", 1_000m);
        var tooCheap = await CreateProductAsync(merchant.Client, category.Id, "Too cheap", 1m);
        var missing = Guid.NewGuid();

        // price_not_below_base: 1 × 0.1 = 0.1 → 0 → "free or negative"; the normal row still goes through.
        var mixed = await ApplyAsync(
            merchant.Client,
            new { productIds = new[] { tooCheap.Id, normal.Id }, mode = "percent", value = 90m });

        Assert.Equal(1, mixed.UpdatedCount);
        Assert.Equal(1, mixed.SkippedCount);
        Assert.Equal(100m, (await GetProductAsync(merchant.Client, normal.Id)).Price);
        Assert.Equal(1m, (await GetProductAsync(merchant.Client, tooCheap.Id)).Price);

        var cheapRow = mixed.Items.Single(i => i.ProductId == tooCheap.Id);
        Assert.Equal("skipped", cheapRow.Status);
        Assert.Equal("price_not_below_base", cheapRow.Reason);
        Assert.Null(cheapRow.NewPrice);

        // no_discount: clearing a product that never had a bulk discount.
        var noDiscount = await ApplyAsync(
            merchant.Client,
            new { productIds = new[] { tooCheap.Id }, mode = "clear" });
        Assert.Equal("no_discount", Assert.Single(noDiscount.Items).Reason);
        Assert.Equal(1m, (await GetProductAsync(merchant.Client, tooCheap.Id)).Price);

        // not_found: the id is echoed, the row carries nothing else (masked — no cross-tenant leak), nothing is written.
        var notFound = await ApplyAsync(
            merchant.Client,
            new { productIds = new[] { missing }, mode = "percent", value = 10m });
        var notFoundRow = Assert.Single(notFound.Items);
        Assert.Equal(missing, notFoundRow.ProductId);
        Assert.Equal(string.Empty, notFoundRow.Name);
        Assert.Equal(0m, notFoundRow.OldPrice);
        Assert.Equal("skipped", notFoundRow.Status);
        Assert.Equal("not_found", notFoundRow.Reason);
    }

    [PostgresFact]
    public async Task Clear_OnACompareAtConflictRow_IsSkippedWithoutAWrite_AndTheOtherRowsStillClear()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96305);
        var category = await CreateCategoryAsync(merchant.Client, "Conflict");

        var conflicted = await CreateProductAsync(merchant.Client, category.Id, "Conflicted", 100m);
        var clean = await CreateProductAsync(merchant.Client, category.Id, "Clean", 100m);

        // Discount both to 50 (base 100), then give the conflicted row a merchandising compare-at price of 70:
        // legal while the price is 50 (70 > 50), impossible to restore to (70 <= 100 → CK_Products_CompareAtPrice).
        await ApplyAsync(merchant.Client, new { productIds = new[] { conflicted.Id }, mode = "percent", value = 50m });
        await ApplyAsync(merchant.Client, new { productIds = new[] { clean.Id }, mode = "percent", value = 50m });

        using var patch = await merchant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{conflicted.Id}", UriKind.Relative),
            new { compareAtPrice = 70m });
        Assert.Equal(HttpStatusCode.OK, patch.StatusCode);

        var result = await ApplyAsync(
            merchant.Client,
            new { productIds = new[] { conflicted.Id, clean.Id }, mode = "clear" });

        Assert.Equal(1, result.UpdatedCount);
        Assert.Equal(1, result.SkippedCount);

        var conflictedRow = result.Items.Single(i => i.ProductId == conflicted.Id);
        Assert.Equal("skipped", conflictedRow.Status);
        Assert.Equal("compare_at_conflict", conflictedRow.Reason);
        Assert.Null(conflictedRow.NewPrice);

        // The conflicted row was never written: still discounted, base still captured, compare-at untouched.
        var storedConflicted = await GetProductAsync(merchant.Client, conflicted.Id);
        Assert.Equal(50m, storedConflicted.Price);
        Assert.Equal(100m, storedConflicted.DiscountBasePrice);
        Assert.Equal(70m, storedConflicted.CompareAtPrice);

        // The other row of the same request did clear.
        var storedClean = await GetProductAsync(merchant.Client, clean.Id);
        Assert.Equal(100m, storedClean.Price);
        Assert.Null(storedClean.DiscountBasePrice);
    }

    [PostgresFact]
    public async Task ValidationCodes_AreDeterministic_AndWriteNothing()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96306);
        var category = await CreateCategoryAsync(merchant.Client, "Validation");
        var product = await CreateProductAsync(merchant.Client, category.Id, "Validation", 1_000m);

        var cases = new (object Payload, string Code)[]
        {
            (new { mode = "percent", value = 10m }, "discount_target_required"),
            (new { categoryId = category.Id, productIds = new[] { product.Id }, mode = "percent", value = 10m }, "discount_target_required"),
            (new { productIds = Array.Empty<Guid>(), mode = "percent", value = 10m }, "discount_target_required"),
            (new { productIds = Enumerable.Range(0, 501).Select(_ => Guid.NewGuid()).ToArray(), mode = "percent", value = 10m }, "discount_target_required"),
            (new { productIds = new[] { product.Id }, mode = "half", value = 10m }, "discount_mode_invalid"),
            (new { productIds = new[] { product.Id }, mode = "percent", value = 0m }, "discount_value_invalid"),
            (new { productIds = new[] { product.Id }, mode = "percent", value = 101m }, "discount_value_invalid"),
            (new { productIds = new[] { product.Id }, mode = "percent" }, "discount_value_invalid"),
            (new { productIds = new[] { product.Id }, mode = "fixed", value = 0m }, "discount_value_invalid"),
            (new { productIds = new[] { product.Id }, mode = "fixed", value = 1_000_000_001m }, "discount_value_invalid"),
        };

        foreach (var (payload, code) in cases)
        {
            using var response = await PostDiscountAsync(merchant.Client, payload);
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);

            var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
            Assert.Equal(code, problem!.Code);
            Assert.Equal(400, problem.Status);

            // A rejected request writes nothing at all.
            Assert.Equal(1_000m, (await GetProductAsync(merchant.Client, product.Id)).Price);
        }

        // The 500-id ceiling itself is accepted; every id is reported back (all unknown here).
        var fullPage = Enumerable.Range(0, BulkDiscountLimits.MaxProductIds)
            .Select(_ => Guid.NewGuid())
            .ToArray();
        var result = await ApplyAsync(merchant.Client, new { productIds = fullPage, mode = "percent", value = 10m });
        Assert.Equal(BulkDiscountLimits.MaxProductIds, result.Items.Count);
        Assert.Equal(BulkDiscountLimits.MaxProductIds, result.SkippedCount);
    }

    [PostgresFact]
    public async Task CrossTenantProductIds_BecomeMaskedNotFoundSkips_AndWriteNothing()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, 96307);
        var stranger = await MerchantTestClient.CreateAsync(_factory, 96308);

        var category = await CreateCategoryAsync(owner.Client, "Owned");
        var product = await CreateProductAsync(owner.Client, category.Id, "Owned product", 1_000m);

        var result = await ApplyAsync(
            stranger.Client,
            new { productIds = new[] { product.Id }, mode = "percent", value = 50m });

        var row = Assert.Single(result.Items);
        Assert.Equal("skipped", row.Status);
        Assert.Equal("not_found", row.Reason);
        Assert.Equal(string.Empty, row.Name);

        var stored = await GetProductAsync(owner.Client, product.Id);
        Assert.Equal(1_000m, stored.Price);
        Assert.Null(stored.DiscountBasePrice);
    }

    [PostgresFact]
    public async Task CrossTenantCategory_Returns404CategoryNotFound_AndWritesNothing()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, 96309);
        var stranger = await MerchantTestClient.CreateAsync(_factory, 96310);

        var category = await CreateCategoryAsync(owner.Client, "Owned");
        var product = await CreateProductAsync(owner.Client, category.Id, "Owned product", 1_000m);

        using var response = await PostDiscountAsync(
            stranger.Client,
            new { categoryId = category.Id, mode = "percent", value = 50m });

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("category_not_found", problem!.Code);

        var stored = await GetProductAsync(owner.Client, product.Id);
        Assert.Equal(1_000m, stored.Price);
        Assert.Null(stored.DiscountBasePrice);
    }

    // -----------------------------------------------------------------------
    // W5 — QR + prepared channel post
    // -----------------------------------------------------------------------

    [PostgresFact]
    public async Task ShopQr_ReturnsTheShopDeepLinkAsAnInlineSvg()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96311);
        var payload = $"https://t.me/jarasapp_bot/shop?startapp=shop_{merchant.Slug}";

        using var response = await merchant.Client.GetAsync(
            new Uri("/api/v1/merchant/qr/shop.svg", UriKind.Relative));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("image/svg+xml; charset=utf-8", response.Content.Headers.ContentType?.ToString());

        // Directive order is not significant in HTTP; the two directives are. HttpClient parses and re-serialises the
        // header, so the contract is asserted on the parsed value rather than on the raw string.
        var cacheControl = response.Headers.CacheControl;
        Assert.NotNull(cacheControl);
        Assert.True(cacheControl!.Private);
        Assert.Equal(TimeSpan.FromSeconds(300), cacheControl.MaxAge);
        Assert.False(cacheControl.Public);
        Assert.Equal("inline", response.Content.Headers.ContentDisposition?.DispositionType);

        var svg = await response.Content.ReadAsStringAsync();

        // The pure helper is the oracle: byte equality proves the route encoded exactly this payload at the default size.
        Assert.Equal(QrCodeSvg.BuildSvg(payload, _defaultQrSize), svg);
        Assert.StartsWith("<svg", svg, StringComparison.Ordinal);
        Assert.EndsWith("</svg>", svg, StringComparison.Ordinal);
        Assert.Contains($"width=\"{_defaultQrSize}\"", svg, StringComparison.Ordinal);
    }

    [PostgresFact]
    public async Task ProductQr_EncodesTheProductDeepLink_AndMasksForeignAndInactiveProducts()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, 96312);
        var stranger = await MerchantTestClient.CreateAsync(_factory, 96313);

        var category = await CreateCategoryAsync(owner.Client, "Qr");
        var product = await CreateProductAsync(owner.Client, category.Id, "Qr product", 1_000m);

        var payload =
            $"https://t.me/jarasapp_bot/shop?startapp=shop_{owner.Slug}__p_{MiniAppLinkBuilder.EncodeProductId(product.Id)}";

        using (var response = await owner.Client.GetAsync(
                   new Uri($"/api/v1/merchant/products/{product.Id}/qr.svg", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.Equal(QrCodeSvg.BuildSvg(payload, _defaultQrSize), await response.Content.ReadAsStringAsync());
        }

        // Cross-tenant: the same masked 404 as a deleted product, and never the encoded payload.
        using (var response = await stranger.Client.GetAsync(
                   new Uri($"/api/v1/merchant/products/{product.Id}/qr.svg", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
            Assert.Equal("product_not_found", problem!.Code);
        }

        // Inactive products are withdrawn from the storefront, so their QR must not keep selling them.
        using (var deactivate = await owner.Client.PatchAsJsonAsync(
                   new Uri($"/api/v1/merchant/products/{product.Id}", UriKind.Relative),
                   new { isActive = false }))
        {
            Assert.Equal(HttpStatusCode.OK, deactivate.StatusCode);
        }

        using (var response = await owner.Client.GetAsync(
                   new Uri($"/api/v1/merchant/products/{product.Id}/qr.svg", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        }
    }

    [PostgresFact]
    public async Task ChannelPost_BuildsAnEscapedCaption_AndSavesTheArticlePayload()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96314);
        var category = await CreateCategoryAsync(merchant.Client, "Channel");
        const string rawName = "Kettle <b>& \"quoted\" > 1L";

        var product = await CreateProductWithNameAsync(merchant.Client, category.Id, rawName, 1_000m);
        var image = await UploadImageAsync(merchant.Client, product.Id);

        var commandsBefore = _factory.PreparedMessageSender.Commands.Count;

        var response = await merchant.Client.PostAsync(
            new Uri($"/api/v1/merchant/products/{product.Id}/channel-post", UriKind.Relative),
            content: null);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var post = await response.Content.ReadFromJsonAsync<ChannelPostDto>(_json);

        var deepLink =
            $"https://t.me/jarasapp_bot/shop?startapp=shop_{merchant.Slug}__p_{MiniAppLinkBuilder.EncodeProductId(product.Id)}";
        var priceLabel = "۱,۰۰۰ ریال";
        var linkLabel = "مشاهده و خرید محصول";
        var escapedName = WebUtility.HtmlEncode(rawName);

        Assert.Equal(rawName, post!.Title);
        Assert.Equal(priceLabel, post.PriceLabel);
        Assert.Equal(deepLink, post.DeepLink);

        // §A grammar for a product with no sheet and no description: a three-line HEADER (title, price, bold stock
        // line — no quote around the price), one blank line, then the CTA outside every quote. The title, the price
        // and the href are escaped; the CTA label is the contract literal.
        Assert.Equal(
            $"<b>{escapedName}</b>\n<b>قیمت: {WebUtility.HtmlEncode(priceLabel)}</b>\n<b>✅ موجود</b>\n\n" +
            $"<a href=\"{WebUtility.HtmlEncode(deepLink)}\"><b>{linkLabel}</b></a>",
            post.CaptionHtml);
        Assert.Equal($"{rawName}\nقیمت: {priceLabel}\n✅ موجود\n\n{linkLabel}: {deepLink}", post.CaptionText);
        Assert.DoesNotContain(rawName, post.CaptionHtml, StringComparison.Ordinal);

        // The image stays a relative same-origin path: the panel preview and the download control only.
        Assert.NotNull(post.ImageUrl);
        Assert.StartsWith("/files/", post.ImageUrl, StringComparison.Ordinal);
        Assert.DoesNotContain("http", post.ImageUrl, StringComparison.OrdinalIgnoreCase);
        Assert.Contains(image.Url, post.ImageUrl, StringComparison.Ordinal);

        Assert.True(post.Prepared);
        Assert.Equal(_factory.PreparedMessageSender.PreparedMessageId, post.PreparedMessageId);
        Assert.Equal(_factory.PreparedMessageSender.ExpiresAt, post.ExpiresAt);

        // The Bot API payload is unchanged by this wave: type "article", escaped HTML body, title raw.
        var command = _factory.PreparedMessageSender.Commands[commandsBefore];
        Assert.Equal(96314, command.TargetUserId);
        Assert.Equal(rawName, command.Title);
        Assert.Equal(post.CaptionHtml, command.MessageTextHtml);
        Assert.StartsWith("cp_", command.ArticleId, StringComparison.Ordinal);
        Assert.True(command.ArticleId.Length <= 64);
    }

    [PostgresFact]
    public async Task ChannelPost_DegradesToCaptionOnly_WhenTheBotApiFails()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96315);
        var category = await CreateCategoryAsync(merchant.Client, "Degrade");
        var product = await CreateProductAsync(merchant.Client, category.Id, "Degrade product", 1_000m);

        _factory.PreparedMessageSender.Fail = true;
        try
        {
            var response = await merchant.Client.PostAsync(
                new Uri($"/api/v1/merchant/products/{product.Id}/channel-post", UriKind.Relative),
                content: null);

            // A share action must never fail the request: 200 + the caption, and the client copies the text.
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var post = await response.Content.ReadFromJsonAsync<ChannelPostDto>(_json);

            Assert.False(post!.Prepared);
            Assert.Null(post.PreparedMessageId);
            Assert.Null(post.ExpiresAt);
            Assert.False(string.IsNullOrWhiteSpace(post.CaptionHtml));
        }
        finally
        {
            _factory.PreparedMessageSender.Fail = false;
        }
    }

    [PostgresFact]
    public async Task ChannelPost_MasksForeignProducts()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, 96316);
        var stranger = await MerchantTestClient.CreateAsync(_factory, 96317);

        var category = await CreateCategoryAsync(owner.Client, "Channel owned");
        var product = await CreateProductAsync(owner.Client, category.Id, "Owned product", 1_000m);

        var response = await stranger.Client.PostAsync(
            new Uri($"/api/v1/merchant/products/{product.Id}/channel-post", UriKind.Relative),
            content: null);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("product_not_found", problem!.Code);
    }

    /// <summary>
    /// The channel post is the same share surface as the QR: an inactive product is withdrawn from the storefront,
    /// so posting it must answer the identical masked <c>404 product_not_found</c> — and must never reach the Bot API
    /// (no prepared message for a product that cannot be bought).
    /// </summary>
    [PostgresFact]
    public async Task ChannelPost_OnAnInactiveProduct_IsAMasked404_AndNeverCallsTheBotApi()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96318);
        var category = await CreateCategoryAsync(merchant.Client, "Inactive channel");
        var product = await CreateProductAsync(merchant.Client, category.Id, "Withdrawn kettle", 1_000m);

        using (var deactivate = await merchant.Client.PatchAsJsonAsync(
                   new Uri($"/api/v1/merchant/products/{product.Id}", UriKind.Relative),
                   new { isActive = false }))
        {
            Assert.Equal(HttpStatusCode.OK, deactivate.StatusCode);
        }

        var commandsBefore = _factory.PreparedMessageSender.Commands.Count;

        using var response = await merchant.Client.PostAsync(
            new Uri($"/api/v1/merchant/products/{product.Id}/channel-post", UriKind.Relative),
            content: null);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);

        // Byte-identical problem code to the QR route's masked 404: no existence oracle for foreign shops either.
        var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("product_not_found", problem!.Code);
        Assert.Equal(404, problem.Status);

        // Nothing was prepared: the guard runs before the Bot API call, so no caption was ever rendered.
        Assert.Equal(commandsBefore, _factory.PreparedMessageSender.Commands.Count);
    }

    /// <summary>
    /// The caption's anchor label follows the shop's default language: a fixed Persian label inside an otherwise
    /// English post is the one part of the caption the merchant cannot edit around. HTML escaping is unchanged for
    /// both locales — the title is merchant-controlled free text.
    /// </summary>
    [PostgresFact]
    public async Task ChannelPost_AnchorLabelFollowsTheShopLanguage_AndStaysEscaped()
    {
        const string rawName = "Kettle <b>& \"quoted\" > 1L";
        var escapedName = WebUtility.HtmlEncode(rawName);

        // --- English shop -------------------------------------------------------------------------------
        var english = await MerchantTestClient.CreateAsync(_factory, 96319);
        using (var configured = await english.Client.PatchAsJsonAsync(
                   new Uri("/api/v1/merchant/shop", UriKind.Relative),
                   new { defaultLanguage = "en" }))
        {
            configured.EnsureSuccessStatusCode();
        }

        var enCategory = await CreateCategoryAsync(english.Client, "English channel");
        var enProduct = await CreateProductWithNameAsync(english.Client, enCategory.Id, rawName, 1_000m);

        using (var response = await english.Client.PostAsync(
                   new Uri($"/api/v1/merchant/products/{enProduct.Id}/channel-post", UriKind.Relative),
                   content: null))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var post = (await response.Content.ReadFromJsonAsync<ChannelPostDto>(_json))!;

            var deepLink =
                $"https://t.me/jarasapp_bot/shop?startapp=shop_{english.Slug}__p_{MiniAppLinkBuilder.EncodeProductId(enProduct.Id)}";
            var priceLabel = "1,000 Rial";

            Assert.Equal(rawName, post.Title);
            Assert.Equal(priceLabel, post.PriceLabel);
            Assert.Equal(deepLink, post.DeepLink);

            // §A.2 G7: the English CTA is «View and buy product» (the contract's literal, no ampersand) and it is the
            // only anchor in the caption.
            Assert.Contains("<b>View and buy product</b></a>", post.CaptionHtml, StringComparison.Ordinal);
            Assert.DoesNotContain(MerchantShareService.DeepLinkLabel, post.CaptionHtml, StringComparison.Ordinal);
            Assert.DoesNotContain(MerchantShareService.OpenLinkLabel, post.CaptionHtml, StringComparison.Ordinal);

            // Escaping is the same as the Persian caption: encoded name, encoded price and an escaped href — the raw
            // merchant text never reaches the markup.
            Assert.StartsWith($"<b>{escapedName}</b>\n<b>Price: ", post.CaptionHtml, StringComparison.Ordinal);
            Assert.Contains($"{WebUtility.HtmlEncode(priceLabel)}</b>\n", post.CaptionHtml, StringComparison.Ordinal);
            Assert.EndsWith(
                $"<a href=\"{WebUtility.HtmlEncode(deepLink)}\"><b>View and buy product</b></a>",
                post.CaptionHtml,
                StringComparison.Ordinal);
            Assert.DoesNotContain(rawName, post.CaptionHtml, StringComparison.Ordinal);
            Assert.Contains(escapedName, post.CaptionHtml, StringComparison.Ordinal);

            // The plain-text twin carries the same label as the caption, never a bare URL.
            Assert.Equal(
                $"{rawName}\nPrice: {priceLabel}\n✅ In stock\n\nView and buy product: {deepLink}",
                post.CaptionText);
        }

        // --- Persian shop (regression: the label the design spec requires) --------------------------------
        var persian = await MerchantTestClient.CreateAsync(_factory, 96320);
        var faCategory = await CreateCategoryAsync(persian.Client, "Persian channel");
        var faProduct = await CreateProductWithNameAsync(persian.Client, faCategory.Id, rawName, 1_000m);

        using (var response = await persian.Client.PostAsync(
                   new Uri($"/api/v1/merchant/products/{faProduct.Id}/channel-post", UriKind.Relative),
                   content: null))
        {
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var post = (await response.Content.ReadFromJsonAsync<ChannelPostDto>(_json))!;

            Assert.Contains("مشاهده و خرید محصول", post.CaptionHtml, StringComparison.Ordinal);
            Assert.DoesNotContain(MerchantShareService.OpenLinkLabel, post.CaptionHtml, StringComparison.Ordinal);
            Assert.Contains(escapedName, post.CaptionHtml, StringComparison.Ordinal);
            Assert.DoesNotContain(rawName, post.CaptionHtml, StringComparison.Ordinal);
        }
    }

    /// <summary>
    /// v0.4.1-contract §A.6: a post whose body does not fit carries the overflow as a second message, and the preview
    /// endpoint has to publish it — the merchant cannot check a bubble the API never returned.
    /// </summary>
    [PostgresFact]
    public async Task ChannelPost_ExposesTheFollowUpMessage_WhenTheDescriptionOverflows()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96340);
        var category = await CreateCategoryAsync(merchant.Client, "Follow-up ready");

        // ~2,000 visible characters: twice the 1,024 media-caption ceiling, so «توضیحات» cannot fit the caption.
        var description = string.Concat(Enumerable.Repeat("این یک توضیح بلند است. ", 85));
        var product = await CreateProductWithDescriptionAsync(
            merchant.Client,
            category.Id,
            "کتان سفید",
            1_000m,
            description);

        using var response = await merchant.Client.PostAsync(
            new Uri($"/api/v1/merchant/products/{product.Id}/channel-post", UriKind.Relative),
            content: null);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var json = await response.Content.ReadAsStringAsync();
        var post = JsonSerializer.Deserialize<ChannelPostDto>(json, _json)!;

        // The keys the preview parser branches on must be on the wire, not just in the CLR object.
        Assert.Contains("\"followUpHtml\":", json, StringComparison.Ordinal);
        Assert.Contains("\"followUpText\":", json, StringComparison.Ordinal);
        Assert.DoesNotContain("\"followUpHtml\":null", json, StringComparison.Ordinal);

        Assert.NotNull(post.FollowUpHtml);
        Assert.NotNull(post.FollowUpText);

        // Byte-for-byte what the worker sends with parse_mode = HTML: an expandable quote, balanced tags.
        Assert.StartsWith("<blockquote", post.FollowUpHtml, StringComparison.Ordinal);
        Assert.Contains("</blockquote>", post.FollowUpHtml, StringComparison.Ordinal);
        Assert.True(ChannelCaptionMarkup.BalancedTags(post.FollowUpHtml));
        Assert.Contains("توضیحات", post.FollowUpHtml, StringComparison.Ordinal);

        // …and the plain twin carries the same content with no markup at all.
        Assert.DoesNotContain("<", post.FollowUpText, StringComparison.Ordinal);
        Assert.Contains(description.Trim(), post.FollowUpText, StringComparison.Ordinal);

        // Caption semantics are untouched: the caption is still the compact card made of title, price and the CTA.
        Assert.StartsWith("<b>کتان سفید</b>", post.CaptionHtml, StringComparison.Ordinal);
        Assert.DoesNotContain("توضیحات", post.CaptionHtml, StringComparison.Ordinal);
    }

    /// <summary>
    /// The other half of §A.6: a post that fits in one message exposes no follow-up. The fields are null in the DTO and,
    /// because the API serialises with <c>WhenWritingNull</c>, absent from the JSON — the preview parser reads
    /// <c>post.followUpHtml ?? null</c>, so both spellings mean "one message only".
    /// </summary>
    [PostgresFact]
    public async Task ChannelPost_OmitsTheFollowUpMessage_WhenTheWholePostFits()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96341);
        var category = await CreateCategoryAsync(merchant.Client, "Single message");
        var product = await CreateProductWithDescriptionAsync(
            merchant.Client,
            category.Id,
            "کتان سفید",
            1_000m,
            "دوخت دستی");

        using var response = await merchant.Client.PostAsync(
            new Uri($"/api/v1/merchant/products/{product.Id}/channel-post", UriKind.Relative),
            content: null);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var json = await response.Content.ReadAsStringAsync();
        var post = JsonSerializer.Deserialize<ChannelPostDto>(json, _json)!;

        Assert.Null(post.FollowUpHtml);
        Assert.Null(post.FollowUpText);
        Assert.DoesNotContain("\"followUpHtml\":\"", json, StringComparison.Ordinal);

        // The whole post is in the caption, description included.
        Assert.Contains("توضیحات", post.CaptionHtml, StringComparison.Ordinal);
        Assert.Contains("دوخت دستی", post.CaptionHtml, StringComparison.Ordinal);
    }

    // -----------------------------------------------------------------------
    // Helpers
    // -----------------------------------------------------------------------

    private static async Task<HttpResponseMessage> PostDiscountAsync(HttpClient client, object payload) =>
        await client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products/discount", UriKind.Relative),
            payload);

    private static async Task<BulkDiscountResultDto> ApplyAsync(HttpClient client, object payload)
    {
        using var response = await PostDiscountAsync(client, payload);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        return (await response.Content.ReadFromJsonAsync<BulkDiscountResultDto>(_json))!;
    }

    private static async Task<CategoryDto> CreateCategoryAsync(
        HttpClient client,
        string name,
        Guid? parentCategoryId = null)
    {
        var response = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new
            {
                name,
                slug = $"{name.Replace(' ', '-').ToLowerInvariant()}-{Guid.NewGuid():N}"[..24],
                parentCategoryId,
            });

        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<CategoryDto>(_json))!;
    }

    private static Task<ProductDto> CreateProductAsync(HttpClient client, Guid categoryId, string name, decimal price) =>
        CreateProductWithNameAsync(client, categoryId, name, price);

    private static async Task<ProductDto> CreateProductWithNameAsync(
        HttpClient client,
        Guid categoryId,
        string name,
        decimal price)
    {
        var response = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name, price, stock = 5 });

        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<ProductDto>(_json))!;
    }

    private static async Task<ProductDto> CreateProductWithDescriptionAsync(
        HttpClient client,
        Guid categoryId,
        string name,
        decimal price,
        string description)
    {
        var response = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name, price, stock = 5, description });

        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<ProductDto>(_json))!;
    }

    private static async Task<ProductDto> CreateProductWithCompareAtAsync(
        HttpClient client,
        Guid categoryId,
        string name,
        decimal price,
        decimal compareAtPrice)
    {
        var response = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name, price, compareAtPrice, stock = 5 });

        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<ProductDto>(_json))!;
    }

    private static async Task<List<ProductDto>> GetMerchantSaleProductsAsync(HttpClient client)
    {
        var page = await client.GetFromJsonAsync<PagedProductsDto>(
            new Uri("/api/v1/merchant/products?onSaleOnly=true&pageSize=50", UriKind.Relative),
            _json);
        return page!.Items;
    }

    private static async Task<ProductDto> GetProductAsync(HttpClient client, Guid id) =>
        (await client.GetFromJsonAsync<ProductDto>(
            new Uri($"/api/v1/merchant/products/{id}", UriKind.Relative),
            _json))!;

    private static async Task<ProductImageDto> UploadImageAsync(HttpClient client, Guid productId)
    {
        using var content = new MultipartFormDataContent();
        var file = new ByteArrayContent([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
        file.Headers.ContentType = new MediaTypeHeaderValue("image/png");
        content.Add(file, "file", "photo.png");

        var response = await client.PostAsync(
            new Uri($"/api/v1/merchant/products/{productId}/images", UriKind.Relative), content);

        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<ProductImageDto>(_json))!;
    }

    private sealed record CategoryDto(Guid Id, string Name);

    private sealed record PagedProductsDto(List<ProductDto> Items, int Total, int Page, int PageSize);

    private sealed record ProductDto(
        Guid Id,
        string Name,
        decimal Price,
        decimal? CompareAtPrice,
        decimal? DiscountBasePrice);

    private sealed record ProductImageDto(Guid Id, Guid ProductId, string Url, bool IsPrimary);

    private sealed record ProblemDto(string? Title, int? Status, string? Code);
}

/// <summary>
/// W5 on a host whose Mini App link configuration is unusable (empty bot username / short name): a QR of nothing and a
/// channel post pointing nowhere are failures, so both surfaces answer <c>503</c> deterministically instead of
/// returning a broken artefact.
/// </summary>
public sealed class V030bShareUnconfiguredTests : IClassFixture<NoMiniAppLinkApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly NoMiniAppLinkApiFactory _factory;

    public V030bShareUnconfiguredTests(NoMiniAppLinkApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task QrAndChannelPost_Return503_WhenTheMiniAppLinkCannotBeBuilt()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 96321);

        var category = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = "No link", slug = $"no-link-{Guid.NewGuid():N}"[..24] });
        category.EnsureSuccessStatusCode();
        var categoryId = (await category.Content.ReadFromJsonAsync<IdDto>(_json))!.Id;

        var product = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name = "No link product", price = 10m, stock = 1 });
        product.EnsureSuccessStatusCode();
        var productId = (await product.Content.ReadFromJsonAsync<IdDto>(_json))!.Id;

        using (var shopQr = await merchant.Client.GetAsync(
                   new Uri("/api/v1/merchant/qr/shop.svg", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.ServiceUnavailable, shopQr.StatusCode);
            Assert.Equal("qr_unavailable", (await shopQr.Content.ReadFromJsonAsync<ProblemDto>(_json))!.Code);
        }

        using (var productQr = await merchant.Client.GetAsync(
                   new Uri($"/api/v1/merchant/products/{productId}/qr.svg", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.ServiceUnavailable, productQr.StatusCode);
            Assert.Equal("qr_unavailable", (await productQr.Content.ReadFromJsonAsync<ProblemDto>(_json))!.Code);
        }

        using (var post = await merchant.Client.PostAsync(
                   new Uri($"/api/v1/merchant/products/{productId}/channel-post", UriKind.Relative),
                   content: null))
        {
            Assert.Equal(HttpStatusCode.ServiceUnavailable, post.StatusCode);
            Assert.Equal("share_unavailable", (await post.Content.ReadFromJsonAsync<ProblemDto>(_json))!.Code);
        }
    }

    private sealed record IdDto(Guid Id);

    private sealed record ProblemDto(int? Status, string? Code);
}

/// <summary>
/// W4 migration <c>20261207231914_AddProductDiscountBasePrice</c>, proved on a throwaway PostgreSQL 16 database:
/// purely additive (nullable column, no default, no <c>UPDATE</c> back-fill), applying twice is a no-op, and an
/// existing product comes out with a <c>NULL</c> discount base and an unchanged price.
/// </summary>
public sealed class V030bDiscountMigrationTests
{
    private const string _previousMigration = "20261207224000_AddOrderPaymentReminderSentAt";
    private const string _discountMigration = "20261207231914_AddProductDiscountBasePrice";

    private readonly ITestOutputHelper _output;

    public V030bDiscountMigrationTests(ITestOutputHelper output)
    {
        _output = output;
    }

    [PostgresFact]
    public async Task AddProductDiscountBasePrice_IsAdditiveIdempotentAndHasNoBackfill()
    {
        var baseConnectionString =
            Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable)!;
        var databaseName = $"crm_b2_migration_{Guid.NewGuid():N}";

        await CreateDatabaseAsync(baseConnectionString, databaseName).ConfigureAwait(false);

        try
        {
            var tenantId = Guid.NewGuid();
            var categoryId = Guid.NewGuid();
            var productId = Guid.NewGuid();

            var options = new DbContextOptionsBuilder<CrmDbContext>()
                .UseNpgsql(WithDatabase(baseConnectionString, databaseName))
                .Options;
            var tenantContext = new TenantContext();

            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.GetService<IMigrator>().MigrateAsync(_previousMigration).ConfigureAwait(false);
            }

            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.Database.ExecuteSqlAsync($"""
                    INSERT INTO "Tenants"
                        ("Id", "Slug", "Name", "DefaultLanguage", "Currency", "IsActive", "CreatedAt", "UpdatedAt")
                    VALUES
                        ({tenantId}, {"b2-migration-shop"}, {"B2 migration shop"}, {"fa"}, {"IRT"}, true, now(), now())
                    """).ConfigureAwait(false);

                await db.Database.ExecuteSqlAsync($"""
                    INSERT INTO "Categories"
                        ("Id", "TenantId", "Name", "Slug", "SortOrder", "IsActive", "CreatedAt", "UpdatedAt")
                    VALUES
                        ({categoryId}, {tenantId}, {"Kitchen"}, {"kitchen"}, 0, true, now(), now())
                    """).ConfigureAwait(false);

                await db.Database.ExecuteSqlAsync($"""
                    INSERT INTO "Products"
                        ("Id", "TenantId", "CategoryId", "Name", "Price", "Stock", "IsActive", "CreatedAt", "UpdatedAt")
                    VALUES
                        ({productId}, {tenantId}, {categoryId}, {"Legacy kettle"}, {250.00m}, 3, true, now(), now())
                    """).ConfigureAwait(false);
            }

            // The generated SQL is the proof: one ADD COLUMN, no UPDATE, no DEFAULT.
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                var script = db.GetService<IMigrator>()
                    .GenerateScript(_previousMigration, _discountMigration);

                _output.WriteLine(script);

                Assert.Contains("ADD \"DiscountBasePrice\"", script, StringComparison.Ordinal);
                Assert.Contains("numeric(18,2)", script, StringComparison.Ordinal);
                Assert.DoesNotContain("UPDATE ", script, StringComparison.OrdinalIgnoreCase);
                Assert.DoesNotContain("DEFAULT", script, StringComparison.OrdinalIgnoreCase);
            }

            // Apply, then apply again (a no-op): the migration is idempotent against a populated schema.
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.GetService<IMigrator>().MigrateAsync(_discountMigration).ConfigureAwait(false);
            }

            await using (var db = new CrmDbContext(options, tenantContext))
            {
                await db.GetService<IMigrator>().MigrateAsync().ConfigureAwait(false);
            }

            tenantContext.SetTenant(tenantId);
            await using (var db = new CrmDbContext(options, tenantContext))
            {
                var product = await db.Products.SingleAsync(p => p.Id == productId).ConfigureAwait(false);
                Assert.Null(product.DiscountBasePrice);
                Assert.Equal(250.00m, product.Price);

                var column = await db.Database
                    .SqlQueryRaw<string>("""
                        SELECT data_type || ':' || is_nullable || ':' || numeric_precision || ':' || numeric_scale
                               || ':' || coalesce(column_default, 'no-default') AS "Value"
                        FROM information_schema.columns
                        WHERE table_name = 'Products' AND column_name = 'DiscountBasePrice'
                        """)
                    .SingleAsync()
                    .ConfigureAwait(false);

                Assert.Equal("numeric:YES:18:2:no-default", column);
            }
        }
        finally
        {
            await DropDatabaseAsync(baseConnectionString, databaseName).ConfigureAwait(false);
        }
    }

    private static string WithDatabase(string connectionString, string databaseName)
    {
        var builder = new DbConnectionStringBuilder { ConnectionString = connectionString };
        builder["Database"] = databaseName;
        return builder.ConnectionString;
    }

    private static async Task CreateDatabaseAsync(string connectionString, string databaseName)
    {
        var builder = new DbConnectionStringBuilder { ConnectionString = connectionString };
        builder["Database"] = "postgres";

        await using var connection = new NpgsqlConnection(builder.ConnectionString);
        await connection.OpenAsync().ConfigureAwait(false);

        await using var command = connection.CreateCommand();
        command.CommandText = $"CREATE DATABASE \"{databaseName}\"";
        await command.ExecuteNonQueryAsync().ConfigureAwait(false);
    }

    private static async Task DropDatabaseAsync(string connectionString, string databaseName)
    {
        var builder = new DbConnectionStringBuilder { ConnectionString = connectionString };
        builder["Database"] = "postgres";

        await using var connection = new NpgsqlConnection(builder.ConnectionString);
        await connection.OpenAsync().ConfigureAwait(false);

        await using (var terminate = connection.CreateCommand())
        {
            terminate.CommandText =
                "SELECT pg_terminate_backend(pid) FROM pg_stat_activity " +
                $"WHERE datname = '{databaseName}' AND pid <> pg_backend_pid()";
            await terminate.ExecuteNonQueryAsync().ConfigureAwait(false);
        }

        await using var drop = connection.CreateCommand();
        drop.CommandText = $"DROP DATABASE IF EXISTS \"{databaseName}\"";
        await drop.ExecuteNonQueryAsync().ConfigureAwait(false);
    }
}
