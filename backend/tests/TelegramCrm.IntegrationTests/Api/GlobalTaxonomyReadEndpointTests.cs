using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.10.0 contract §4.1: the read-only global taxonomy endpoints are authenticated with a plain JWT
/// (no staff policy, no tenant header, independent of the TMA-only gate), serve the seeded 5.0.4 dataset
/// (14 roots / 56 mids / 224 depth-3 leaves + childless depth-1 other-products = 225 leaves), order every level by <c>SortOrder</c>, and carry a dataset-versioned
/// strong ETag plus <c>Cache-Control: private, max-age=300</c> with RFC 9110 <c>If-None-Match</c> negotiation.
/// Each assertion is cross-checked against the real PostgreSQL rows, never against the response alone.
/// </summary>
public sealed class GlobalTaxonomyReadEndpointTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private static readonly Regex _etagShape = new("^\"5\\.0\\.4-[0-9a-f]{16}\"$", RegexOptions.CultureInvariant);

    private readonly CrmApiFactory _factory;

    public GlobalTaxonomyReadEndpointTests(CrmApiFactory factory) => _factory = factory;

    // -------------------------------------------------------------------------------------------
    // §4.1 no token -> 401 on every taxonomy route
    // -------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task WithoutBearerToken_AllTaxonomyRoutes_Return401()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var (rootSlug, leafSlug) = await GetRootAndLeafSlugsAsync();
        using var anon = _factory.CreateClient();

        foreach (var url in new[]
                 {
                     "/api/v1/taxonomy/tree",
                     $"/api/v1/taxonomy/categories/{rootSlug}/children",
                     "/api/v1/taxonomy/leaves",
                     $"/api/v1/taxonomy/leaves/{leafSlug}",
                 })
        {
            using var response = await anon.GetAsync(new Uri(url, UriKind.Relative));
            Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        }
    }

    // -------------------------------------------------------------------------------------------
    // §4.1 tree: 14 roots (depth 1) with depth-2 children, both ordered by SortOrder
    // -------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task Tree_ReturnsThirteenRootsWithDepthTwoChildren_OrderedBySortOrder()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, 991001);

        using var response = await merchant.Client.GetAsync(
            new Uri("/api/v1/taxonomy/tree", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var roots = await response.Content.ReadFromJsonAsync<List<TreeNodeDto>>(_json);
        Assert.NotNull(roots);
        Assert.Equal(14, roots!.Count);
        Assert.All(roots, root =>
        {
            Assert.Equal((short)1, root.Depth);
            Assert.All(root.Children, child => Assert.Equal((short)2, child.Depth));
        });

        var dbRoots = await WithDbAsync(db => db.GlobalCategories
            .AsNoTracking()
            .Where(c => c.Depth == 1)
            .OrderBy(c => c.SortOrder)
            .ThenBy(c => c.TitleFa)
            .ThenBy(c => c.Slug)
            .Select(c => new { c.Id, c.Slug })
            .ToListAsync());

        Assert.Equal(14, dbRoots.Count);
        Assert.Equal(dbRoots.Select(r => r.Slug).ToList(), roots.Select(r => r.Slug).ToList());

        foreach (var dbRoot in dbRoots)
        {
            var dbChildren = await WithDbAsync(db => db.GlobalCategories
                .AsNoTracking()
                .Where(c => c.ParentId == dbRoot.Id)
                .OrderBy(c => c.SortOrder)
                .ThenBy(c => c.TitleFa)
                .ThenBy(c => c.Slug)
                .Select(c => c.Slug)
                .ToListAsync());

            var responseRoot = roots.Single(r => r.Slug == dbRoot.Slug);
            Assert.Equal(dbChildren, responseRoot.Children.Select(c => c.Slug).ToList());

            // v0.11.0 §1.3: `other-products` is a childless depth-1 root (its own leaf); every other
            // root still exposes depth-2 children.
            if (dbRoot.Slug == "other-products")
            {
                Assert.Empty(dbChildren);
            }
            else
            {
                Assert.NotEmpty(dbChildren);
            }
        }
    }

    // -------------------------------------------------------------------------------------------
    // §4.1 children by slug or GUID id; unknown -> 404 taxonomy_not_found
    // -------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task Children_BySlugAndGuid_MatchDatabase_UnknownIs404()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, 991002);

        var dbRoot = await WithDbAsync(db => db.GlobalCategories
            .AsNoTracking()
            .Where(c => c.Depth == 1)
            .OrderBy(c => c.SortOrder)
            .Select(c => new { c.Id, c.Slug })
            .FirstAsync());

        var dbChildren = await WithDbAsync(db => db.GlobalCategories
            .AsNoTracking()
            .Where(c => c.ParentId == dbRoot.Id)
            .OrderBy(c => c.SortOrder)
            .ThenBy(c => c.TitleFa)
            .ThenBy(c => c.Slug)
            .Select(c => c.Slug)
            .ToListAsync());

        using var bySlugResponse = await merchant.Client.GetAsync(
            new Uri($"/api/v1/taxonomy/categories/{dbRoot.Slug}/children", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, bySlugResponse.StatusCode);
        var bySlug = await bySlugResponse.Content.ReadFromJsonAsync<List<LeafNodeDto>>(_json);
        Assert.NotNull(bySlug);
        Assert.Equal(dbChildren, bySlug!.Select(c => c.Slug).ToList());
        Assert.All(bySlug, child => Assert.Equal((short)2, child.Depth));

        using var byIdResponse = await merchant.Client.GetAsync(
            new Uri($"/api/v1/taxonomy/categories/{dbRoot.Id}/children", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, byIdResponse.StatusCode);
        var byId = await byIdResponse.Content.ReadFromJsonAsync<List<LeafNodeDto>>(_json);
        Assert.NotNull(byId);
        Assert.Equal(bySlug.Select(c => c.Slug).ToList(), byId!.Select(c => c.Slug).ToList());

        using var unknownSlug = await merchant.Client.GetAsync(
            new Uri("/api/v1/taxonomy/categories/no-such-category-xyz/children", UriKind.Relative));
        Assert.Equal(HttpStatusCode.NotFound, unknownSlug.StatusCode);
        Assert.Equal("taxonomy_not_found", await ErrorCodeAsync(unknownSlug));

        using var unknownGuid = await merchant.Client.GetAsync(
            new Uri($"/api/v1/taxonomy/categories/{Guid.NewGuid()}/children", UriKind.Relative));
        Assert.Equal(HttpStatusCode.NotFound, unknownGuid.StatusCode);
        Assert.Equal("taxonomy_not_found", await ErrorCodeAsync(unknownGuid));
    }

    // -------------------------------------------------------------------------------------------
    // §4.1 leaf search: childless only, ILIKE title match, invariant payload; blank -> all 225
    // -------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task LeafSearch_MatchesChildlessLeaves_WithTermAndInvariants_BlankReturns225()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, 991003);

        var leaves = await WithDbAsync(db => db.GlobalCategories
            .AsNoTracking()
            .Where(c => !db.GlobalCategories.Any(child => child.ParentId == c.Id))
            .Select(c => new { c.Slug, c.TitleFa })
            .ToListAsync());
        Assert.Equal(225, leaves.Count);

        // Resolve each leaf's depth-1 root title by walking ParentId in memory (path_fa starts with it).
        var allCats = await WithDbAsync(db => db.GlobalCategories
            .AsNoTracking()
            .Select(c => new { c.Id, c.Slug, c.TitleFa, c.ParentId, c.Depth })
            .ToListAsync());
        var byId = allCats.ToDictionary(c => c.Id);
        var rootTitleBySlug = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var leaf in leaves)
        {
            var current = allCats.Single(c => c.Slug == leaf.Slug);
            while (current.Depth > 1)
            {
                current = byId[current.ParentId!.Value];
            }

            rootTitleBySlug[leaf.Slug] = current.TitleFa;
        }

        // Pick a real Persian term from a leaf title without hardcoding one.
        var sampleLeaf = leaves.First(l => l.TitleFa.Contains(' ', StringComparison.Ordinal));
        var term = sampleLeaf.TitleFa.Split(' ')[0];
        Assert.False(string.IsNullOrWhiteSpace(term));

        var expectedSlugs = leaves
            .Where(l => l.TitleFa.Contains(term, StringComparison.OrdinalIgnoreCase))
            .Select(l => l.Slug)
            .OrderBy(s => s, StringComparer.Ordinal)
            .ToList();
        Assert.NotEmpty(expectedSlugs);

        using var response = await merchant.Client.GetAsync(
            new Uri($"/api/v1/taxonomy/leaves?search={Uri.EscapeDataString(term)}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var items = await response.Content.ReadFromJsonAsync<List<LeafSearchItemDto>>(_json);
        Assert.NotNull(items);
        Assert.Equal(
            expectedSlugs,
            items!.Select(i => i.Slug).OrderBy(s => s, StringComparer.Ordinal).ToList());

        var leafSlugs = leaves.Select(l => l.Slug).ToHashSet(StringComparer.Ordinal);
        foreach (var item in items)
        {
            Assert.Contains(item.Slug, leafSlugs); // childless leaf only
            Assert.Contains(term, item.TitleFa, StringComparison.OrdinalIgnoreCase);
            Assert.False(string.IsNullOrWhiteSpace(item.PathFa));
            Assert.StartsWith(rootTitleBySlug[item.Slug], item.PathFa, StringComparison.Ordinal);
            // v0.11.0 §1.3: `other-products` is an allow-custom leaf with zero predefined attributes.
            if (item.Slug == "other-products")
            {
                Assert.Equal(0, item.AttributeCount);
            }
            else
            {
                Assert.True(item.AttributeCount > 0, $"leaf {item.Slug} has AttributeCount {item.AttributeCount}");
            }
        }

        using var blank = await merchant.Client.GetAsync(
            new Uri("/api/v1/taxonomy/leaves?search=", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, blank.StatusCode);
        var allLeaves = await blank.Content.ReadFromJsonAsync<List<LeafSearchItemDto>>(_json);
        Assert.NotNull(allLeaves);
        Assert.Equal(225, allLeaves!.Count);
    }

    // -------------------------------------------------------------------------------------------
    // §4.1 leaf detail: grouped by GroupFa, attributes/options/units ordered; non-leaf/unknown -> 404
    // -------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task LeafDetail_GroupsOrderedWithUnits_AndNonLeafOrUnknownIs404()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, 991004);

        var leafIds = (await WithDbAsync(db => db.GlobalCategories
            .AsNoTracking()
            .Where(c => c.Depth == 3)
            .Select(c => c.Id)
            .ToListAsync())).ToHashSet();

        var numAttr = await WithDbAsync(db => db.GlobalCategoryAttributes
            .AsNoTracking()
            .Where(a => a.DataType == "number" && a.UnitCode != null && leafIds.Contains(a.CategoryId))
            .Select(a => new { a.CategoryId })
            .FirstAsync());

        var leaf = await WithDbAsync(db => db.GlobalCategories
            .AsNoTracking()
            .Where(c => c.Id == numAttr.CategoryId && c.Depth == 3)
            .Select(c => new { c.Id, c.Slug })
            .FirstAsync());

        var dbAttributes = await WithDbAsync(db => db.GlobalCategoryAttributes
            .AsNoTracking()
            .Where(a => a.CategoryId == leaf.Id)
            .OrderBy(a => a.SortOrder)
            .ThenBy(a => a.Code)
            .Select(a => new { a.Id, a.Code, a.GroupFa, a.SortOrder })
            .ToListAsync());
        var dbOptions = await WithDbAsync(db => db.GlobalAttributeOptions
            .AsNoTracking()
            .Where(o => dbAttributes.Select(a => a.Id).Contains(o.AttributeId))
            .OrderBy(o => o.SortOrder)
            .ThenBy(o => o.Code)
            .Select(o => new { o.AttributeId, o.Code })
            .ToListAsync());
        var dbUnits = await WithDbAsync(db => db.GlobalUnits
            .AsNoTracking()
            .Select(u => new { u.Code, u.Symbol })
            .ToListAsync());
        var unitSymbols = dbUnits.ToDictionary(u => u.Code, u => u.Symbol, StringComparer.Ordinal);

        using var response = await merchant.Client.GetAsync(
            new Uri($"/api/v1/taxonomy/leaves/{leaf.Slug}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var detail = await response.Content.ReadFromJsonAsync<LeafDetailDto>(_json);
        Assert.NotNull(detail);
        Assert.Equal(leaf.Slug, detail!.Slug);
        Assert.False(string.IsNullOrWhiteSpace(detail.PathFa));
        Assert.NotEmpty(detail.Groups);

        // Group ordering == groups by (first attribute SortOrder, then GroupFa).
        var expectedGroupOrder = dbAttributes
            .GroupBy(a => a.GroupFa)
            .Select(g => new { GroupFa = g.Key, Min = g.Min(a => a.SortOrder) })
            .OrderBy(x => x.Min)
            .ThenBy(x => x.GroupFa, StringComparer.Ordinal)
            .Select(x => x.GroupFa)
            .ToList();
        Assert.Equal(expectedGroupOrder, detail.Groups.Select(g => g.GroupFa).ToList());

        // Within each group: attributes by SortOrder then Code; options by SortOrder then Code.
        foreach (var group in detail.Groups)
        {
            var expectedCodes = dbAttributes
                .Where(a => a.GroupFa == group.GroupFa)
                .OrderBy(a => a.SortOrder)
                .ThenBy(a => a.Code, StringComparer.Ordinal)
                .Select(a => a.Code)
                .ToList();
            Assert.Equal(expectedCodes, group.Attributes.Select(a => a.Code).ToList());

            foreach (var attribute in group.Attributes)
            {
                var attributeId = dbAttributes.Single(a => a.Code == attribute.Code).Id;
                var expectedOptionCodes = dbOptions
                    .Where(o => o.AttributeId == attributeId)
                    .Select(o => o.Code)
                    .ToList();
                Assert.Equal(expectedOptionCodes, attribute.Options.Select(o => o.Code).ToList());
            }
        }

        // At least one attribute exposes unitCode + unit.symbol, matching GlobalUnits.
        var withUnit = detail.Groups.SelectMany(g => g.Attributes)
            .FirstOrDefault(a => a.UnitCode is not null && a.Unit is not null);
        Assert.NotNull(withUnit);
        Assert.Equal(unitSymbols[withUnit!.UnitCode!], withUnit.Unit!.Symbol);

        // Unknown slug -> 404 taxonomy_not_found.
        using var unknown = await merchant.Client.GetAsync(
            new Uri("/api/v1/taxonomy/leaves/no-such-leaf-xyz", UriKind.Relative));
        Assert.Equal(HttpStatusCode.NotFound, unknown.StatusCode);
        Assert.Equal("taxonomy_not_found", await ErrorCodeAsync(unknown));

        // A depth-1 root slug and a depth-2 mid slug are not leaf resources -> 404.
        var rootSlug = await WithDbAsync(db => db.GlobalCategories
            .AsNoTracking().Where(c => c.Depth == 1).OrderBy(c => c.SortOrder).Select(c => c.Slug).FirstAsync());
        var midSlug = await WithDbAsync(db => db.GlobalCategories
            .AsNoTracking().Where(c => c.Depth == 2).OrderBy(c => c.SortOrder).Select(c => c.Slug).FirstAsync());

        foreach (var nonLeaf in new[] { rootSlug, midSlug })
        {
            using var nonLeafResponse = await merchant.Client.GetAsync(
                new Uri($"/api/v1/taxonomy/leaves/{nonLeaf}", UriKind.Relative));
            Assert.Equal(HttpStatusCode.NotFound, nonLeafResponse.StatusCode);
            Assert.Equal("taxonomy_not_found", await ErrorCodeAsync(nonLeafResponse));
        }
    }

    // -------------------------------------------------------------------------------------------
    // §4.1 cache contract: dataset ETag on all four routes, private max-age, 304 negotiation
    // -------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task CacheContract_EtagAcrossAllRoutes_CacheControl_AndConditional304()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, 991005);
        var (rootSlug, leafSlug) = await GetRootAndLeafSlugsAsync();

        var urls = new[]
        {
            "/api/v1/taxonomy/tree",
            $"/api/v1/taxonomy/categories/{rootSlug}/children",
            "/api/v1/taxonomy/leaves",
            $"/api/v1/taxonomy/leaves/{leafSlug}",
        };

        var etags = new List<string>();
        foreach (var url in urls)
        {
            using var response = await merchant.Client.GetAsync(new Uri(url, UriKind.Relative));
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);

            var etag = response.Headers.ETag?.Tag;
            Assert.False(string.IsNullOrEmpty(etag), $"route {url} did not carry an ETag");
            Assert.Matches(_etagShape, etag!);
            var cacheControl = response.Headers.CacheControl;
            Assert.NotNull(cacheControl);
            Assert.True(cacheControl!.Private);
            Assert.Equal(TimeSpan.FromSeconds(300), cacheControl.MaxAge);
            etags.Add(etag!);
        }

        Assert.Single(etags.Distinct(StringComparer.Ordinal));
        var datasetETag = etags[0];

        // Exact If-None-Match on each route -> 304, empty body, same ETag + Cache-Control.
        foreach (var url in urls)
        {
            using var conditional = new HttpRequestMessage(HttpMethod.Get, new Uri(url, UriKind.Relative));
            conditional.Headers.IfNoneMatch.ParseAdd(datasetETag);
            using var notModified = await merchant.Client.SendAsync(conditional);
            Assert.Equal(HttpStatusCode.NotModified, notModified.StatusCode);
            Assert.Equal(string.Empty, await notModified.Content.ReadAsStringAsync());
            Assert.Equal(datasetETag, notModified.Headers.ETag?.Tag);
            Assert.True(notModified.Headers.CacheControl?.Private);
            Assert.Equal(TimeSpan.FromSeconds(300), notModified.Headers.CacheControl?.MaxAge);
        }

        // Unknown resources must resolve to taxonomy_not_found before conditional cache negotiation.
        foreach (var url in new[]
                 {
                     "/api/v1/taxonomy/categories/no-such-category-xyz/children",
                     "/api/v1/taxonomy/leaves/no-such-leaf-xyz",
                 })
        {
            using var conditionalUnknown = new HttpRequestMessage(HttpMethod.Get, new Uri(url, UriKind.Relative));
            conditionalUnknown.Headers.IfNoneMatch.ParseAdd(datasetETag);
            using var notFound = await merchant.Client.SendAsync(conditionalUnknown);
            Assert.Equal(HttpStatusCode.NotFound, notFound.StatusCode);
            Assert.Equal("taxonomy_not_found", await ErrorCodeAsync(notFound));
        }

        // A stale If-None-Match -> 200 with a freshly serialized body.
        using (var stale = new HttpRequestMessage(
                   HttpMethod.Get, new Uri("/api/v1/taxonomy/tree", UriKind.Relative)))
        {
            stale.Headers.IfNoneMatch.ParseAdd("\"5.0.4-0000000000000000\"");
            using var refreshed = await merchant.Client.SendAsync(stale);
            Assert.Equal(HttpStatusCode.OK, refreshed.StatusCode);
            Assert.False(string.IsNullOrEmpty(await refreshed.Content.ReadAsStringAsync()));
        }
    }

    // -------------------------------------------------------------------------------------------
    // §4.1 auth independence: bearer token only, no tenant header, no TMA gate (APP_ENFORCE_TMA_ONLY unset)
    // -------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task WithBearerTokenOnly_NoTenantHeader_AllRoutesSucceed()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, 991006);
        var (rootSlug, leafSlug) = await GetRootAndLeafSlugsAsync();

        using var client = _factory.CreateClient();
        client.DefaultRequestHeaders.Authorization =
            new AuthenticationHeaderValue("Bearer", merchant.AccessToken);
        // Deliberately no tenant header of any kind is added.

        foreach (var url in new[]
                 {
                     "/api/v1/taxonomy/tree",
                     $"/api/v1/taxonomy/categories/{rootSlug}/children",
                     "/api/v1/taxonomy/leaves",
                     $"/api/v1/taxonomy/leaves/{leafSlug}",
                 })
        {
            using var response = await client.GetAsync(new Uri(url, UriKind.Relative));
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        }
    }

    // -------------------------------------------------------------------------------------------
    // helpers
    // -------------------------------------------------------------------------------------------

    private async Task<(string RootSlug, string LeafSlug)> GetRootAndLeafSlugsAsync()
    {
        var rootSlug = await WithDbAsync(db => db.GlobalCategories
            .AsNoTracking().Where(c => c.Depth == 1).OrderBy(c => c.SortOrder).Select(c => c.Slug).FirstAsync());
        var leafSlug = await WithDbAsync(db => db.GlobalCategories
            .AsNoTracking().Where(c => c.Depth == 3).OrderBy(c => c.SortOrder).Select(c => c.Slug).FirstAsync());
        return (rootSlug, leafSlug);
    }

    private async Task<T> WithDbAsync<T>(Func<CrmDbContext, Task<T>> read)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await read(db);
    }

    private static async Task<string?> ErrorCodeAsync(HttpResponseMessage response)
    {
        var body = await response.Content.ReadFromJsonAsync<JsonElement>(_json);
        return body.TryGetProperty("code", out var code) ? code.GetString() : null;
    }

    private sealed record TreeNodeDto(Guid Id, string Slug, string TitleFa, short Depth, List<LeafNodeDto> Children);

    private sealed record LeafNodeDto(Guid Id, string Slug, string TitleFa, short Depth);

    private sealed record LeafSearchItemDto(Guid Id, string Slug, string TitleFa, string PathFa, int AttributeCount);

    private sealed record LeafDetailDto(Guid Id, string Slug, string TitleFa, string PathFa, List<LeafGroupDto> Groups);

    private sealed record LeafGroupDto(string GroupFa, List<LeafAttributeDto> Attributes);

    private sealed record LeafAttributeDto(
        string Code,
        string TitleFa,
        string DataType,
        bool IsRequired,
        bool IsVariant,
        string? UnitCode,
        LeafUnitDto? Unit,
        List<LeafOptionDto> Options);

    private sealed record LeafUnitDto(string Code, string Symbol);

    private sealed record LeafOptionDto(string Code, string LabelFa, int SortOrder);
}
