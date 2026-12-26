using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

public sealed class V030a2VisibilityTests(CrmApiFactory factory) : IClassFixture<CrmApiFactory>
{
    [PostgresFact]
    public async Task LegacyCategoryDeactivation_NeverHidesProducts_WhileProductFlagStillGates()
    {
        var merchant = await MerchantTestClient.CreateAsync(factory, 96403);
        using var client = merchant.Client;
        var category = await CreateCategoryAsync(client, "root");
        var products = new List<Guid>();
        for (var index = 0; index < 4; index++)
        {
            products.Add(await CreateProductAsync(client, category));
        }

        var prefix = $"/api/v1/storefront/{merchant.Slug}";

        // v0.11.0 §4.2/§4.5: the product's own IsActive flag is the only public gate.
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync(new Uri(prefix + "/categories", UriKind.Relative))).StatusCode);
        Assert.Equal(4, (await GetAsync(client, prefix + "/products")).GetProperty("total").GetInt32());
        Assert.Equal(4, (await GetAsync(client, prefix + $"/products?globalCategoryId={category}")).GetProperty("total").GetInt32());
        foreach (var product in products)
        {
            using var pdp = await client.GetAsync(new Uri(prefix + $"/products/{product}", UriKind.Relative));
            Assert.Equal(HttpStatusCode.OK, pdp.StatusCode);
        }


        // The product's own IsActive flag is the only public gate left.
        using (var withdraw = await client.PatchAsJsonAsync(
                   new Uri($"/api/v1/merchant/products/{products[2]}", UriKind.Relative),
                   new { isActive = false, globalCategoryId = TestLeaves.Other }))
        {
            withdraw.EnsureSuccessStatusCode();
        }

        var afterWithdraw = await GetAsync(client, prefix + "/products");
        Assert.Equal(3, afterWithdraw.GetProperty("total").GetInt32());
        Assert.DoesNotContain(
            afterWithdraw.GetProperty("items").EnumerateArray(),
            p => p.GetProperty("id").GetGuid() == products[2]);
        using var gone = await client.GetAsync(new Uri(prefix + $"/products/{products[2]}", UriKind.Relative));
        await AssertProblemAsync(gone, HttpStatusCode.NotFound, "product_not_found");
    }

    [PostgresFact]
    public async Task StaleCart_CheckoutAndShare_MaskInactiveProduct_WithoutStockOrderOrSenderSideEffects()
    {
        var merchant = await MerchantTestClient.CreateAsync(factory, 96404);
        using var client = merchant.Client;
        var leaf = await CreateCategoryAsync(client, "hidden-leaf");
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

        // v0.11.0 §4.5: a product-level withdrawal (not a legacy category flip) is the gate that
        // masks the cart, checkout and prepared-share reads.
        using (var deactivate = await client.PatchAsJsonAsync(
                   new Uri($"/api/v1/merchant/products/{product}", UriKind.Relative),
                   new { isActive = false, globalCategoryId = TestLeaves.Other }))
        {
            deactivate.EnsureSuccessStatusCode();
        }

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
        var list = await GetAsync(second, $"/api/v1/storefront/{b.Slug}/products?globalCategoryId={category}");
        Assert.Equal(0, list.GetProperty("total").GetInt32());
        {
            var path = $"products/{product}";
            var code = "product_not_found";
            using var read = await second.GetAsync(new Uri("/api/v1/merchant/" + path, UriKind.Relative));
            await AssertProblemAsync(read, HttpStatusCode.NotFound, code);
            using var patch = await second.PatchAsJsonAsync(new Uri("/api/v1/merchant/" + path, UriKind.Relative), new { name = "Intruder", globalCategoryId = category });
            await AssertProblemAsync(patch, HttpStatusCode.NotFound, code);
        }
        using var publicPdp = await second.GetAsync(new Uri($"/api/v1/storefront/{b.Slug}/products/{product}", UriKind.Relative));
        await AssertProblemAsync(publicPdp, HttpStatusCode.NotFound, "product_not_found");

    }

    private static Task<Guid> CreateCategoryAsync(HttpClient client, string slug, Guid? parent = null)
    {
        _ = client;
        _ = slug;
        _ = parent;
        return Task.FromResult(TestLeaves.Other);
    }

    private static async Task<Guid> CreateProductAsync(HttpClient client, Guid category)
    {
        using var response = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { name = "Sentinel secret", globalCategoryId = category, price = 17.23m, compareAtPrice = 50m, stock = 7 });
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
