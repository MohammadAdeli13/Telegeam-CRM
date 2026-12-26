using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Npgsql;
using TelegramCrm.Application.Merchant;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.11.0 §9.8 A1/A2 proofs against real PostgreSQL 16:
/// merchant used-categories reads and global-category discount targeting/clearing.
/// </summary>
public sealed class V0110TaxonomyMerchantUsageTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);
    private static readonly string[] _usedCategoryProperties =
    [
        "activeProductCount", "globalCategoryId", "inactiveProductCount", "pathFa",
        "rootTitleFa", "slug", "titleFa", "totalProductCount",
    ];
    private readonly CrmApiFactory _factory;

    public V0110TaxonomyMerchantUsageTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task UsedCategories_ReturnsExactShapeCountsOrderAndStrictTenantIsolation()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, 96401);
        var stranger = await MerchantTestClient.CreateAsync(_factory, 96402);
        var leaves = await QueryLeavesAsync(limit: 4, offset: 30);
        var used = leaves.Take(3).ToArray();
        var empty = leaves[3];

        // Mixed leaf: 2 active + 1 inactive.
        await CreateProductAsync(owner.Client, used[0].Id, "mixed-a1", 100m, isActive: true);
        await CreateProductAsync(owner.Client, used[0].Id, "mixed-a2", 110m, isActive: true);
        await CreateProductAsync(owner.Client, used[0].Id, "mixed-i", 120m, isActive: false);

        // Inactive-only leaf.
        await CreateProductAsync(owner.Client, used[1].Id, "inactive-only", 200m, isActive: false);

        // Active-only leaf.
        await CreateProductAsync(owner.Client, used[2].Id, "active-only", 300m, isActive: true);

        // Other tenant's products must never bleed into owner counts (including on a shared leaf).
        await CreateProductAsync(stranger.Client, used[0].Id, "stranger-a1", 400m, isActive: true);
        await CreateProductAsync(stranger.Client, used[0].Id, "stranger-a2", 410m, isActive: true);
        await CreateProductAsync(stranger.Client, used[1].Id, "stranger-a3", 420m, isActive: true);

        using var response = await owner.Client.GetAsync(
            new Uri("/api/v1/merchant/taxonomy/used-categories", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var categories = document.RootElement.GetProperty("categories");
        Assert.Equal(3, categories.GetArrayLength());

        var expectedOrder = used
            .OrderBy(leaf => leaf.RootSort)
            .ThenBy(leaf => leaf.LeafSort)
            .ThenBy(leaf => leaf.TitleFa, StringComparer.Ordinal)
            .ThenBy(leaf => leaf.Slug, StringComparer.Ordinal)
            .ToArray();

        var counts = new Dictionary<Guid, (int Total, int Active, int Inactive)>
        {
            [used[0].Id] = (3, 2, 1),
            [used[1].Id] = (1, 0, 1),
            [used[2].Id] = (1, 1, 0),
        };

        for (var i = 0; i < expectedOrder.Length; i++)
        {
            var actual = categories[i];
            var leaf = expectedOrder[i];
            var (total, active, inactive) = counts[leaf.Id];

            Assert.Equal(
                _usedCategoryProperties,
                actual.EnumerateObject().Select(property => property.Name).OrderBy(name => name, StringComparer.Ordinal).ToArray());
            Assert.Equal(leaf.Id, actual.GetProperty("globalCategoryId").GetGuid());
            Assert.Equal(leaf.Slug, actual.GetProperty("slug").GetString());
            Assert.Equal(leaf.TitleFa, actual.GetProperty("titleFa").GetString());
            Assert.Equal(leaf.PathFa, actual.GetProperty("pathFa").GetString());
            Assert.Equal(leaf.RootTitleFa, actual.GetProperty("rootTitleFa").GetString());
            Assert.Equal(total, actual.GetProperty("totalProductCount").GetInt32());
            Assert.Equal(active, actual.GetProperty("activeProductCount").GetInt32());
            Assert.Equal(inactive, actual.GetProperty("inactiveProductCount").GetInt32());
        }

        Assert.DoesNotContain(categories.EnumerateArray(), row => row.TryGetProperty("categoryId", out _));
        Assert.DoesNotContain(categories.EnumerateArray(), row => row.GetProperty("globalCategoryId").GetGuid() == empty.Id);

        using var anonymous = await _factory.CreateClient().GetAsync(
            new Uri("/api/v1/merchant/taxonomy/used-categories", UriKind.Relative));
        Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
    }

    [PostgresFact]
    public async Task DiscountByGlobalCategory_HandlesSubtreeActiveInactiveEmptyForeignAndUnknown()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, 96410);
        var stranger = await MerchantTestClient.CreateAsync(_factory, 96411);
        var root = await QueryRootWithTwoLeavesAsync();
        var (leafA, leafB) = (root.Leaves[0], root.Leaves[1]);
        var otherLeaf = (await QueryLeavesAsync(limit: 1, offset: 80)).Single();

        var active = await CreateProductAsync(owner.Client, leafA.Id, "Owner active", 1_000m, isActive: true);
        var inactive = await CreateProductAsync(owner.Client, leafB.Id, "Owner inactive", 1_000m, isActive: false);
        var foreign = await CreateProductAsync(stranger.Client, leafB.Id, "Foreign sibling", 1_000m, isActive: true);
        var foreignOnly = await CreateProductAsync(stranger.Client, otherLeaf.Id, "Foreign only", 1_000m, isActive: true);

        using (var apply = await PostDiscountAsync(
                   owner.Client,
                   new { globalCategoryId = root.Id, mode = "percent", value = 10m }))
        {
            Assert.Equal(HttpStatusCode.OK, apply.StatusCode);
            var report = await apply.Content.ReadFromJsonAsync<BulkDiscountResultDto>(_json);
            Assert.Equal(2, report!.Items.Count);
            Assert.All(report.Items, item => Assert.Equal(BulkDiscountLimits.StatusUpdated, item.Status));
        }

        AssertProduct(await GetProductAsync(owner.Client, active.Id), 900m, 1_000m);
        AssertProduct(await GetProductAsync(owner.Client, inactive.Id), 900m, 1_000m);
        AssertProduct(await GetProductAsync(stranger.Client, foreign.Id), 1_000m, null);

        using (var clear = await PostDiscountAsync(
                   owner.Client,
                   new { globalCategoryId = root.Id, mode = "clear" }))
        {
            Assert.Equal(HttpStatusCode.OK, clear.StatusCode);
            var report = await clear.Content.ReadFromJsonAsync<BulkDiscountResultDto>(_json);
            Assert.Equal(2, report!.Items.Count);
            Assert.All(report.Items, item => Assert.Equal(BulkDiscountLimits.StatusUpdated, item.Status));
        }

        AssertProduct(await GetProductAsync(owner.Client, active.Id), 1_000m, null);
        AssertProduct(await GetProductAsync(owner.Client, inactive.Id), 1_000m, null);

        var ownerEmptyLeaf = (await QueryLeavesAsync(limit: 1, offset: 120)).Single();
        using (var empty = await PostDiscountAsync(
                   owner.Client,
                   new { globalCategoryId = ownerEmptyLeaf.Id, mode = "percent", value = 10m }))
        {
            Assert.Equal(HttpStatusCode.UnprocessableEntity, empty.StatusCode);
            using var problem = JsonDocument.Parse(await empty.Content.ReadAsStringAsync());
            Assert.Equal("discount_category_empty", problem.RootElement.GetProperty("code").GetString());
            Assert.Equal("globalCategoryId", problem.RootElement.GetProperty("field").GetString());
        }

        // The leaf has a product, but only in another tenant.
        using (var foreignOnlyResponse = await PostDiscountAsync(
                   owner.Client,
                   new { globalCategoryId = otherLeaf.Id, mode = "percent", value = 10m }))
        {
            Assert.Equal(HttpStatusCode.UnprocessableEntity, foreignOnlyResponse.StatusCode);
            using var problem = JsonDocument.Parse(await foreignOnlyResponse.Content.ReadAsStringAsync());
            Assert.Equal("discount_category_empty", problem.RootElement.GetProperty("code").GetString());
            Assert.Equal("globalCategoryId", problem.RootElement.GetProperty("field").GetString());
        }

        AssertProduct(await GetProductAsync(stranger.Client, foreignOnly.Id), 1_000m, null);

        var unknown = Guid.NewGuid();
        foreach (var mode in new[] { "percent", "clear" })
        {
            using var missing = await PostDiscountAsync(
                owner.Client,
                new { globalCategoryId = unknown, mode, value = 10m });
            Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
            using var problem = JsonDocument.Parse(await missing.Content.ReadAsStringAsync());
            Assert.Equal("global_category_not_found", problem.RootElement.GetProperty("code").GetString());
        }

        AssertProduct(await GetProductAsync(owner.Client, active.Id), 1_000m, null);
        AssertProduct(await GetProductAsync(owner.Client, inactive.Id), 1_000m, null);
    }

    private static void AssertProduct(ProductSummary product, decimal price, decimal? discountBasePrice)
    {
        Assert.Equal(price, product.Price);
        Assert.Equal(discountBasePrice, product.DiscountBasePrice);
    }

    private static async Task<ProductSummary> CreateProductAsync(
        HttpClient client,
        Guid globalCategoryId,
        string name,
        decimal price,
        bool isActive)
    {
        using var response = await client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { globalCategoryId, name, price, stock = 5, isActive });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<ProductSummary>(_json))!;
    }

    private static async Task<ProductSummary> GetProductAsync(HttpClient client, Guid id) =>
        (await client.GetFromJsonAsync<ProductSummary>(
            new Uri($"/api/v1/merchant/products/{id}", UriKind.Relative),
            _json))!;

    private static Task<HttpResponseMessage> PostDiscountAsync(HttpClient client, object payload) =>
        client.PostAsJsonAsync(new Uri("/api/v1/merchant/products/discount", UriKind.Relative), payload);

    private async Task<LeafRow[]> QueryLeavesAsync(int limit, int offset)
    {
        await using var connection = new NpgsqlConnection(_factory.PostgresConnectionStringForTests);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand(
            """
            SELECT leaf."Id", leaf."Slug", leaf."TitleFa", leaf."PathFa", root."TitleFa",
                   root."SortOrder", leaf."SortOrder"
            FROM "GlobalCategories" leaf
            JOIN "GlobalCategories" parent ON parent."Id" = COALESCE(leaf."ParentId", leaf."Id")
            JOIN "GlobalCategories" root ON root."Id" = COALESCE(parent."ParentId", parent."Id")
            WHERE NOT EXISTS (
                SELECT FROM "GlobalCategories" child WHERE child."ParentId" = leaf."Id")
            ORDER BY root."SortOrder", leaf."SortOrder", leaf."TitleFa", leaf."Slug", leaf."Id"
            LIMIT @limit OFFSET @offset
            """,
            connection);
        command.Parameters.AddWithValue("limit", limit);
        command.Parameters.AddWithValue("offset", offset);
        var rows = new List<LeafRow>();
        await using var reader = await command.ExecuteReaderAsync();
        while (await reader.ReadAsync())
        {
            rows.Add(new LeafRow(
                reader.GetGuid(0),
                reader.GetString(1),
                reader.GetString(2),
                reader.GetString(3),
                reader.GetString(4),
                reader.GetInt32(5),
                reader.GetInt32(6)));
        }

        Assert.Equal(limit, rows.Count);
        return rows.ToArray();
    }

    private async Task<RootLeaves> QueryRootWithTwoLeavesAsync()
    {
        await using var connection = new NpgsqlConnection(_factory.PostgresConnectionStringForTests);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand(
            """
            SELECT root."Id"
            FROM "GlobalCategories" leaf
            JOIN "GlobalCategories" parent ON parent."Id" = COALESCE(leaf."ParentId", leaf."Id")
            JOIN "GlobalCategories" root ON root."Id" = COALESCE(parent."ParentId", parent."Id")
            WHERE NOT EXISTS (
                SELECT FROM "GlobalCategories" child WHERE child."ParentId" = leaf."Id")
            GROUP BY root."Id"
            HAVING count(*) >= 2
            ORDER BY min(root."SortOrder"), root."Id"
            LIMIT 1
            """,
            connection);
        var rootId = (Guid)(await command.ExecuteScalarAsync())!;

        await using var leavesCommand = new NpgsqlCommand(
            """
            SELECT leaf."Id", leaf."Slug", leaf."TitleFa", leaf."PathFa", root."TitleFa",
                   root."SortOrder", leaf."SortOrder"
            FROM "GlobalCategories" leaf
            JOIN "GlobalCategories" parent ON parent."Id" = COALESCE(leaf."ParentId", leaf."Id")
            JOIN "GlobalCategories" root ON root."Id" = COALESCE(parent."ParentId", parent."Id")
            WHERE NOT EXISTS (
                SELECT FROM "GlobalCategories" child WHERE child."ParentId" = leaf."Id")
              AND root."Id" = @root
            ORDER BY leaf."SortOrder", leaf."TitleFa", leaf."Slug", leaf."Id"
            LIMIT 2
            """,
            connection);
        leavesCommand.Parameters.AddWithValue("root", rootId);
        var rows = new List<LeafRow>();
        await using var reader = await leavesCommand.ExecuteReaderAsync();
        while (await reader.ReadAsync())
        {
            rows.Add(new LeafRow(
                reader.GetGuid(0),
                reader.GetString(1),
                reader.GetString(2),
                reader.GetString(3),
                reader.GetString(4),
                reader.GetInt32(5),
                reader.GetInt32(6)));
        }

        Assert.Equal(2, rows.Count);
        return new RootLeaves(rootId, rows.ToArray());
    }

    private sealed record ProductSummary(Guid Id, decimal Price, decimal? DiscountBasePrice);

    private sealed record LeafRow(
        Guid Id,
        string Slug,
        string TitleFa,
        string PathFa,
        string RootTitleFa,
        int RootSort,
        int LeafSort);

    private sealed record RootLeaves(Guid Id, LeafRow[] Leaves);
}
