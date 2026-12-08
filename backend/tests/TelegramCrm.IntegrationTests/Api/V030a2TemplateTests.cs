using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

public sealed class V030a2TemplateTests(CrmApiFactory factory) : IClassFixture<CrmApiFactory>
{
    private static readonly string[] _colorOptions = [" قرمز ", "آبی"];
    private static readonly string[] _blackOptions = ["مشکی"];

    [PostgresFact]
    public async Task TemplateCrud_IsOrderedTypedExactCategoryOnly_AndPrivateToMerchant()
    {
        var merchant = await MerchantTestClient.CreateAsync(factory, 96401);
        using var client = merchant.Client;
        using var create = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = "Root", slug = "root" });
        Assert.Equal(HttpStatusCode.Created, create.StatusCode);
        var root = await JsonAsync(create);
        Assert.Equal(0, root.GetProperty("specificationTemplate").GetArrayLength());
        Assert.Equal(0, root.GetProperty("effectiveSpecificationTemplate").GetArrayLength());
        var id = root.GetProperty("id").GetGuid();
        using var replace = await client.PatchAsJsonAsync(new Uri($"/api/v1/merchant/categories/{id}", UriKind.Relative),
            new
            {
                specificationTemplate = new object[]
                {
                    new { key = " Size ", type = "text", options = Array.Empty<string>() },
                    new { key = "رنگ", type = "choice", options = _colorOptions },
                },
            });
        Assert.Equal(HttpStatusCode.OK, replace.StatusCode);
        var replaced = await JsonAsync(replace);
        Assert.Equal(new List<string?> { "Size", "رنگ" }, ReadKeys(replaced));
        Assert.Equal("choice", replaced.GetProperty("specificationTemplate")[1].GetProperty("type").GetString());
        Assert.Equal(new List<string?> { "قرمز", "آبی" },
            replaced.GetProperty("specificationTemplate")[1].GetProperty("options").EnumerateArray()
                .Select(option => option.GetString()).ToList());
        using var keep = await client.PatchAsJsonAsync(new Uri($"/api/v1/merchant/categories/{id}", UriKind.Relative), new { name = "Renamed" });
        Assert.Equal(new List<string?> { "Size", "رنگ" }, ReadKeys(await JsonAsync(keep)));
        var detail = await client.GetFromJsonAsync<JsonElement>(new Uri($"/api/v1/merchant/categories/{id}", UriKind.Relative));
        Assert.Equal(new List<string?> { "Size", "رنگ" }, ReadKeys(detail));
        Assert.Equal(new List<string?> { "Size", "رنگ" }, ReadKeys(detail, "effectiveSpecificationTemplate"));
        var list = await client.GetFromJsonAsync<JsonElement>(new Uri("/api/v1/merchant/categories", UriKind.Relative));
        Assert.Equal(new List<string?> { "Size", "رنگ" }, ReadKeys(list.GetProperty("items")[0]));
        using var child = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new
            {
                name = "Child",
                slug = "child",
                parentCategoryId = id,
                specificationTemplate = new object[]
                {
                    new { key = "رنگ", type = "choice", options = _blackOptions },
                    new { key = "Material", type = "text", options = Array.Empty<string>() },
                },
            });
        Assert.Equal(new List<string?> { "رنگ", "Material" }, ReadKeys(await JsonAsync(child)));
        var childDetail = await client.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/merchant/categories/{(await JsonAsync(child)).GetProperty("id").GetGuid()}", UriKind.Relative));
        Assert.Equal(new List<string?> { "Size", "رنگ", "Material" }, ReadKeys(childDetail, "effectiveSpecificationTemplate"));
        Assert.Equal("choice", childDetail.GetProperty("effectiveSpecificationTemplate")[1].GetProperty("type").GetString());
        Assert.Equal("مشکی",
            childDetail.GetProperty("effectiveSpecificationTemplate")[1].GetProperty("options")[0].GetString());
        var storefront = await client.GetFromJsonAsync<JsonElement>(new Uri($"/api/v1/storefront/{merchant.Slug}/categories", UriKind.Relative));
        Assert.All(storefront.EnumerateArray(), row => Assert.False(row.TryGetProperty("specificationTemplate", out _)));
        using var clear = await client.PatchAsJsonAsync(new Uri($"/api/v1/merchant/categories/{id}", UriKind.Relative),
            new { specificationTemplate = Array.Empty<object>() });
        Assert.Empty(ReadKeys(await JsonAsync(clear)));
        using var withTemplate = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new
            {
                name = "Ordered",
                slug = "ordered",
                specificationTemplate = new object[]
                {
                    new { key = " B ", type = "text", options = Array.Empty<string>() },
                    new { key = " A ", type = "text", options = Array.Empty<string>() },
                },
            });
        Assert.Equal(new List<string?> { "B", "A" }, ReadKeys(await JsonAsync(withTemplate)));
        using var withNull = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = "Null", slug = "null", specificationTemplate = (object[]?)null });
        Assert.Empty(ReadKeys(await JsonAsync(withNull)));
    }

    [PostgresFact]
    public async Task TemplateValidation_Is422WithDeterministicCodeAndFieldPaths_LegacyValidationRemains400()
    {
        var merchant = await MerchantTestClient.CreateAsync(factory, 96402);
        using var client = merchant.Client;
        var invalid = new (object[] Template, string Field)[]
        {
            ([new { key = " ", type = "text", options = Array.Empty<string>() }], "specificationTemplate[0].key"),
            ([new { key = (string?)null, type = "text", options = Array.Empty<string>() }], "specificationTemplate[0].key"),
            ([new { key = new string('x', 65), type = "text", options = Array.Empty<string>() }], "specificationTemplate[0].key"),
            ([
                new { key = "Color", type = "text", options = Array.Empty<string>() },
                new { key = " color ", type = "text", options = Array.Empty<string>() },
            ], "specificationTemplate"),
            (Enumerable.Range(0, 31)
                .Select(i => (object)new { key = $"Key {i}", type = "text", options = Array.Empty<string>() })
                .ToArray(), "specificationTemplate"),
            ([new { key = "Color", type = "bogus", options = Array.Empty<string>() }], "specificationTemplate[0].type"),
            ([new { key = "Color", type = "choice", options = Array.Empty<string>() }], "specificationTemplate[0].options"),
            ([new { key = "Color", type = "choice", options = new[] { "Red", " red " } }], "specificationTemplate[0].options"),
        };
        using var created = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/categories", UriKind.Relative), new { name = "Valid", slug = "valid" });
        var id = (await JsonAsync(created)).GetProperty("id").GetGuid();
        foreach (var (template, field) in invalid)
        {
            using var post = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/categories", UriKind.Relative),
                new { name = "Invalid", slug = "invalid", specificationTemplate = template });
            await AssertProblemAsync(post, HttpStatusCode.UnprocessableEntity, "invalid_specification_template", field);
            using var patch = await client.PatchAsJsonAsync(new Uri($"/api/v1/merchant/categories/{id}", UriKind.Relative), new { specificationTemplate = template });
            await AssertProblemAsync(patch, HttpStatusCode.UnprocessableEntity, "invalid_specification_template", field);
        }
        using var legacy = await client.PostAsJsonAsync(new Uri("/api/v1/merchant/categories", UriKind.Relative), new { name = "", slug = "valid" });
        await AssertProblemAsync(legacy, HttpStatusCode.BadRequest, "validation_failed", "Name");
    }

    private static List<string?> ReadKeys(JsonElement body, string property = "specificationTemplate") =>
        body.GetProperty(property).EnumerateArray().Select(row => row.GetProperty("key").GetString()).ToList();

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
