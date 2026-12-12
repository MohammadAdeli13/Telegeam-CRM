using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.3.0-a1 — the merchant product spec sheet. <c>Sku</c> is unique per shop (and free in another
/// shop), <c>CostPrice</c>/<c>Sku</c> never appear in a storefront response, the specification rows
/// round-trip trimmed and in order, an invalid row is a 400 validation problem, and a currency
/// change converts the cost price with the same ratio and rounding as the price.
/// </summary>
public sealed class V030aProductSpecSheetTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public V030aProductSpecSheetTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task Create_WithADuplicateSkuInTheSameShop_Returns409SkuTaken()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96101);
        var categoryId = await CreateCategoryAsync(tenant.Client);

        var first = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name = "First", price = 10m, stock = 1, sku = "SKU-1" });
        Assert.Equal(HttpStatusCode.Created, first.StatusCode);

        var duplicate = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name = "Second", price = 10m, stock = 1, sku = "SKU-1" });

        Assert.Equal(HttpStatusCode.Conflict, duplicate.StatusCode);
        var problem = await duplicate.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("sku_taken", problem!.Code);
    }

    [PostgresFact]
    public async Task Patch_ToADuplicateSku_Returns409SkuTaken()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96102);
        var categoryId = await CreateCategoryAsync(tenant.Client);

        var first = await CreateProductAsync(tenant.Client, categoryId, "First", sku: "SKU-A");
        var second = await CreateProductAsync(tenant.Client, categoryId, "Second", sku: "SKU-B");

        var response = await tenant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{second.Id}", UriKind.Relative),
            new { sku = "SKU-A" });

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("sku_taken", problem!.Code);

        // The refused patch wrote nothing.
        var unchanged = await tenant.Client.GetFromJsonAsync<ProductDto>(
            new Uri($"/api/v1/merchant/products/{second.Id}", UriKind.Relative), _json);
        Assert.Equal("SKU-B", unchanged!.Sku);
        Assert.Equal("SKU-A", (await tenant.Client.GetFromJsonAsync<ProductDto>(
            new Uri($"/api/v1/merchant/products/{first.Id}", UriKind.Relative), _json))!.Sku);
    }

    [PostgresFact]
    public async Task Sku_IsScopedToTheTenant_SoAnotherShopMayReuseIt()
    {
        var first = await MerchantTestClient.CreateAsync(_factory, 96103);
        var second = await MerchantTestClient.CreateAsync(_factory, 96104);

        var firstCategory = await CreateCategoryAsync(first.Client);
        var secondCategory = await CreateCategoryAsync(second.Client);

        var firstOk = await first.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId = firstCategory, name = "Shared SKU A", price = 10m, stock = 1, sku = "SHARED-1" });
        Assert.Equal(HttpStatusCode.Created, firstOk.StatusCode);

        var secondOk = await second.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId = secondCategory, name = "Shared SKU B", price = 10m, stock = 1, sku = "SHARED-1" });
        Assert.Equal(HttpStatusCode.Created, secondOk.StatusCode);
    }

    [PostgresFact]
    public async Task MerchantOnlyFields_AreAbsentFromEveryStorefrontProductResponse()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96105);
        var categoryId = await CreateCategoryAsync(tenant.Client);

        var product = await CreateProductAsync(
            tenant.Client,
            categoryId,
            "Secret margins",
            sku: "COST-1",
            costPrice: 12.34m);

        // The merchant sees both fields ...
        var merchantJson = await tenant.Client.GetStringAsync(
            new Uri($"/api/v1/merchant/products/{product.Id}", UriKind.Relative));
        Assert.Contains("\"costPrice\":12.34", merchantJson, StringComparison.Ordinal);
        Assert.Contains("\"sku\":\"COST-1\"", merchantJson, StringComparison.Ordinal);

        using var anon = _factory.CreateClient();

        var listJson = await anon.GetStringAsync(
            new Uri($"/api/v1/storefront/{tenant.Slug}/products", UriKind.Relative));
        Assert.DoesNotContain("costPrice", listJson, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("\"sku\"", listJson, StringComparison.OrdinalIgnoreCase);

        var detailJson = await anon.GetStringAsync(
            new Uri($"/api/v1/storefront/{tenant.Slug}/products/{product.Id}", UriKind.Relative));
        Assert.DoesNotContain("costPrice", detailJson, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("\"sku\"", detailJson, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// Contract §2.7 names cart validation, the customer's order list and order detail in addition to
    /// the catalog list and the PDP covered above. Each is checked as raw JSON, not through a DTO, so a
    /// field added to a DTO later would still fail here. The sixth response, prepared-share, is
    /// structurally safe: <c>PreparedShareDto</c> carries only <c>PreparedMessageId</c>/<c>ExpiresAt</c>.
    /// </summary>
    [PostgresFact]
    public async Task MerchantOnlyFields_AreAbsentFromCartAndOrderResponses()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96107);
        var categoryId = await CreateCategoryAsync(tenant.Client);
        var product = await CreateProductAsync(
            tenant.Client,
            categoryId,
            "Secret cart product",
            sku: "CART-1",
            costPrice: 7.77m);

        using var customer = _factory.CreateClient();
        using var login = await customer.PostAsJsonAsync(
            new Uri("/api/v1/auth/telegram", UriKind.Relative),
            new { initData = InitDataBuilder.Build(telegramUserId: 96107) });
        login.EnsureSuccessStatusCode();
        using var authBody = JsonDocument.Parse(await login.Content.ReadAsStringAsync());
        customer.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue(
            "Bearer",
            authBody.RootElement.GetProperty("accessToken").GetString());

        using var cartResponse = await customer.PostAsJsonAsync(
            new Uri($"/api/v1/storefront/{tenant.Slug}/cart/validate", UriKind.Relative),
            new { items = new[] { new { productId = product.Id, quantity = 1 } } });
        Assert.Equal(HttpStatusCode.OK, cartResponse.StatusCode);
        AssertNoMerchantFields(await cartResponse.Content.ReadAsStringAsync());

        var addressId = await CustomerAddressTestData.CreateAsync(customer, tenant.Slug);
        using var orderRequest = new HttpRequestMessage(
            HttpMethod.Post,
            new Uri($"/api/v1/storefront/{tenant.Slug}/orders", UriKind.Relative))
        {
            Content = JsonContent.Create(new
            {
                items = new[] { new { productId = product.Id, quantity = 1 } },
                addressId,
                phone = StorefrontOrderTestData.BuyerPhone,
            }),
        };
        orderRequest.Headers.Add("Idempotency-Key", $"leak-{Guid.NewGuid():N}");

        using var orderResponse = await customer.SendAsync(orderRequest);
        Assert.Equal(HttpStatusCode.Created, orderResponse.StatusCode);
        var orderJson = await orderResponse.Content.ReadAsStringAsync();
        AssertNoMerchantFields(orderJson);

        using var orderBody = JsonDocument.Parse(orderJson);
        var orderId = orderBody.RootElement.GetProperty("id").GetGuid();

        AssertNoMerchantFields(await customer.GetStringAsync(
            new Uri($"/api/v1/storefront/{tenant.Slug}/orders/{orderId}", UriKind.Relative)));
        AssertNoMerchantFields(await customer.GetStringAsync(
            new Uri($"/api/v1/storefront/{tenant.Slug}/orders", UriKind.Relative)));
    }

    private static void AssertNoMerchantFields(string json)
    {
        Assert.DoesNotContain("costPrice", json, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("\"sku\"", json, StringComparison.OrdinalIgnoreCase);
    }

    [PostgresFact]
    public async Task Specifications_RoundTripTrimmedAndInTheMerchantsOrder()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96106);
        var categoryId = await CreateCategoryAsync(tenant.Client);

        var created = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new
            {
                categoryId,
                name = "Spec sheet kettle",
                price = 10m,
                stock = 1,
                specifications = new[]
                {
                    new { key = " Material ", value = " Steel " },
                    new { key = "Capacity", value = "1.7 L" },
                    new { key = "Color", value = "Matte black" },
                },
            });

        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var product = await created.Content.ReadFromJsonAsync<ProductDto>(_json);

        Assert.Equal(3, product!.Specifications.Count);
        Assert.Equal("Material", product.Specifications[0].Key);
        Assert.Equal("Steel", product.Specifications[0].Value);
        Assert.Equal("Capacity", product.Specifications[1].Key);
        Assert.Equal("1.7 L", product.Specifications[1].Value);
        Assert.Equal("Color", product.Specifications[2].Key);

        // The order survives a re-read (it is stored, not re-derived).
        var reread = await tenant.Client.GetFromJsonAsync<ProductDto>(
            new Uri($"/api/v1/merchant/products/{product.Id}", UriKind.Relative), _json);
        Assert.Equal(
            ["Material", "Capacity", "Color"],
            reread!.Specifications.Select(s => s.Key));

        // PATCH with a list replaces it; PATCH without the field leaves it untouched.
        var replaced = await tenant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{product.Id}", UriKind.Relative),
            new { specifications = new[] { new { key = "Only", value = "One" } } });
        Assert.Equal(HttpStatusCode.OK, replaced.StatusCode);
        Assert.Single((await replaced.Content.ReadFromJsonAsync<ProductDto>(_json))!.Specifications);

        var untouched = await tenant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{product.Id}", UriKind.Relative),
            new { name = "Renamed kettle" });
        Assert.Equal(HttpStatusCode.OK, untouched.StatusCode);
        Assert.Single((await untouched.Content.ReadFromJsonAsync<ProductDto>(_json))!.Specifications);

        // An empty array clears the sheet.
        var cleared = await tenant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{product.Id}", UriKind.Relative),
            new { specifications = Array.Empty<object>() });
        Assert.Equal(HttpStatusCode.OK, cleared.StatusCode);
        Assert.Empty((await cleared.Content.ReadFromJsonAsync<ProductDto>(_json))!.Specifications);
    }

    [PostgresFact]
    public async Task Specifications_BeyondTheCaps_Return400ValidationProblems()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96107);
        var categoryId = await CreateCategoryAsync(tenant.Client);

        // 31 rows.
        var tooMany = await PostWithSpecificationsAsync(
            tenant.Client,
            categoryId,
            Enumerable.Range(1, 31).Select(i => new { key = $"K{i}", value = $"V{i}" }).ToArray());
        Assert.Equal(HttpStatusCode.BadRequest, tooMany.StatusCode);
        Assert.Contains("at most 30 rows", await tooMany.Content.ReadAsStringAsync(), StringComparison.Ordinal);

        // A 65-character key.
        var longKey = await PostWithSpecificationsAsync(
            tenant.Client,
            categoryId,
            [new { key = new string('k', 65), value = "v" }]);
        Assert.Equal(HttpStatusCode.BadRequest, longKey.StatusCode);
        Assert.Contains("at most 64 characters", await longKey.Content.ReadAsStringAsync(), StringComparison.Ordinal);

        // A 513-character value.
        var longValue = await PostWithSpecificationsAsync(
            tenant.Client,
            categoryId,
            [new { key = "k", value = new string('v', 513) }]);
        Assert.Equal(HttpStatusCode.BadRequest, longValue.StatusCode);
        Assert.Contains("at most 512 characters", await longValue.Content.ReadAsStringAsync(), StringComparison.Ordinal);

        // A blank key.
        var blankKey = await PostWithSpecificationsAsync(
            tenant.Client,
            categoryId,
            [new { key = "   ", value = "v" }]);
        Assert.Equal(HttpStatusCode.BadRequest, blankKey.StatusCode);
        Assert.Contains("needs a key", await blankKey.Content.ReadAsStringAsync(), StringComparison.Ordinal);

        // A blank value.
        var blankValue = await PostWithSpecificationsAsync(
            tenant.Client,
            categoryId,
            [new { key = "k", value = "  " }]);
        Assert.Equal(HttpStatusCode.BadRequest, blankValue.StatusCode);
        Assert.Contains("needs a value", await blankValue.Content.ReadAsStringAsync(), StringComparison.Ordinal);
    }

    [PostgresFact]
    public async Task Patch_ClearsSkuAndCostPrice_AndKeepsTheOtherScalars()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96108);
        var categoryId = await CreateCategoryAsync(tenant.Client);

        var product = await CreateProductAsync(tenant.Client, categoryId, "Clearable", sku: "CLEAR-1", costPrice: 5m);
        Assert.Equal(5m, product.CostPrice);

        var cleared = await tenant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{product.Id}", UriKind.Relative),
            new { clearSku = true, clearCostPrice = true });

        Assert.Equal(HttpStatusCode.OK, cleared.StatusCode);
        var updated = await cleared.Content.ReadFromJsonAsync<ProductDto>(_json);
        Assert.Null(updated!.Sku);
        Assert.Null(updated.CostPrice);
        Assert.Equal(10m, updated.Price);
    }

    [PostgresFact]
    public async Task CurrencyChange_ConvertsCostPriceWithTheSameRatioAndRounding_AndLeavesNullAlone()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96109);
        var categoryId = await CreateCategoryAsync(tenant.Client);

        var withCost = await CreateProductAsync(
            tenant.Client,
            categoryId,
            "Costed",
            price: 1234.50m,
            sku: null,
            costPrice: 1234.50m);

        var withoutCost = await CreateProductAsync(tenant.Client, categoryId, "Uncosted", price: 1235m);

        var apply = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/shop/change-currency", UriKind.Relative),
            new { fromCurrency = "IRR", targetCurrency = "IRT", mode = "AutoFixedRatio" });

        Assert.Equal(HttpStatusCode.OK, apply.StatusCode);

        var costed = await tenant.Client.GetFromJsonAsync<ProductDto>(
            new Uri($"/api/v1/merchant/products/{withCost.Id}", UriKind.Relative), _json);
        var uncosted = await tenant.Client.GetFromJsonAsync<ProductDto>(
            new Uri($"/api/v1/merchant/products/{withoutCost.Id}", UriKind.Relative), _json);

        // 1234.50 IRR × 0.1 = 123.45, rounded to the 1-step grid, exactly like Price.
        Assert.Equal(123m, costed!.Price);
        Assert.Equal(123m, costed.CostPrice);

        // 1235 IRR × 0.1 = 123.5 → 124 (away from zero), and a null cost stays null.
        Assert.Equal(124m, uncosted!.Price);
        Assert.Null(uncosted.CostPrice);
    }

    [PostgresFact]
    public async Task ConcurrentCreates_WithTheSameSku_NeverReturn500_AndOnlyOneWins()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96110);
        var categoryId = await CreateCategoryAsync(tenant.Client);

        // Six simultaneous writes of the same SKU: some lose the friendly pre-check, the rest must be
        // caught by the unique index and translated to the same 409 — never a 500.
        var responses = await Task.WhenAll(
            Enumerable.Range(0, 6).Select(index => tenant.Client.PostAsJsonAsync(
                new Uri("/api/v1/merchant/products", UriKind.Relative),
                new { categoryId, name = $"Racer {index}", price = 10m, stock = 1, sku = "RACE-1" })));

        Assert.All(responses, response => Assert.True(
            response.StatusCode is HttpStatusCode.Created or HttpStatusCode.Conflict,
            $"Unexpected status {(int)response.StatusCode} ({response.StatusCode})."));

        Assert.Single(responses, response => response.StatusCode == HttpStatusCode.Created);

        foreach (var rejected in responses.Where(r => r.StatusCode == HttpStatusCode.Conflict))
        {
            var problem = await rejected.Content.ReadFromJsonAsync<ProblemDto>(_json);
            Assert.Equal("sku_taken", problem!.Code);
        }

        // Exactly one product owns the SKU.
        var list = await tenant.Client.GetFromJsonAsync<PagedDto<ProductDto>>(
            new Uri($"/api/v1/merchant/products?page=1&pageSize=50", UriKind.Relative), _json);
        Assert.Single(list!.Items, p => string.Equals(p.Sku, "RACE-1", StringComparison.Ordinal));
    }

    [PostgresFact]
    public async Task StorefrontDetail_CarriesTheRootFirstCategoryPath_AndTheSpecSheetInTheMerchantsOrder()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96111);

        var root = await CreateCategoryAsync(tenant.Client, "Clothing");
        var child = await CreateCategoryAsync(tenant.Client, "Shoes", root.Id);
        var grandchild = await CreateCategoryAsync(tenant.Client, "Sneakers", child.Id);

        var created = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new
            {
                categoryId = grandchild.Id,
                name = "Leather sneaker",
                price = 250m,
                stock = 4,
                sku = "  sneaker-7  ",
                costPrice = 190.55m,
                specifications = new[]
                {
                    new { key = " upper", value = " Leather " },
                    new { key = "Sole", value = "Rubber" },
                    new { key = "Sizes", value = "40 - 45" },
                },
            });
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var product = await created.Content.ReadFromJsonAsync<ProductDto>(_json);

        using var anon = _factory.CreateClient();
        var detailJson = await anon.GetStringAsync(
            new Uri($"/api/v1/storefront/{tenant.Slug}/products/{product!.Id}", UriKind.Relative));
        var detail = JsonSerializer.Deserialize<StorefrontProductDetailDto>(detailJson, _json);

        // Root-first, last element = the product's own category.
        Assert.Equal(3, detail!.CategoryPath.Count);
        Assert.Equal([root.Id, child.Id, grandchild.Id], detail.CategoryPath.Select(c => c.Id));
        Assert.Equal(["Clothing", "Shoes", "Sneakers"], detail.CategoryPath.Select(c => c.Name));
        Assert.Null(detail.CategoryPath[0].ParentCategoryId);
        Assert.Equal(root.Id, detail.CategoryPath[1].ParentCategoryId);
        Assert.Equal(child.Id, detail.CategoryPath[2].ParentCategoryId);

        // The sheet keeps the merchant's order and is trimmed exactly like the merchant read.
        Assert.Equal(["upper", "Sole", "Sizes"], detail.Specifications.Select(s => s.Key));
        Assert.Equal(["Leather", "Rubber", "40 - 45"], detail.Specifications.Select(s => s.Value));

        // Hard storefront-leak rule (§2.7): the raw JSON carries neither merchant-only scalar.
        Assert.DoesNotContain("costPrice", detailJson, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("\"sku\"", detailJson, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("\"categoryPath\":[", detailJson, StringComparison.Ordinal);
        Assert.Contains("\"specifications\":[", detailJson, StringComparison.Ordinal);
    }

    [PostgresFact]
    public async Task StorefrontDetail_ForAProductWithNoSpecSheet_ReturnsAnEmptyArray()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96112);

        var root = await CreateCategoryAsync(tenant.Client, "Plain");
        var product = await CreateProductAsync(tenant.Client, root.Id, "No sheet here");

        using var anon = _factory.CreateClient();
        var detailJson = await anon.GetStringAsync(
            new Uri($"/api/v1/storefront/{tenant.Slug}/products/{product.Id}", UriKind.Relative));

        // An absent sheet is `[]`, never null and never omitted.
        Assert.Contains("\"specifications\":[]", detailJson, StringComparison.Ordinal);
        var detail = JsonSerializer.Deserialize<StorefrontProductDetailDto>(detailJson, _json);
        Assert.Empty(detail!.Specifications);

        // A root category is a one-element path.
        Assert.Equal([root.Id], detail.CategoryPath.Select(c => c.Id));
    }

    [PostgresFact]
    public async Task Sku_IsStoredUppercase_SoTheUniqueIndexIsCaseInsensitive()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96113);
        var categoryId = (await CreateCategoryAsync(tenant.Client, "Skus")).Id;

        var created = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name = "Cased", price = 10m, stock = 1, sku = "  abc-1  " });
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);

        var product = await created.Content.ReadFromJsonAsync<ProductDto>(_json);
        Assert.Equal("ABC-1", product!.Sku);

        // A differently cased variant collides with the stored uppercase value.
        var duplicate = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name = "Cased again", price = 10m, stock = 1, sku = "aBc-1" });
        Assert.Equal(HttpStatusCode.Conflict, duplicate.StatusCode);
        var problem = await duplicate.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("sku_taken", problem!.Code);
    }

    /// <summary>
    /// The live-production bug that started v0.3.0-b4: a category choice definition and the
    /// product's selected values must survive save → re-read → storefront PDP, in order.
    /// A unit/E2E-only proof is not enough: this is the persistence contract.
    /// </summary>
    private static readonly string[] _choiceOptions = ["آبی", "سبز", "سفید"];
    private static readonly string[] _selectedOptions = ["آبی", "سبز"];
    private static readonly string[] _rowKeys = ["جنس", "رنگ"];
    private static readonly string[] _rejectedOptions = ["قرمز"];

    [PostgresFact]
    public async Task ChoiceSpecifications_PersistThroughCategoryProductAndStorefrontPdp()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96108);
        var categoryResponse = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new
            {
                name = "Choice ware",
                slug = $"choice-{Guid.NewGuid():N}"[..20],
                specificationTemplate = new object[]
                {
                    new { key = "جنس", type = "text", options = Array.Empty<string>() },
                    new { key = "رنگ", type = "choice", options = _choiceOptions },
                },
            });
        Assert.Equal(HttpStatusCode.Created, categoryResponse.StatusCode);
        var category = await categoryResponse.Content.ReadFromJsonAsync<CategoryDto>(_json);

        // Re-read the category: the type and option order came back from PostgreSQL, not the request.
        var categoryDetail = await tenant.Client.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/merchant/categories/{category!.Id}", UriKind.Relative), _json);
        var template = categoryDetail.GetProperty("effectiveSpecificationTemplate");
        Assert.Equal("choice", template[1].GetProperty("type").GetString());
        Assert.Equal(_choiceOptions,
            template[1].GetProperty("options").EnumerateArray().Select(o => o.GetString()));

        var created = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new
            {
                categoryId = category.Id,
                name = "Choice mug",
                price = 10m,
                stock = 3,
                specifications = new object[]
                {
                    new { key = "جنس", value = "سرامیک" },
                    new { key = "رنگ", value = "سبز، آبی", values = _selectedOptions },
                },
            });
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);

        var reread = await tenant.Client.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/merchant/products/{(await ReadJsonAsync(created)).GetProperty("id").GetGuid()}", UriKind.Relative), _json);
        var rows = reread.GetProperty("specifications");
        Assert.Equal(_rowKeys, rows.EnumerateArray().Select(r => r.GetProperty("key").GetString()));
        // The merchant's selection order is preserved, and the display string is derived from it.
        Assert.Equal(_selectedOptions,
            rows[1].GetProperty("values").EnumerateArray().Select(v => v.GetString()));
        Assert.Equal("آبی، سبز", rows[1].GetProperty("value").GetString());

        // The storefront PDP projects the same selections to anonymous buyers.
        using var anon = _factory.CreateClient();
        var pdp = await anon.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/storefront/{tenant.Slug}/products/{reread.GetProperty("id").GetGuid()}", UriKind.Relative), _json);
        var pdpRows = pdp.GetProperty("specifications");
        Assert.Equal(_selectedOptions,
            pdpRows[1].GetProperty("values").EnumerateArray().Select(v => v.GetString()));

        // An option that is not part of the category definition cannot be stored.
        var rejected = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new
            {
                categoryId = category.Id,
                name = "Bad choice mug",
                price = 10m,
                stock = 1,
                specifications = new object[]
                {
                    new { key = "رنگ", value = "قرمز", values = _rejectedOptions },
                },
            });
        Assert.Equal(HttpStatusCode.UnprocessableEntity, rejected.StatusCode);
        Assert.Equal("spec_option_invalid", (await rejected.Content.ReadFromJsonAsync<ProblemDto>(_json))!.Code);
    }

    private static async Task<JsonElement> ReadJsonAsync(HttpResponseMessage response) =>
        JsonSerializer.Deserialize<JsonElement>(await response.Content.ReadAsStringAsync(), _json);

    private static async Task<HttpResponseMessage> PostWithSpecificationsAsync(
        HttpClient client,
        Guid categoryId,
        object[] specifications) =>
        await client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new
            {
                categoryId,
                name = $"Spec cap {Guid.NewGuid():N}"[..24],
                price = 10m,
                stock = 1,
                specifications,
            });

    private static async Task<Guid> CreateCategoryAsync(HttpClient client)
    {
        var category = await CreateCategoryAsync(client, "Catalog");
        return category.Id;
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

    private static async Task<ProductDto> CreateProductAsync(
        HttpClient client,
        Guid categoryId,
        string name,
        decimal price = 10m,
        string? sku = null,
        decimal? costPrice = null)
    {
        var response = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId, name, price, stock = 5, sku, costPrice });

        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<ProductDto>(_json))!;
    }

    private sealed record PagedDto<T>(List<T> Items, int Total, int Page, int PageSize);

    private sealed record CategoryDto(Guid Id, string Name, string Slug, Guid? ParentCategoryId);

    private sealed record StorefrontCategoryDto(
        Guid Id,
        string Name,
        string? NameEn,
        string Slug,
        int SortOrder,
        Guid? ParentCategoryId);

    private sealed record StorefrontProductDetailDto(
        Guid Id,
        Guid CategoryId,
        string Name,
        string ShortId,
        List<StorefrontCategoryDto> CategoryPath,
        List<SpecificationDto> Specifications);

    private sealed record SpecificationDto(string Key, string Value);

    private sealed record ProductDto(
        Guid Id,
        string Name,
        decimal Price,
        decimal? CostPrice,
        string? Sku,
        List<SpecificationDto> Specifications);

    private sealed record ProblemDto(string? Title, int? Status, string? Code);
}
