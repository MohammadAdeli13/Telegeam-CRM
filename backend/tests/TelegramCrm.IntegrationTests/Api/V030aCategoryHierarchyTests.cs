using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.3.0-a1 — the nested category tree (max three levels). A parent must belong to the caller's
/// own shop (404, never 403), a self-reference and a descendant move are conflicts, a fourth level
/// is refused on create as well as on move, a category with children cannot be deleted, and
/// filtering the catalogue by a parent category returns the products of its whole subtree.
/// </summary>
public sealed class V030aCategoryHierarchyTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public V030aCategoryHierarchyTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task ParentCategoryId_RoundTripsInMerchantAndStorefrontDtos()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96001);

        var root = await CreateCategoryAsync(tenant.Client, "Kitchen");
        var child = await CreateCategoryAsync(tenant.Client, "Kettles", root.Id);
        var grandchild = await CreateCategoryAsync(tenant.Client, "Electric kettles", child.Id);

        // Merchant read model.
        var rootDetail = await tenant.Client.GetFromJsonAsync<CategoryDto>(
            new Uri($"/api/v1/merchant/categories/{root.Id}", UriKind.Relative), _json);
        Assert.Null(rootDetail!.ParentCategoryId);

        var childDetail = await tenant.Client.GetFromJsonAsync<CategoryDto>(
            new Uri($"/api/v1/merchant/categories/{child.Id}", UriKind.Relative), _json);
        Assert.Equal(root.Id, childDetail!.ParentCategoryId);

        var grandchildDetail = await tenant.Client.GetFromJsonAsync<CategoryDto>(
            new Uri($"/api/v1/merchant/categories/{grandchild.Id}", UriKind.Relative), _json);
        Assert.Equal(child.Id, grandchildDetail!.ParentCategoryId);

        // And the same tree on the public storefront.
        using var anon = _factory.CreateClient();
        var storefront = await anon.GetFromJsonAsync<List<StorefrontCategoryDto>>(
            new Uri($"/api/v1/storefront/{tenant.Slug}/categories", UriKind.Relative), _json);

        Assert.Null(Assert.Single(storefront!, c => c.Id == root.Id).ParentCategoryId);
        Assert.Equal(root.Id, Assert.Single(storefront!, c => c.Id == child.Id).ParentCategoryId);
        Assert.Equal(child.Id, Assert.Single(storefront!, c => c.Id == grandchild.Id).ParentCategoryId);
    }

    [PostgresFact]
    public async Task Create_WithAnotherTenantsParent_Returns404CategoryNotFound()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, 96002);
        var stranger = await MerchantTestClient.CreateAsync(_factory, 96003);

        var foreignCategory = await CreateCategoryAsync(owner.Client, "Foreign");

        var response = await stranger.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = "Hijack", slug = $"hijack-{Guid.NewGuid():N}"[..24], parentCategoryId = foreignCategory.Id });

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("category_not_found", problem!.Code);
    }

    [PostgresFact]
    public async Task Update_WithItsOwnIdAsParent_Returns409CategoryParentInvalid()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96004);
        var category = await CreateCategoryAsync(tenant.Client, "Self");

        var response = await tenant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/categories/{category.Id}", UriKind.Relative),
            new { parentCategoryId = category.Id });

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("category_parent_invalid", problem!.Code);
    }

    [PostgresFact]
    public async Task Update_MovingUnderItsOwnDescendant_Returns409CategoryCycleDetected()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96005);

        var root = await CreateCategoryAsync(tenant.Client, "Root");
        var child = await CreateCategoryAsync(tenant.Client, "Child", root.Id);
        var grandchild = await CreateCategoryAsync(tenant.Client, "Grandchild", child.Id);

        // root ← grandchild would close the loop; it is also three levels apart, so this proves the
        // cycle check runs before the depth check.
        var response = await tenant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/categories/{root.Id}", UriKind.Relative),
            new { parentCategoryId = grandchild.Id });

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("category_cycle_detected", problem!.Code);

        // Nothing moved.
        var unchanged = await tenant.Client.GetFromJsonAsync<CategoryDto>(
            new Uri($"/api/v1/merchant/categories/{root.Id}", UriKind.Relative), _json);
        Assert.Null(unchanged!.ParentCategoryId);
    }

    [PostgresFact]
    public async Task Create_AtTheFourthLevel_Returns409CategoryDepthExceeded()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96006);

        var root = await CreateCategoryAsync(tenant.Client, "L1");
        var child = await CreateCategoryAsync(tenant.Client, "L2", root.Id);
        var grandchild = await CreateCategoryAsync(tenant.Client, "L3", child.Id);

        var response = await tenant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = "L4", slug = $"l4-{Guid.NewGuid():N}"[..24], parentCategoryId = grandchild.Id });

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("category_depth_exceeded", problem!.Code);
    }

    [PostgresFact]
    public async Task Update_PushingASubtreePastTheCap_Returns409CategoryDepthExceeded()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96007);

        // A two-level subtree (parent + child) cannot be moved under a grandchild: the child would
        // land on level four.
        var movingRoot = await CreateCategoryAsync(tenant.Client, "Moving");
        await CreateCategoryAsync(tenant.Client, "Moving child", movingRoot.Id);

        var targetRoot = await CreateCategoryAsync(tenant.Client, "Target");
        var targetChild = await CreateCategoryAsync(tenant.Client, "Target child", targetRoot.Id);
        var targetGrandchild = await CreateCategoryAsync(tenant.Client, "Target grandchild", targetChild.Id);

        var response = await tenant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/categories/{movingRoot.Id}", UriKind.Relative),
            new { parentCategoryId = targetGrandchild.Id });

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("category_depth_exceeded", problem!.Code);
    }

    [PostgresFact]
    public async Task Delete_CategoryWithChildren_Returns409CategoryHasChildren()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96008);

        var parent = await CreateCategoryAsync(tenant.Client, "Parent");
        await CreateCategoryAsync(tenant.Client, "Child", parent.Id);

        var response = await tenant.Client.DeleteAsync(
            new Uri($"/api/v1/merchant/categories/{parent.Id}", UriKind.Relative));

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("category_has_children", problem!.Code);

        // The child is still there.
        var categories = await tenant.Client.GetFromJsonAsync<PagedDto<CategoryDto>>(
            new Uri("/api/v1/merchant/categories?page=1&pageSize=50", UriKind.Relative), _json);
        Assert.Equal(2, categories!.Total);
    }

    [PostgresFact]
    public async Task Delete_CategoryWithProductsOnly_StillReturns409CategoryInUse()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96009);
        var category = await CreateCategoryAsync(tenant.Client, "Busy");

        await CreateProductAsync(tenant.Client, category.Id, "Kettle", price: 10m);

        var response = await tenant.Client.DeleteAsync(
            new Uri($"/api/v1/merchant/categories/{category.Id}", UriKind.Relative));

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<ProblemDto>(_json);
        Assert.Equal("category_in_use", problem!.Code);
    }

    [PostgresFact]
    public async Task ProductLists_FilteringByAParent_IncludeDescendantProducts()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96010);

        var root = await CreateCategoryAsync(tenant.Client, "Drinks");
        var child = await CreateCategoryAsync(tenant.Client, "Tea", root.Id);
        var grandchild = await CreateCategoryAsync(tenant.Client, "Green tea", child.Id);

        var rootProduct = await CreateProductAsync(tenant.Client, root.Id, "Samovar", price: 100m);
        var childProduct = await CreateProductAsync(tenant.Client, child.Id, "Black tea", price: 50m);
        var grandchildProduct = await CreateProductAsync(tenant.Client, grandchild.Id, "Sencha", price: 70m);

        var merchantList = await tenant.Client.GetFromJsonAsync<PagedDto<ProductDto>>(
            new Uri($"/api/v1/merchant/products?categoryId={root.Id}&page=1&pageSize=50", UriKind.Relative),
            _json);

        // Contract §1.5: the merchant filter is exact-match (the panel wants one category's stock, not a
        // subtree roll-up) — the deliberate asymmetry against the storefront below.
        Assert.Equal(1, merchantList!.Total);
        Assert.Contains(merchantList.Items, p => p.Id == rootProduct.Id);
        Assert.DoesNotContain(merchantList.Items, p => p.Id == childProduct.Id);
        Assert.DoesNotContain(merchantList.Items, p => p.Id == grandchildProduct.Id);

        // A leaf filters to itself only, and a mid-level category no longer pulls in its children.
        var leafList = await tenant.Client.GetFromJsonAsync<PagedDto<ProductDto>>(
            new Uri($"/api/v1/merchant/products?categoryId={child.Id}&page=1&pageSize=50", UriKind.Relative),
            _json);
        Assert.Equal(1, leafList!.Total);
        Assert.Contains(leafList.Items, p => p.Id == childProduct.Id);

        // The storefront expands the same category into its whole subtree.
        using var anon = _factory.CreateClient();
        var storefrontList = await anon.GetFromJsonAsync<PagedDto<StorefrontProductSummaryDto>>(
            new Uri($"/api/v1/storefront/{tenant.Slug}/products?categoryId={root.Id}", UriKind.Relative),
            _json);

        Assert.Equal(3, storefrontList!.Total);
        Assert.Contains(storefrontList.Items, p => p.Id == grandchildProduct.Id);
    }

    [PostgresFact]
    public async Task Update_ClearParentCategory_MovesTheCategoryBackToTheRoot()
    {
        var tenant = await MerchantTestClient.CreateAsync(_factory, 96011);

        var root = await CreateCategoryAsync(tenant.Client, "Root");
        var child = await CreateCategoryAsync(tenant.Client, "Child", root.Id);

        var response = await tenant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/categories/{child.Id}", UriKind.Relative),
            new { clearParentCategory = true });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var updated = await response.Content.ReadFromJsonAsync<CategoryDto>(_json);
        Assert.Null(updated!.ParentCategoryId);

        // The root can now be deleted, which proves the link really is gone.
        var deleted = await tenant.Client.DeleteAsync(
            new Uri($"/api/v1/merchant/categories/{root.Id}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.NoContent, deleted.StatusCode);
    }

    private static async Task<CategoryDto> CreateCategoryAsync(
        HttpClient client,
        string name,
        Guid? parentCategoryId = null)
    {
        var payload = new
        {
            name,
            slug = $"{name.Replace(' ', '-').ToLowerInvariant()}-{Guid.NewGuid():N}"[..24],
            parentCategoryId,
        };

        var response = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            payload);

        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<CategoryDto>(_json))!;
    }

    private static async Task<ProductDto> CreateProductAsync(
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

    private sealed record PagedDto<T>(List<T> Items, int Total, int Page, int PageSize);

    private sealed record CategoryDto(Guid Id, string Name, string Slug, Guid? ParentCategoryId);

    private sealed record StorefrontCategoryDto(Guid Id, string Slug, Guid? ParentCategoryId);

    private sealed record ProductDto(Guid Id, string Name, decimal Price);

    private sealed record StorefrontProductSummaryDto(Guid Id, string Name);

    private sealed record ProblemDto(string? Title, int? Status, string? Code);
}
