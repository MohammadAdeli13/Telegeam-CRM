using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.11.0 §9.8 A7 — globalCategoryId is required on both create and update (including PATCH).
/// Omitted, null or Guid.Empty is 422 global_category_required (field globalCategoryId); a malformed
/// UUID is 422 invalid_global_category_id; unknown is 404 global_category_not_found and non-leaves are
/// 422 global_category_not_selectable. Legacy categoryId is neither accepted nor serialized.
/// </summary>
public sealed class V0110ProductOptionalCategoryTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _web = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public V0110ProductOptionalCategoryTests(CrmApiFactory factory) => _factory = factory;

    [PostgresFact]
    public async Task ProductCreateAndPatch_RequireGlobalCategoryId_AndRemoveLegacyCategoryIdAsync()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 930_000_101L);
        using var anon = _factory.CreateClient();

        // Removed PR-3 routes are 404, not silently retained.
        Assert.Equal(HttpStatusCode.NotFound, (await merchant.Client.GetAsync("/api/v1/merchant/categories")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await anon.GetAsync($"/api/v1/storefront/{merchant.Slug}/categories")).StatusCode);

        foreach (var (_, body) in new (string, Dictionary<string, object?>)[]
        {
            ("omitted", BaseBody()),
            ("null", With(BaseBody(), "globalCategoryId", null)),
            ("empty", With(BaseBody(), "globalCategoryId", Guid.Empty)),
        })
        {
            var create = await SendAsync(merchant.Client, HttpMethod.Post, "/api/v1/merchant/products", body);
            AssertError(create, HttpStatusCode.UnprocessableEntity, "global_category_required", "globalCategoryId");
        }

        var malformedCreate = await SendAsync(
            merchant.Client,
            HttpMethod.Post,
            "/api/v1/merchant/products",
            With(BaseBody(), "globalCategoryId", "not-a-uuid"));
        AssertError(malformedCreate, HttpStatusCode.UnprocessableEntity, "invalid_global_category_id", "globalCategoryId");

        var created = await SendAsync(
            merchant.Client,
            HttpMethod.Post,
            "/api/v1/merchant/products",
            With(BaseBody(), "globalCategoryId", TestLeaves.Other));
        Assert.True(created.Status == HttpStatusCode.Created, $"create failed: {created.Body}");
        var productId = created.Body.GetProperty("id").GetGuid();
        Assert.False(created.Body.TryGetProperty("categoryId", out _));
        Assert.Equal(TestLeaves.Other, created.Body.GetProperty("globalCategoryId").GetGuid());

        foreach (var (_, body) in new (string, Dictionary<string, object?>)[]
        {
            ("omitted", new Dictionary<string, object?> { ["name"] = "missing leaf" }),
            ("null", new Dictionary<string, object?> { ["globalCategoryId"] = null }),
            ("empty", new Dictionary<string, object?> { ["globalCategoryId"] = Guid.Empty }),
        })
        {
            var patch = await SendAsync(merchant.Client, HttpMethod.Patch, $"/api/v1/merchant/products/{productId}", body);
            AssertError(patch, HttpStatusCode.UnprocessableEntity, "global_category_required", "globalCategoryId");
        }

        var malformedPatch = await SendAsync(
            merchant.Client,
            HttpMethod.Patch,
            $"/api/v1/merchant/products/{productId}",
            new Dictionary<string, object?> { ["globalCategoryId"] = "not-a-uuid" });
        AssertError(malformedPatch, HttpStatusCode.UnprocessableEntity, "invalid_global_category_id", "globalCategoryId");

        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Patch,
                $"/api/v1/merchant/products/{productId}",
                new Dictionary<string, object?> { ["globalCategoryId"] = Guid.NewGuid() }),
            HttpStatusCode.NotFound,
            "global_category_not_found",
            null);

        Guid nonLeafId;
        using (var scope = _factory.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            nonLeafId = await db.GlobalCategories
                .Where(category => db.GlobalCategories.Any(child => child.ParentId == category.Id))
                .Select(category => category.Id)
                .FirstAsync();
        }

        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Patch,
                $"/api/v1/merchant/products/{productId}",
                new Dictionary<string, object?> { ["globalCategoryId"] = nonLeafId }),
            HttpStatusCode.UnprocessableEntity,
            "global_category_not_selectable",
            null);

        var renamed = await SendAsync(
            merchant.Client,
            HttpMethod.Patch,
            $"/api/v1/merchant/products/{productId}",
            new Dictionary<string, object?> { ["name"] = "Renamed", ["globalCategoryId"] = TestLeaves.Other });
        Assert.True(renamed.Status == HttpStatusCode.OK, $"patch failed: {renamed.Body}");
        Assert.False(renamed.Body.TryGetProperty("categoryId", out _));

        var detail = await SendAsync(merchant.Client, HttpMethod.Get, $"/api/v1/merchant/products/{productId}");
        Assert.Equal(HttpStatusCode.OK, detail.Status);
        Assert.False(detail.Body.TryGetProperty("categoryId", out _));
        Assert.Equal("Renamed", detail.Body.GetProperty("name").GetString());
        Assert.Equal(TestLeaves.Other, detail.Body.GetProperty("globalCategoryId").GetGuid());
    }

    private static Dictionary<string, object?> BaseBody() => new()
    {
        ["name"] = "Required taxonomy product",
        ["nameEn"] = null,
        ["description"] = null,
        ["price"] = 1000m,
        ["stock"] = 5,
        ["isActive"] = true,
    };

    private static Dictionary<string, object?> With(Dictionary<string, object?> source, string key, object? value) =>
        new(source) { [key] = value };

    private static async Task<(HttpStatusCode Status, JsonElement Body)> SendAsync(
        HttpClient client,
        HttpMethod method,
        string url,
        object? payload = null)
    {
        using var request = new HttpRequestMessage(method, url);
        if (payload is not null)
        {
            request.Content = JsonContent.Create(payload, options: _web);
        }

        using var response = await client.SendAsync(request);
        var raw = await response.Content.ReadAsStringAsync();
        if (string.IsNullOrWhiteSpace(raw))
        {
            return (response.StatusCode, default);
        }

        using var document = JsonDocument.Parse(raw);
        return (response.StatusCode, document.RootElement.Clone());
    }

    private static void AssertError(
        (HttpStatusCode Status, JsonElement Body) response,
        HttpStatusCode expectedStatus,
        string expectedCode,
        string? expectedField)
    {
        Assert.True(
            response.Status == expectedStatus,
            $"expected HTTP {(int)expectedStatus} got {(int)response.Status}: {response.Body}");
        Assert.Equal(expectedCode, response.Body.GetProperty("code").GetString());
        if (expectedField is not null)
        {
            Assert.Equal(expectedField, response.Body.GetProperty("field").GetString());
        }
    }
}
