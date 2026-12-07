using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>Independent HTTP regressions for the frozen v0.3.0-a1 contract, on real PostgreSQL.</summary>
public sealed class V030aQasecContractTests(CrmApiFactory factory) : IClassFixture<CrmApiFactory>
{
    [PostgresFact]
    public async Task CategoryFilter_MerchantIsExact_StorefrontIncludesOnlyTheSelectedSubtree()
    {
        var tenant = await MerchantTestClient.CreateAsync(factory, 96301);
        using var client = tenant.Client;
        var root = await CreateCategoryAsync(client, "root");
        var child = await CreateCategoryAsync(client, "child", root);
        var grandchild = await CreateCategoryAsync(client, "grandchild", child);
        var sibling = await CreateCategoryAsync(client, "sibling");
        var rootProduct = await CreateProductAsync(client, root);
        var childProduct = await CreateProductAsync(client, child);
        var grandchildProduct = await CreateProductAsync(client, grandchild);
        await CreateProductAsync(client, sibling);

        // §1.4 deliberately requires different category-filter semantics on the two APIs.
        using var anon = factory.CreateClient();
        using var storefrontResponse = await anon.GetAsync(
            new Uri($"/api/v1/storefront/{tenant.Slug}/products?categoryId={root}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, storefrontResponse.StatusCode);
        using var storefront = JsonDocument.Parse(await storefrontResponse.Content.ReadAsStringAsync());
        Assert.Equal(3, storefront.RootElement.GetProperty("total").GetInt32());
        Assert.Equal(
            new[] { rootProduct, childProduct, grandchildProduct }.Order(),
            ReadProductIds(storefront).Order());

        using var merchantResponse = await client.GetAsync(
            new Uri($"/api/v1/merchant/products?categoryId={root}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, merchantResponse.StatusCode);
        using var merchant = JsonDocument.Parse(await merchantResponse.Content.ReadAsStringAsync());
        Assert.Equal(1, merchant.RootElement.GetProperty("total").GetInt32());
        Assert.Equal(new[] { rootProduct }, ReadProductIds(merchant));
    }

    [PostgresFact]
    public async Task Create_WithNullSpecificationRow_Returns400ValidationFailed()
    {
        var tenant = await MerchantTestClient.CreateAsync(factory, 96302);
        using var client = tenant.Client;
        var category = await CreateCategoryAsync(client, "root");
        using var response = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId = category, name = "Null row", price = 10m, stock = 1, specifications = new object?[] { null } });
        await AssertValidationProblemAsync(response);
    }

    [PostgresFact]
    public async Task Patch_WithNullSpecificationRow_Returns400ValidationFailed()
    {
        var tenant = await MerchantTestClient.CreateAsync(factory, 96303);
        using var client = tenant.Client;
        var category = await CreateCategoryAsync(client, "root");
        var product = await CreateProductAsync(client, category);
        using var response = await client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{product}", UriKind.Relative),
            new { specifications = new object?[] { null } });
        await AssertValidationProblemAsync(response);
    }

    [PostgresFact]
    public async Task Reparent_OntoAnotherTenantsCategory_Returns404AndPreservesParent()
    {
        var owner = await MerchantTestClient.CreateAsync(factory, 96304);
        using var ownerClient = owner.Client;
        var stranger = await MerchantTestClient.CreateAsync(factory, 96305);
        using var strangerClient = stranger.Client;
        var foreign = await CreateCategoryAsync(ownerClient, "foreign");
        var originalParent = await CreateCategoryAsync(strangerClient, "root");
        var root = await CreateCategoryAsync(strangerClient, "child", originalParent);
        using var response = await strangerClient.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/categories/{root}", UriKind.Relative),
            new { parentCategoryId = foreign });
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        using var problem = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal("category_not_found", problem.RootElement.GetProperty("code").GetString());
        using var reread = await strangerClient.GetAsync(
            new Uri($"/api/v1/merchant/categories/{root}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, reread.StatusCode);
        using var category = JsonDocument.Parse(await reread.Content.ReadAsStringAsync());
        Assert.Equal(originalParent, category.RootElement.GetProperty("parentCategoryId").GetGuid());
    }

    [PostgresFact]
    public async Task Delete_WithChildrenAndProductsOnTheSameCategory_ChildrenGuardWins()
    {
        var tenant = await MerchantTestClient.CreateAsync(factory, 96306);
        using var client = tenant.Client;
        var root = await CreateCategoryAsync(client, "root");
        await CreateCategoryAsync(client, "child", root);
        await CreateProductAsync(client, root);
        using var response = await client.DeleteAsync(
            new Uri($"/api/v1/merchant/categories/{root}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        using var problem = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal("category_has_children", problem.RootElement.GetProperty("code").GetString());
    }

    private static Guid[] ReadProductIds(JsonDocument body) =>
        body.RootElement.GetProperty("items").EnumerateArray()
            .Select(item => item.GetProperty("id").GetGuid()).ToArray();

    private static async Task AssertValidationProblemAsync(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        using var problem = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal("validation_failed", problem.RootElement.GetProperty("code").GetString());
        Assert.Equal(400, problem.RootElement.GetProperty("status").GetInt32());
    }

    private static async Task<Guid> CreateCategoryAsync(HttpClient client, string slug, Guid? parent = null)
    {
        using var response = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = slug, slug, parentCategoryId = parent });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return body.RootElement.GetProperty("id").GetGuid();
    }

    private static async Task<Guid> CreateProductAsync(HttpClient client, Guid category)
    {
        using var response = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId = category, name = "Contract product", price = 10m, stock = 1 });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return body.RootElement.GetProperty("id").GetGuid();
    }
}
