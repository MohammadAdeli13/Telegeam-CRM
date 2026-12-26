using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

public sealed class V030a2SaleInvariantTests(CrmApiFactory factory) : IClassFixture<CrmApiFactory>
{
    [PostgresFact]
    public async Task CreateAndPatch_EffectiveSaleOriginalMatrix_KeepsReleased400AndPersistedMeaning()
    {
        var merchant = await MerchantTestClient.CreateAsync(factory, 96407);
        using var client = merchant.Client;
        var categoryId = TestLeaves.Other;
        using var omitted = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { globalCategoryId = categoryId, name = "No legacy compare-at", price = 100m, stock = 1 });
        Assert.Equal(HttpStatusCode.Created, omitted.StatusCode);
        var omittedId = (await JsonAsync(omitted)).GetProperty("id").GetGuid();
        var omittedStored = await client.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/merchant/products/{omittedId}", UriKind.Relative));
        Assert.True(!omittedStored.TryGetProperty("compareAtPrice", out var omittedValue) || omittedValue.ValueKind == JsonValueKind.Null);

        foreach (var original in new[] { 99m, 100m })
        {
            using var invalid = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/products", UriKind.Relative),
                new { globalCategoryId = categoryId, name = "Invalid sale", price = 100m, compareAtPrice = original, stock = 1 });
            await AssertInvalidAsync(invalid);
        }
        using var create = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { globalCategoryId = categoryId, name = "Sale", price = 100m, compareAtPrice = 120m, stock = 1 });
        Assert.Equal(HttpStatusCode.Created, create.StatusCode);
        var productId = (await JsonAsync(create)).GetProperty("id").GetGuid();
        var uri = new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative);
        foreach (var patch in new object[]
                 {
                     new { price = 120m, globalCategoryId = categoryId },
                     new { price = 130m, globalCategoryId = categoryId },
                     new { compareAtPrice = 100m, globalCategoryId = categoryId },
                     new { compareAtPrice = 99m, globalCategoryId = categoryId },
                     new { price = 140m, compareAtPrice = 140m, globalCategoryId = categoryId },
                 })
        {
            using var invalid = await client.PatchAsJsonAsync(uri, patch);
            await AssertInvalidAsync(invalid);
            var stored = await client.GetFromJsonAsync<JsonElement>(uri);
            Assert.Equal(100m, stored.GetProperty("price").GetDecimal());
            Assert.Equal(120m, stored.GetProperty("compareAtPrice").GetDecimal());
        }
        foreach (var (patch, sale, original) in new (object Patch, decimal Sale, decimal? Original)[]
        {
            (new { price = 90m, globalCategoryId = categoryId }, 90m, 120m),
            (new { compareAtPrice = 150m, globalCategoryId = categoryId }, 90m, 150m),
            (new { price = 200m, compareAtPrice = 250m, globalCategoryId = categoryId }, 200m, 250m),
            (new { compareAtPrice = (decimal?)null, globalCategoryId = categoryId }, 200m, 250m),
            (new { price = 300m, clearCompareAtPrice = true, globalCategoryId = categoryId }, 300m, null),
        })
        {
            using var valid = await client.PatchAsJsonAsync(uri, patch);
            Assert.Equal(HttpStatusCode.OK, valid.StatusCode);
            var stored = await client.GetFromJsonAsync<JsonElement>(uri);
            Assert.Equal(sale, stored.GetProperty("price").GetDecimal());
            Assert.Equal(original, stored.TryGetProperty("compareAtPrice", out var value) && value.ValueKind != JsonValueKind.Null ? value.GetDecimal() : null);
        }
    }

    private static async Task AssertInvalidAsync(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var json = await JsonAsync(response);
        Assert.Equal(400, json.GetProperty("status").GetInt32());
        Assert.Equal("invalid_compare_at_price", json.GetProperty("code").GetString());
    }

    private static async Task<JsonElement> JsonAsync(HttpResponseMessage response) =>
        JsonSerializer.Deserialize<JsonElement>(await response.Content.ReadAsStringAsync());
}
