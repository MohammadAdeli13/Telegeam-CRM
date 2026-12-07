using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

public sealed class V030a2TemplateTests(CrmApiFactory factory) : IClassFixture<CrmApiFactory>
{
    [PostgresFact]
    public async Task TemplateCrud_IsOrderedExactCategoryOnly_AndPrivateToMerchant()
    {
        var merchant = await MerchantTestClient.CreateAsync(factory, 96401);
        using var client = merchant.Client;
        using var create = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = "Root", slug = "root" });
        Assert.Equal(HttpStatusCode.Created, create.StatusCode);
        var root = await JsonAsync(create);
        Assert.Equal(0, root.GetProperty("specificationTemplate").GetArrayLength());
        var id = root.GetProperty("id").GetGuid();
        using var replace = await client.PatchAsJsonAsync(new Uri($"/api/v1/merchant/categories/{id}", UriKind.Relative),
            new { specificationTemplate = new List<string> { " Size ", "رنگ" } });
        Assert.Equal(HttpStatusCode.OK, replace.StatusCode);
        Assert.Equal(new List<string> { "Size", "رنگ" }, ReadKeys(await JsonAsync(replace)));
        using var keep = await client.PatchAsJsonAsync(new Uri($"/api/v1/merchant/categories/{id}", UriKind.Relative), new { name = "Renamed" });
        Assert.Equal(new List<string> { "Size", "رنگ" }, ReadKeys(await JsonAsync(keep)));
        var detail = await client.GetFromJsonAsync<JsonElement>(new Uri($"/api/v1/merchant/categories/{id}", UriKind.Relative));
        Assert.Equal(new List<string> { "Size", "رنگ" }, ReadKeys(detail));
        var list = await client.GetFromJsonAsync<JsonElement>(new Uri("/api/v1/merchant/categories", UriKind.Relative));
        Assert.Equal(new List<string> { "Size", "رنگ" }, ReadKeys(list.GetProperty("items")[0]));
        using var child = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = "Child", slug = "child", parentCategoryId = id });
        Assert.Empty(ReadKeys(await JsonAsync(child)));
        var storefront = await client.GetFromJsonAsync<JsonElement>(new Uri($"/api/v1/storefront/{merchant.Slug}/categories", UriKind.Relative));
        Assert.All(storefront.EnumerateArray(), row => Assert.False(row.TryGetProperty("specificationTemplate", out _)));
        using var clear = await client.PatchAsJsonAsync(new Uri($"/api/v1/merchant/categories/{id}", UriKind.Relative),
            new { specificationTemplate = Array.Empty<string>() });
        Assert.Empty(ReadKeys(await JsonAsync(clear)));
        using var withTemplate = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = "Ordered", slug = "ordered", specificationTemplate = new List<string> { " B ", " A " } });
        Assert.Equal(new List<string> { "B", "A" }, ReadKeys(await JsonAsync(withTemplate)));
        using var withNull = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = "Null", slug = "null", specificationTemplate = (string[]?)null });
        Assert.Empty(ReadKeys(await JsonAsync(withNull)));
    }

    [PostgresFact]
    public async Task TemplateValidation_Is422WithDeterministicCodeAndFieldPaths_LegacyValidationRemains400()
    {
        var merchant = await MerchantTestClient.CreateAsync(factory, 96402);
        using var client = merchant.Client;
        var invalid = new (string[] Keys, string Field)[]
        {
            ([" "], "specificationTemplate[0]"),
            ([null!], "specificationTemplate[0]"),
            ([new string('x', 65)], "specificationTemplate[0]"),
            (["Color", " color "], "specificationTemplate"),
            (Enumerable.Range(0, 31).Select(i => $"Key {i}").ToArray(), "specificationTemplate"),
        };
        using var created = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/categories", UriKind.Relative), new { name = "Valid", slug = "valid" });
        var id = (await JsonAsync(created)).GetProperty("id").GetGuid();
        foreach (var (keys, field) in invalid)
        {
            using var post = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/categories", UriKind.Relative),
                new { name = "Invalid", slug = "invalid", specificationTemplate = keys });
            await AssertProblemAsync(post, HttpStatusCode.UnprocessableEntity, "invalid_specification_template", field);
            using var patch = await client.PatchAsJsonAsync(new Uri($"/api/v1/merchant/categories/{id}", UriKind.Relative), new { specificationTemplate = keys });
            await AssertProblemAsync(patch, HttpStatusCode.UnprocessableEntity, "invalid_specification_template", field);
        }
        using var legacy = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/categories", UriKind.Relative), new { name = "", slug = "valid" });
        await AssertProblemAsync(legacy, HttpStatusCode.BadRequest, "validation_failed", "Name");
    }

    private static string?[] ReadKeys(JsonElement body) => body.GetProperty("specificationTemplate").EnumerateArray().Select(k => k.GetString()).ToArray();

    private static async Task<JsonElement> JsonAsync(HttpResponseMessage response) =>
        JsonSerializer.Deserialize<JsonElement>(await response.Content.ReadAsStringAsync());

    private static async Task AssertProblemAsync(HttpResponseMessage response, HttpStatusCode status, string code, string field)
    {
        Assert.Equal(status, response.StatusCode);
        var body = await JsonAsync(response);
        Assert.Equal((int)status, body.GetProperty("status").GetInt32());
        Assert.Equal(code, body.GetProperty("code").GetString());
        Assert.True(body.GetProperty("errors").TryGetProperty(field, out _));
    }
}
