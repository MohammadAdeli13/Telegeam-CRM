using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Npgsql;
using TelegramCrm.Infrastructure.Persistence.Seeding;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// PR-1b (v0.11.0 §6.2) — the legacy tenant <c>CategoryId</c> is optional on product create/update while
/// the shared global taxonomy carries the product. Proves the additive/backward-compatible contract on
/// real PostgreSQL 16 through the HTTP surface: create without a tenant category, read it back in the
/// merchant panel and the storefront, patch it without clearing anything, and keep the legacy
/// tenant-category path (validation, filter, storefront echo, <c>category_not_found</c>) exactly as before.
/// </summary>
public sealed class V0110ProductOptionalCategoryTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _web = new(JsonSerializerDefaults.Web);

    private static readonly Guid _otherProductsId = UuidV5.Create(UuidV5.GlobalTaxonomyNamespace, "category:other-products");

    private readonly CrmApiFactory _factory;

    public V0110ProductOptionalCategoryTests(CrmApiFactory factory) => _factory = factory;

    [PostgresFact]
    public async Task ProductWithoutTenantCategory_WorksAcrossPanelStorefrontAndShare_AndLegacyCategoryPathStaysIntact()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);

        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 930_000_101L);
        using var anon = _factory.CreateClient();

        // A fresh merchant owns ZERO tenant categories.
        var (categoriesStatus, categoriesBody) = await SendAsync(merchant.Client, HttpMethod.Get, "/api/v1/merchant/categories");
        Assert.Equal(HttpStatusCode.OK, categoriesStatus);
        var categoryItems = categoriesBody.ValueKind == JsonValueKind.Array ? categoriesBody : categoriesBody.GetProperty("items");
        Assert.Equal(0, categoryItems.GetArrayLength());

        // --- 1. Create without any categoryId (member omitted entirely) ----------------------------
        var (statusA, createdA) = await SendAsync(
            merchant.Client,
            HttpMethod.Post,
            "/api/v1/merchant/products",
            new Dictionary<string, object?>
            {
                ["name"] = "No category A",
                ["nameEn"] = null,
                ["description"] = null,
                ["price"] = 1000m,
                ["stock"] = 5,
                ["isActive"] = true,
            });

        Assert.True(statusA == HttpStatusCode.Created, $"create without categoryId failed with {(int)statusA}: {createdA}");
        Guid productA = createdA.GetProperty("id").GetGuid();
        Assert.Equal(Guid.Empty, createdA.GetProperty("categoryId").GetGuid());
        Assert.Equal(_otherProductsId, createdA.GetProperty("globalCategoryId").GetGuid());
        Assert.Equal("other-products", createdA.GetProperty("globalCategorySlug").GetString());

        // --- 2. Create with an explicit `"categoryId": null` (request stays optional) ---------------
        var (statusB, createdB) = await SendAsync(
            merchant.Client,
            HttpMethod.Post,
            "/api/v1/merchant/products",
            new Dictionary<string, object?>
            {
                ["name"] = "No category B",
                ["nameEn"] = null,
                ["description"] = null,
                ["price"] = 2000m,
                ["stock"] = 3,
                ["isActive"] = true,
                ["categoryId"] = null,
            });

        Assert.True(statusB == HttpStatusCode.Created, $"create with categoryId=null failed with {(int)statusB}: {createdB}");
        Guid productB = createdB.GetProperty("id").GetGuid();
        Assert.Equal(Guid.Empty, createdB.GetProperty("categoryId").GetGuid());

        await using (var connection = new NpgsqlConnection(_factory.PostgresConnectionStringForTests))
        {
            await connection.OpenAsync();
            Assert.Equal(
                2,
                await ScalarAsync<int>(
                    connection,
                    $"SELECT count(*) FROM \"Products\" WHERE \"Id\" IN ('{productA}','{productB}') AND \"CategoryId\" IS NULL AND \"GlobalCategoryId\" = '{_otherProductsId}'"));
        }

        // --- 3. Merchant list + detail serialize the legacy non-nullable `categoryId` as Guid.Empty ----
        var (listStatus, listBody) = await SendAsync(merchant.Client, HttpMethod.Get, "/api/v1/merchant/products");
        Assert.Equal(HttpStatusCode.OK, listStatus);
        var listedIds = listBody.GetProperty("items").EnumerateArray().Select(item => item.GetProperty("id").GetGuid()).ToList();
        Assert.Contains(productA, listedIds);
        Assert.Contains(productB, listedIds);
        foreach (var item in listBody.GetProperty("items").EnumerateArray())
        {
            if (item.GetProperty("id").GetGuid() is var id && (id == productA || id == productB))
            {
                Assert.True(item.TryGetProperty("categoryId", out var categoryMember), "categoryId member must always be present");
                Assert.Equal(Guid.Empty, categoryMember.GetGuid());
            }
        }

        var (detailStatus, detailBody) = await SendAsync(merchant.Client, HttpMethod.Get, $"/api/v1/merchant/products/{productA}");
        Assert.Equal(HttpStatusCode.OK, detailStatus);
        Assert.Equal(Guid.Empty, detailBody.GetProperty("categoryId").GetGuid());

        // --- 4. PATCH omitting categoryId must neither fail nor clear anything --------------------
        var (patchStatus, patchBody) = await SendAsync(
            merchant.Client,
            HttpMethod.Patch,
            $"/api/v1/merchant/products/{productA}",
            new Dictionary<string, object?> { ["name"] = "No category A renamed" });
        Assert.True(patchStatus == HttpStatusCode.OK, $"patch without categoryId failed with {(int)patchStatus}: {patchBody}");
        Assert.Equal("No category A renamed", patchBody.GetProperty("name").GetString());
        Assert.Equal(Guid.Empty, patchBody.GetProperty("categoryId").GetGuid());
        Assert.Equal(_otherProductsId, patchBody.GetProperty("globalCategoryId").GetGuid());

        // Omitted in the body AND an explicit null both leave the (null) legacy link untouched.
        var (patchNullStatus, patchNullBody) = await SendAsync(
            merchant.Client,
            HttpMethod.Patch,
            $"/api/v1/merchant/products/{productA}",
            new Dictionary<string, object?> { ["categoryId"] = null });
        Assert.True(patchNullStatus == HttpStatusCode.OK, $"patch with categoryId=null failed with {(int)patchNullStatus}: {patchNullBody}");
        Assert.Equal(Guid.Empty, patchNullBody.GetProperty("categoryId").GetGuid());

        // --- 5. Storefront list + detail serve the null-category product (no NRE / 500) -----------
        var (storeListStatus, storeListBody) = await SendAsync(
            anon,
            HttpMethod.Get,
            $"/api/v1/storefront/{merchant.Slug}/products");
        Assert.True(storeListStatus == HttpStatusCode.OK, $"storefront list failed with {(int)storeListStatus}: {storeListBody}");
        var storeItem = storeListBody.GetProperty("items").EnumerateArray()
            .FirstOrDefault(item => item.GetProperty("id").GetGuid() == productA);
        Assert.NotEqual(JsonValueKind.Undefined, storeItem.ValueKind);
        Assert.True(storeItem.TryGetProperty("categoryId", out var storeCategoryMember), "storefront summary must carry categoryId");
        Assert.Equal(Guid.Empty, storeCategoryMember.GetGuid());

        var (storeDetailStatus, storeDetailBody) = await SendAsync(
            anon,
            HttpMethod.Get,
            $"/api/v1/storefront/{merchant.Slug}/products/{productA}");
        Assert.True(storeDetailStatus == HttpStatusCode.OK, $"storefront detail failed with {(int)storeDetailStatus}: {storeDetailBody}");
        Assert.Equal(Guid.Empty, storeDetailBody.GetProperty("categoryId").GetGuid());

        // --- 6. Merchant share caption + QR for the null-category product -------------------------
        var (captionStatus, captionBody) = await SendAsync(
            merchant.Client,
            HttpMethod.Post,
            $"/api/v1/merchant/products/{productA}/channel-post");
        Assert.True(captionStatus == HttpStatusCode.OK, $"channel-post caption failed with {(int)captionStatus}: {captionBody}");
        Assert.False(string.IsNullOrWhiteSpace(captionBody.GetProperty("captionText").GetString()));

        using (var qrResponse = await merchant.Client.GetAsync(new Uri($"/api/v1/merchant/products/{productA}/qr.svg", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.OK, qrResponse.StatusCode);
        }

        // --- 7. Backward compatibility: tenant category path still validated and echoed -----------
        Guid legacyCategoryId = await CreateMerchantCategoryAsync(merchant);
        Guid secondCategoryId = await CreateMerchantCategoryAsync(merchant);

        var (legacyStatus, legacyCreated) = await SendAsync(
            merchant.Client,
            HttpMethod.Post,
            "/api/v1/merchant/products",
            ProductBody(legacyCategoryId, "Legacy category product"));
        Assert.True(legacyStatus == HttpStatusCode.Created, $"legacy create failed with {(int)legacyStatus}: {legacyCreated}");
        Guid productC = legacyCreated.GetProperty("id").GetGuid();
        Assert.Equal(legacyCategoryId, legacyCreated.GetProperty("categoryId").GetGuid());

        await using (var connection = new NpgsqlConnection(_factory.PostgresConnectionStringForTests))
        {
            await connection.OpenAsync();
            Assert.Equal(
                1,
                await ScalarAsync<int>(connection, $"SELECT count(*) FROM \"Products\" WHERE \"Id\" = '{productC}' AND \"CategoryId\" = '{legacyCategoryId}'"));
        }

        // Storefront still echoes the tenant category id.
        var (legacyStoreStatus, legacyStoreBody) = await SendAsync(
            anon,
            HttpMethod.Get,
            $"/api/v1/storefront/{merchant.Slug}/products/{productC}");
        Assert.Equal(HttpStatusCode.OK, legacyStoreStatus);
        Assert.Equal(legacyCategoryId, legacyStoreBody.GetProperty("categoryId").GetGuid());

        // Legacy tenant-category filter still matches it, and never matches the null-category products.
        var (filteredStatus, filteredBody) = await SendAsync(
            merchant.Client,
            HttpMethod.Get,
            $"/api/v1/merchant/products?categoryId={legacyCategoryId}");
        Assert.Equal(HttpStatusCode.OK, filteredStatus);
        var filteredIds = filteredBody.GetProperty("items").EnumerateArray().Select(item => item.GetProperty("id").GetGuid()).ToList();
        Assert.Contains(productC, filteredIds);
        Assert.DoesNotContain(productA, filteredIds);
        Assert.DoesNotContain(productB, filteredIds);

        // PATCH to another valid tenant category persists.
        var (moveStatus, moveBody) = await SendAsync(
            merchant.Client,
            HttpMethod.Patch,
            $"/api/v1/merchant/products/{productC}",
            new Dictionary<string, object?> { ["categoryId"] = secondCategoryId });
        Assert.True(moveStatus == HttpStatusCode.OK, $"category move failed with {(int)moveStatus}: {moveBody}");
        Assert.Equal(secondCategoryId, moveBody.GetProperty("categoryId").GetGuid());

        // Cross-tenant and unknown category ids still fail as 422 category_not_found on POST and PATCH
        // (FrozenErrorContractTests pins category_not_found at 422).
        var other = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 930_000_102L);
        Guid foreignCategoryId = await CreateMerchantCategoryAsync(other);

        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products",
                ProductBody(foreignCategoryId, "Cross-tenant category")),
            HttpStatusCode.UnprocessableEntity,
            "category_not_found");
        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Post,
                "/api/v1/merchant/products",
                ProductBody(Guid.NewGuid(), "Unknown category")),
            HttpStatusCode.UnprocessableEntity,
            "category_not_found");
        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Patch,
                $"/api/v1/merchant/products/{productC}",
                new Dictionary<string, object?> { ["categoryId"] = foreignCategoryId }),
            HttpStatusCode.UnprocessableEntity,
            "category_not_found");
        AssertError(
            await SendAsync(
                merchant.Client,
                HttpMethod.Patch,
                $"/api/v1/merchant/products/{productC}",
                new Dictionary<string, object?> { ["categoryId"] = Guid.NewGuid() }),
            HttpStatusCode.UnprocessableEntity,
            "category_not_found");

        // --- 8. Storefront global-category count still includes the null-category products --------
        var (globalStatus, globalBody) = await SendAsync(
            anon,
            HttpMethod.Get,
            $"/api/v1/storefront/{merchant.Slug}/products?globalCategoryId={_otherProductsId}");
        Assert.Equal(HttpStatusCode.OK, globalStatus);
        var globalIds = globalBody.GetProperty("items").EnumerateArray().Select(item => item.GetProperty("id").GetGuid()).ToList();
        Assert.Contains(productA, globalIds);
        Assert.Contains(productB, globalIds);
    }

    private static Dictionary<string, object?> ProductBody(Guid categoryId, string name) =>
        new()
        {
            ["categoryId"] = categoryId,
            ["name"] = name,
            ["nameEn"] = null,
            ["description"] = null,
            ["price"] = 1000m,
            ["stock"] = 5,
            ["isActive"] = true,
        };

    private static async Task<Guid> CreateMerchantCategoryAsync(MerchantTestClient merchant)
    {
        string slug = $"oc-{Guid.NewGuid():N}"[..16];
        var (status, body) = await SendAsync(
            merchant.Client,
            HttpMethod.Post,
            "/api/v1/merchant/categories",
            new Dictionary<string, object?> { ["name"] = slug, ["slug"] = slug, ["isActive"] = true });
        Assert.True(status == HttpStatusCode.Created, $"category create failed with {(int)status}: {body}");
        return body.GetProperty("id").GetGuid();
    }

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
        string raw = await response.Content.ReadAsStringAsync();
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
        string expectedCode)
    {
        Assert.True(
            response.Status == expectedStatus,
            $"expected HTTP {(int)expectedStatus} got {(int)response.Status}: {response.Body}");
        Assert.Equal(JsonValueKind.Object, response.Body.ValueKind);
        Assert.True(
            response.Body.TryGetProperty("code", out var code),
            $"missing code member in error body: {response.Body}");
        Assert.Equal(expectedCode, code.GetString());
    }

    private static async Task<T> ScalarAsync<T>(NpgsqlConnection connection, string sql)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        object? value = await command.ExecuteScalarAsync();
        return value is T typed
            ? typed
            : (T)Convert.ChangeType(value!, typeof(T), System.Globalization.CultureInfo.InvariantCulture);
    }
}
