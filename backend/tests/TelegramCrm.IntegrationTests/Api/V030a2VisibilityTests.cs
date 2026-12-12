using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

public sealed class V030a2VisibilityTests(CrmApiFactory factory) : IClassFixture<CrmApiFactory>
{
    [PostgresFact]
    public async Task DeactivationAtEveryLevel_SuppressesSubtreeBeforeAllFiltersAndPaging_AndReactivationRestores()
    {
        var merchant = await MerchantTestClient.CreateAsync(factory, 96403);
        using var client = merchant.Client;
        var root = await CreateCategoryAsync(client, "root");
        var middle = await CreateCategoryAsync(client, "middle", root);
        var leaf = await CreateCategoryAsync(client, "leaf", middle);
        var other = await CreateCategoryAsync(client, "other");
        var categories = new[] { root, middle, leaf };
        var products = new List<Guid>();
        foreach (var category in categories.Append(other))
        {
            products.Add(await CreateProductAsync(client, category));
        }
        var prefix = $"/api/v1/storefront/{merchant.Slug}";
        var filters = new[] { "", "q=Sentinel", "inStockOnly=true", "onSaleOnly=true", "minPrice=10", "maxPrice=30",
            "q=Sentinel&inStockOnly=true&onSaleOnly=true&minPrice=10&maxPrice=30" };
        var sorts = new[] { "", "newest", "price_asc", "price_desc", "discount_desc" };
        for (var level = 0; level < categories.Length; level++)
        {
            using var deactivate = await client.PatchAsJsonAsync(new Uri($"/api/v1/merchant/categories/{categories[level]}", UriKind.Relative), new { isActive = false });
            deactivate.EnsureSuccessStatusCode();
            var publicCategories = await GetAsync(client, prefix + "/categories");
            Assert.Equal(level + 1, publicCategories.GetArrayLength());
            Assert.All(categories.Skip(level), id => Assert.DoesNotContain(publicCategories.EnumerateArray(), c => c.GetProperty("id").GetGuid() == id));
            foreach (var filter in filters)
            {
                foreach (var sort in sorts)
                {
                    var body = await GetAsync(client, prefix + $"/products?{filter}&sortBy={sort}&pageSize=1&page=1");
                    Assert.Equal(level + 1, body.GetProperty("total").GetInt32());
                    Assert.Single(body.GetProperty("items").EnumerateArray());
                    Assert.DoesNotContain(body.GetProperty("items").EnumerateArray(), p => products.Skip(level).Take(3 - level).Contains(p.GetProperty("id").GetGuid()));
                }
            }
            foreach (var id in categories.Skip(level))
            {
                var hidden = await GetAsync(client, prefix + $"/products?categoryId={id}");
                Assert.Equal(0, hidden.GetProperty("total").GetInt32());
                Assert.Empty(hidden.GetProperty("items").EnumerateArray());
            }
            var beyond = await GetAsync(client, prefix + $"/products?page=2&pageSize={level + 1}");
            Assert.Equal(level + 1, beyond.GetProperty("total").GetInt32());
            Assert.Empty(beyond.GetProperty("items").EnumerateArray());
            foreach (var product in products.Skip(level).Take(3 - level))
            {
                using var pdp = await client.GetAsync(new Uri(prefix + $"/products/{product}", UriKind.Relative));
                await AssertProblemAsync(pdp, HttpStatusCode.NotFound, "product_not_found");
                Assert.DoesNotContain("Sentinel", await pdp.Content.ReadAsStringAsync(), StringComparison.Ordinal);
            }
            var merchantProducts = await GetAsync(client, "/api/v1/merchant/products");
            Assert.Equal(4, merchantProducts.GetProperty("total").GetInt32());
            Assert.All(merchantProducts.GetProperty("items").EnumerateArray(), p => Assert.True(p.GetProperty("isActive").GetBoolean()));
            using var reactivate = await client.PatchAsJsonAsync(new Uri($"/api/v1/merchant/categories/{categories[level]}", UriKind.Relative), new { isActive = true });
            reactivate.EnsureSuccessStatusCode();
            Assert.Equal(4, (await GetAsync(client, prefix + "/products")).GetProperty("total").GetInt32());
            Assert.Equal(4, (await GetAsync(client, prefix + "/categories")).GetArrayLength());
            Assert.Equal(3, (await GetAsync(client, prefix + $"/products?categoryId={root}")).GetProperty("total").GetInt32());
            var pdpRestored = await GetAsync(client, prefix + $"/products/{products[2]}");
            Assert.Equal(3, pdpRestored.GetProperty("categoryPath").GetArrayLength());
        }
    }

    [PostgresFact]
    public async Task StaleCart_CheckoutAndShare_MaskHiddenValues_WithoutStockOrderOrSenderSideEffects()
    {
        var merchant = await MerchantTestClient.CreateAsync(factory, 96404);
        using var client = merchant.Client;
        var root = await CreateCategoryAsync(client, "hidden-root");
        var middle = await CreateCategoryAsync(client, "hidden-middle", root);
        var leaf = await CreateCategoryAsync(client, "hidden-leaf", middle);
        var product = await CreateProductAsync(client, leaf);
        var prefix = $"/api/v1/storefront/{merchant.Slug}";
        using var shipping = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/shipping-methods", UriKind.Relative),
            new { name = "Digital", price = 0, requiresAddress = false });
        shipping.EnsureSuccessStatusCode();
        var shippingId = (await JsonAsync(shipping)).GetProperty("id").GetGuid();
        var cart = new { items = new[] { new { productId = product, quantity = 1 } }, shippingMethodId = shippingId };
        var checkoutBody = new
        {
            items = new[] { new { productId = product, quantity = 1 } },
            shippingMethodId = shippingId,
            phone = StorefrontOrderTestData.BuyerPhone,
        };
        using var valid = await client.PostAsJsonAsync(new Uri(prefix + "/cart/validate", UriKind.Relative), cart);
        Assert.True((await JsonAsync(valid)).GetProperty("isValid").GetBoolean());
        var before = (await GetAsync(client, "/api/v1/merchant/orders")).GetProperty("total").GetInt32();
        using var deactivate = await client.PatchAsJsonAsync(new Uri($"/api/v1/merchant/categories/{root}", UriKind.Relative), new { isActive = false });
        deactivate.EnsureSuccessStatusCode();
        using var validation = await client.PostAsJsonAsync(new Uri(prefix + "/cart/validate", UriKind.Relative), cart);
        Assert.Equal(HttpStatusCode.OK, validation.StatusCode);
        var line = (await JsonAsync(validation)).GetProperty("items")[0];
        Assert.Equal("product_not_available", line.GetProperty("issue").GetString());
        Assert.DoesNotContain("productName", line.EnumerateObject().Select(p => p.Name), StringComparer.OrdinalIgnoreCase);
        Assert.Equal(0m, line.GetProperty("unitPrice").GetDecimal());
        Assert.Equal(0, line.GetProperty("availableStock").GetInt32());
        Assert.DoesNotContain("Sentinel", await validation.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        using var checkout = new HttpRequestMessage(HttpMethod.Post, new Uri(prefix + "/orders", UriKind.Relative))
        {
            Content = JsonContent.Create(checkoutBody),
        };
        checkout.Headers.Add("Idempotency-Key", Guid.NewGuid().ToString());
        using var rejected = await client.SendAsync(checkout);
        await AssertProblemAsync(rejected, HttpStatusCode.UnprocessableEntity, "product_not_available");
        Assert.DoesNotContain("Sentinel", await rejected.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        Assert.Equal(before, (await GetAsync(client, "/api/v1/merchant/orders")).GetProperty("total").GetInt32());
        Assert.Equal(7, (await GetAsync(client, $"/api/v1/merchant/products/{product}")).GetProperty("stock").GetInt32());
        var sends = factory.PreparedMessageSender.Commands.Count;
        using var share = await client.PostAsJsonAsync(new Uri("/api/v1/telegram/prepared-share", UriKind.Relative),
            new { kind = "product", shopSlug = merchant.Slug, productId = product });
        await AssertProblemAsync(share, HttpStatusCode.NotFound, "product_not_found");
        Assert.Equal(sends, factory.PreparedMessageSender.Commands.Count);
        Assert.DoesNotContain("Sentinel", await share.Content.ReadAsStringAsync(), StringComparison.Ordinal);
    }

    [PostgresFact]
    public async Task ForeignCategoryAndProduct_ReadAndPatch_Are404Never403()
    {
        var a = await MerchantTestClient.CreateAsync(factory, 96405);
        var b = await MerchantTestClient.CreateAsync(factory, 96406);
        using var first = a.Client;
        using var second = b.Client;
        var category = await CreateCategoryAsync(first, "foreign");
        var product = await CreateProductAsync(first, category);
        foreach (var (path, code) in new[] { ($"categories/{category}", "category_not_found"), ($"products/{product}", "product_not_found") })
        {
            using var read = await second.GetAsync(new Uri("/api/v1/merchant/" + path, UriKind.Relative));
            await AssertProblemAsync(read, HttpStatusCode.NotFound, code);
            using var patch = await second.PatchAsJsonAsync(new Uri("/api/v1/merchant/" + path, UriKind.Relative), new { name = "Intruder" });
            await AssertProblemAsync(patch, HttpStatusCode.NotFound, code);
        }
        using var publicPdp = await second.GetAsync(new Uri($"/api/v1/storefront/{b.Slug}/products/{product}", UriKind.Relative));
        await AssertProblemAsync(publicPdp, HttpStatusCode.NotFound, "product_not_found");
        var list = await GetAsync(second, $"/api/v1/storefront/{b.Slug}/products?categoryId={category}");
        Assert.Equal(0, list.GetProperty("total").GetInt32());
    }

    private static async Task<Guid> CreateCategoryAsync(HttpClient client, string slug, Guid? parent = null)
    {
        using var response = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = slug, slug, parentCategoryId = parent });
        response.EnsureSuccessStatusCode();
        return (await JsonAsync(response)).GetProperty("id").GetGuid();
    }

    private static async Task<Guid> CreateProductAsync(HttpClient client, Guid category)
    {
        using var response = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { name = "Sentinel secret", categoryId = category, price = 17.23m, compareAtPrice = 50m, stock = 7 });
        response.EnsureSuccessStatusCode();
        return (await JsonAsync(response)).GetProperty("id").GetGuid();
    }

    private static async Task<JsonElement> GetAsync(HttpClient client, string path)
    {
        using var response = await client.GetAsync(new Uri(path, UriKind.Relative));
        response.EnsureSuccessStatusCode();
        return await JsonAsync(response);
    }

    private static async Task<JsonElement> JsonAsync(HttpResponseMessage response) =>
        JsonSerializer.Deserialize<JsonElement>(await response.Content.ReadAsStringAsync());

    private static async Task AssertProblemAsync(HttpResponseMessage response, HttpStatusCode status, string code)
    {
        Assert.Equal(status, response.StatusCode);
        Assert.Equal(code, (await JsonAsync(response)).GetProperty("code").GetString());
    }
}
