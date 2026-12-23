using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.11.0 PR-1c: every global taxonomy read DTO carries the authoritative <c>GlobalCategories.Id</c>
/// as the camelCase JSON <c>id</c> member, so the Mini App never derives a global-category GUID
/// client-side (no UUIDv5 over <c>category:&lt;slug&gt;</c>). Purely additive contract coverage:
/// every id is cross-checked against the real PostgreSQL rows of the running API host, and the
/// returned id is proven usable as-is as a merchant product's <c>globalCategoryId</c>.
/// </summary>
public sealed class V0110TaxonomyDtoIdTests : IClassFixture<CrmApiFactory>
{
    private const string _otherProductsSlug = "other-products";
    private const string _womenCoatsSlug = "women-coats";

    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private static readonly Regex _etagShape = new("^\"5\\.0\\.4-[0-9a-f]{16}\"$", RegexOptions.CultureInvariant);

    private readonly CrmApiFactory _factory;

    public V0110TaxonomyDtoIdTests(CrmApiFactory factory) => _factory = factory;

    // -------------------------------------------------------------------------------------------
    // /tree: roots and depth-2 children carry the DB id; other-products root carries its id childless
    // -------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task Tree_RootAndChildIds_EqualDatabaseIds_OtherProductsIsChildlessWithIdAsync()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997200001);

        using var response = await merchant.Client.GetAsync(
            new Uri("/api/v1/taxonomy/tree", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var raw = await response.Content.ReadAsStringAsync();

        // The JSON member is exactly camelCase `id` on both levels (minimal-API web defaults), never `Id`.
        using (var document = JsonDocument.Parse(raw))
        {
            var rootElements = document.RootElement.EnumerateArray().ToList();
            Assert.Equal(14, rootElements.Count);
            foreach (var rootElement in rootElements)
            {
                Assert.True(rootElement.TryGetProperty("id", out var rootIdElement), $"root missing `id`: {rootElement}");
                Assert.True(rootIdElement.TryGetGuid(out var rootId));
                Assert.NotEqual(Guid.Empty, rootId);
                Assert.False(rootElement.TryGetProperty("Id", out _));

                foreach (var childElement in rootElement.GetProperty("children").EnumerateArray())
                {
                    Assert.True(childElement.TryGetProperty("id", out var childIdElement), $"child missing `id`: {childElement}");
                    Assert.True(childIdElement.TryGetGuid(out var childId));
                    Assert.NotEqual(Guid.Empty, childId);
                }
            }
        }

        var roots = JsonSerializer.Deserialize<List<TreeNodeDto>>(raw, _json);
        Assert.NotNull(roots);
        Assert.Equal(14, roots!.Count);

        var dbCategories = await WithDbAsync(db => db.GlobalCategories
            .AsNoTracking()
            .Select(c => new { c.Id, c.Slug })
            .ToListAsync());
        var idBySlug = dbCategories.ToDictionary(c => c.Slug, c => c.Id, StringComparer.Ordinal);

        foreach (var root in roots)
        {
            Assert.NotEqual(Guid.Empty, root.Id);
            Assert.Equal(idBySlug[root.Slug], root.Id);
            foreach (var child in root.Children)
            {
                Assert.NotEqual(Guid.Empty, child.Id);
                Assert.Equal(idBySlug[child.Slug], child.Id);
            }
        }

        var other = roots.Single(root => root.Slug == _otherProductsSlug);
        Assert.Equal(idBySlug[_otherProductsSlug], other.Id);
        Assert.Empty(other.Children);
    }

    // -------------------------------------------------------------------------------------------
    // /categories/{key}/children: child ids equal the DB ids, by slug key and by GUID key alike
    // -------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task Children_ExposeDatabaseIds_BySlugKeyAndByGuidKeyAsync()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997200002);

        var parent = await WithDbAsync(db => db.GlobalCategories
            .AsNoTracking()
            .Where(c => c.Depth == 1 && c.Slug != _otherProductsSlug)
            .OrderBy(c => c.SortOrder)
            .Select(c => new { c.Id, c.Slug })
            .FirstAsync());

        var dbChildren = await WithDbAsync(db => db.GlobalCategories
            .AsNoTracking()
            .Where(c => c.ParentId == parent.Id)
            .OrderBy(c => c.SortOrder)
            .ThenBy(c => c.TitleFa)
            .ThenBy(c => c.Slug)
            .Select(c => new { c.Id, c.Slug })
            .ToListAsync());
        Assert.NotEmpty(dbChildren);

        var bySlug = await GetChildrenAsync(merchant, parent.Slug);
        var byId = await GetChildrenAsync(merchant, parent.Id.ToString());

        Assert.Equal(dbChildren.Select(c => c.Slug).ToList(), bySlug.Select(c => c.Slug).ToList());
        Assert.Equal(dbChildren.Select(c => c.Id).ToList(), bySlug.Select(c => c.Id).ToList());
        Assert.Equal(bySlug.Select(c => c.Id).ToList(), byId.Select(c => c.Id).ToList());
        Assert.Equal(bySlug.Select(c => c.Slug).ToList(), byId.Select(c => c.Slug).ToList());
        Assert.All(bySlug, child => Assert.NotEqual(Guid.Empty, child.Id));
    }

    // -------------------------------------------------------------------------------------------
    // /leaves and /leaves?search=: every returned leaf id equals the DB id; 225 leaves unchanged
    // -------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task Leaves_AllAndSearch_ExposeDatabaseIds_225Leaves_OtherProductsCarriesIdAsync()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997200003);

        var dbLeaves = await WithDbAsync(db => db.GlobalCategories
            .AsNoTracking()
            .Where(c => !db.GlobalCategories.Any(child => child.ParentId == c.Id))
            .Select(c => new { c.Id, c.Slug, c.TitleFa })
            .ToListAsync());
        Assert.Equal(225, dbLeaves.Count);
        var idBySlug = dbLeaves.ToDictionary(leaf => leaf.Slug, leaf => leaf.Id, StringComparer.Ordinal);

        var all = await GetLeavesAsync(merchant, "/api/v1/taxonomy/leaves");
        Assert.Equal(225, all.Count);
        foreach (var item in all)
        {
            Assert.NotEqual(Guid.Empty, item.Id);
            Assert.Equal(idBySlug[item.Slug], item.Id);
        }

        var other = all.Single(item => item.Slug == _otherProductsSlug);
        Assert.Equal(idBySlug[_otherProductsSlug], other.Id);

        // Pick a real Persian term from a leaf title without hardcoding one.
        var sampleLeaf = dbLeaves.First(leaf => leaf.TitleFa.Contains(' ', StringComparison.Ordinal));
        var term = sampleLeaf.TitleFa.Split(' ')[0];
        Assert.False(string.IsNullOrWhiteSpace(term));

        var expectedSlugs = dbLeaves
            .Where(leaf => leaf.TitleFa.Contains(term, StringComparison.OrdinalIgnoreCase))
            .Select(leaf => leaf.Slug)
            .OrderBy(slug => slug, StringComparer.Ordinal)
            .ToList();
        Assert.NotEmpty(expectedSlugs);

        var searched = await GetLeavesAsync(
            merchant,
            $"/api/v1/taxonomy/leaves?search={Uri.EscapeDataString(term)}");
        Assert.Equal(
            expectedSlugs,
            searched.Select(item => item.Slug).OrderBy(slug => slug, StringComparer.Ordinal).ToList());
        foreach (var item in searched)
        {
            Assert.NotEqual(Guid.Empty, item.Id);
            Assert.Equal(idBySlug[item.Slug], item.Id);
        }
    }

    // -------------------------------------------------------------------------------------------
    // /leaves/{slug}: other-products and a structured leaf both carry their DB id
    // -------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task LeafDetail_ExposesDatabaseId_ForOtherProductsAndStructuredLeafAsync()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997200004);

        foreach (var slug in new[] { _otherProductsSlug, _womenCoatsSlug })
        {
            var dbId = await WithDbAsync(db => db.GlobalCategories
                .AsNoTracking()
                .Where(c => c.Slug == slug)
                .Select(c => c.Id)
                .SingleAsync());

            var detail = await GetLeafAsync(merchant, slug);
            Assert.NotEqual(Guid.Empty, detail.Id);
            Assert.Equal(dbId, detail.Id);
            Assert.Equal(slug, detail.Slug);
        }
    }

    // -------------------------------------------------------------------------------------------
    // End-to-end: the read-DTO id is posted back verbatim as globalCategoryId — zero client-side
    // UUIDv5 derivation over category:<slug>.
    // -------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task LeafId_FromReadDto_IsUsableAsGlobalCategoryId_WithoutClientSideUuidv5Async()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997200005);

        var otherProducts = await GetLeafAsync(merchant, _otherProductsSlug);
        var womenCoats = await GetLeafAsync(merchant, _womenCoatsSlug);

        // `other-products` is allow-custom with zero attributes, so a create sending only the read
        // DTO's `id` as `globalCategoryId` (and NO legacy `categoryId`) is 201.
        var (otherStatus, otherCreated) = await SendAsync(
            merchant.Client,
            HttpMethod.Post,
            "/api/v1/merchant/products",
            new Dictionary<string, object?>
            {
                ["globalCategoryId"] = otherProducts.Id,
                ["name"] = "PR-1c direct leaf id other-products",
                ["price"] = 1200m,
                ["stock"] = 3,
            });
        Assert.True(otherStatus == HttpStatusCode.Created, $"expected 201 got {(int)otherStatus}: {otherCreated}");
        Assert.Equal(otherProducts.Id, otherCreated.GetProperty("globalCategoryId").GetGuid());
        Assert.Equal(_otherProductsSlug, otherCreated.GetProperty("globalCategorySlug").GetString());
        var otherProductId = otherCreated.GetProperty("id").GetGuid();

        // A structured leaf accepts the same read-DTO id plus the required values taken from its
        // own `/leaves/{slug}` detail groups.
        var requiredRows = new List<Dictionary<string, object?>>();
        foreach (var attribute in womenCoats.Groups.SelectMany(group => group.Attributes).Where(a => a.IsRequired))
        {
            var row = new Dictionary<string, object?> { ["attributeCode"] = attribute.Code };
            switch (attribute.DataType)
            {
                case "select":
                    Assert.NotEmpty(attribute.Options);
                    row["optionCode"] = attribute.Options[0].Code;
                    break;
                case "number":
                    row["numberValue"] = 5m;
                    break;
                case "boolean":
                    row["booleanValue"] = true;
                    break;
                case "text":
                    row["textValue"] = "ok";
                    break;
                default:
                    throw new InvalidOperationException($"unexpected attribute data type '{attribute.DataType}'");
            }

            requiredRows.Add(row);
        }

        Assert.NotEmpty(requiredRows);

        var (structuredStatus, structuredCreated) = await SendAsync(
            merchant.Client,
            HttpMethod.Post,
            "/api/v1/merchant/products",
            new Dictionary<string, object?>
            {
                ["globalCategoryId"] = womenCoats.Id,
                ["name"] = "PR-1c direct leaf id women-coats",
                ["price"] = 2500m,
                ["stock"] = 2,
                ["structuredAttributeValues"] = requiredRows,
            });
        Assert.True(structuredStatus == HttpStatusCode.Created, $"expected 201 got {(int)structuredStatus}: {structuredCreated}");
        Assert.Equal(womenCoats.Id, structuredCreated.GetProperty("globalCategoryId").GetGuid());
        Assert.Equal(_womenCoatsSlug, structuredCreated.GetProperty("globalCategorySlug").GetString());
        var structuredProductId = structuredCreated.GetProperty("id").GetGuid();

        // PATCH-wise repeat: move the structured product to the id read from /leaves/other-products.
        var (patchStatus, patched) = await SendAsync(
            merchant.Client,
            HttpMethod.Patch,
            $"/api/v1/merchant/products/{structuredProductId}",
            new Dictionary<string, object?> { ["globalCategoryId"] = otherProducts.Id });
        Assert.True(patchStatus == HttpStatusCode.OK, $"expected 200 got {(int)patchStatus}: {patched}");
        Assert.Equal(otherProducts.Id, patched.GetProperty("globalCategoryId").GetGuid());
        Assert.Equal(_otherProductsSlug, patched.GetProperty("globalCategorySlug").GetString());

        // The stored rows hold exactly the posted ids; neither create sent a legacy categoryId.
        await using var conn = OpenDb();
        Assert.Equal(otherProducts.Id, await ScalarAsync<Guid>(
            conn,
            """SELECT "GlobalCategoryId" FROM "Products" WHERE "Id" = @id""",
            ("id", otherProductId))!);
        Assert.Equal(otherProducts.Id, await ScalarAsync<Guid>(
            conn,
            """SELECT "GlobalCategoryId" FROM "Products" WHERE "Id" = @id""",
            ("id", structuredProductId))!);
        Assert.Equal(0L, await CountAsync(
            conn,
            """SELECT count(*) FROM "Products" WHERE "Id" IN (@a, @b) AND "CategoryId" IS NOT NULL""",
            ("a", otherProductId),
            ("b", structuredProductId)));
    }

    // -------------------------------------------------------------------------------------------
    // Cache contract unchanged by the additive id member: strong ETag + private max-age on all
    // four routes, If-None-Match round-trip still 304
    // -------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task CacheContract_StrongEtag_CacheControl_AndConditional304_UnchangedAsync()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, 997200006);
        var rootSlug = await WithDbAsync(db => db.GlobalCategories
            .AsNoTracking()
            .Where(c => c.Depth == 1)
            .OrderBy(c => c.SortOrder)
            .Select(c => c.Slug)
            .FirstAsync());

        var urls = new[]
        {
            "/api/v1/taxonomy/tree",
            $"/api/v1/taxonomy/categories/{rootSlug}/children",
            "/api/v1/taxonomy/leaves",
            $"/api/v1/taxonomy/leaves/{_otherProductsSlug}",
        };

        var etags = new List<string>();
        foreach (var url in urls)
        {
            using var response = await merchant.Client.GetAsync(new Uri(url, UriKind.Relative));
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);

            var etag = response.Headers.ETag;
            Assert.NotNull(etag);
            Assert.False(etag!.IsWeak, $"route {url} ETag must stay strong");
            Assert.Matches(_etagShape, etag.Tag);

            var cacheControl = response.Headers.CacheControl;
            Assert.NotNull(cacheControl);
            Assert.True(cacheControl!.Private);
            Assert.Equal(TimeSpan.FromSeconds(300), cacheControl.MaxAge);

            etags.Add(etag.Tag!);
        }

        Assert.Single(etags.Distinct(StringComparer.Ordinal));
        var datasetETag = etags[0];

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
    }

    // -------------------------------------------------------------------------------------------
    // helpers
    // -------------------------------------------------------------------------------------------

    private static async Task<List<TaxonomyChildDto>> GetChildrenAsync(MerchantTestClient merchant, string key)
    {
        using var response = await merchant.Client.GetAsync(
            new Uri($"/api/v1/taxonomy/categories/{key}/children", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var children = await response.Content.ReadFromJsonAsync<List<TaxonomyChildDto>>(_json);
        Assert.NotNull(children);
        return children!;
    }

    private static async Task<List<LeafSearchItemDto>> GetLeavesAsync(MerchantTestClient merchant, string url)
    {
        using var response = await merchant.Client.GetAsync(new Uri(url, UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var leaves = await response.Content.ReadFromJsonAsync<List<LeafSearchItemDto>>(_json);
        Assert.NotNull(leaves);
        return leaves!;
    }

    private static async Task<LeafDetailDto> GetLeafAsync(MerchantTestClient merchant, string slug)
    {
        using var response = await merchant.Client.GetAsync(
            new Uri($"/api/v1/taxonomy/leaves/{slug}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var detail = await response.Content.ReadFromJsonAsync<LeafDetailDto>(_json);
        Assert.NotNull(detail);
        return detail!;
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
            request.Content = JsonContent.Create(payload, options: _json);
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

    private async Task<T> WithDbAsync<T>(Func<CrmDbContext, Task<T>> read)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await read(db);
    }

    private NpgsqlConnection OpenDb()
    {
        var connection = new NpgsqlConnection(_factory.PostgresConnectionStringForTests);
        connection.Open();
        return connection;
    }

    private static async Task<T> ScalarAsync<T>(
        NpgsqlConnection connection,
        string sql,
        params (string Name, object? Value)[] arguments)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        foreach (var (name, value) in arguments)
        {
            command.Parameters.AddWithValue(name, value ?? DBNull.Value);
        }

        var result = await command.ExecuteScalarAsync();
        if (result is null || result is DBNull)
        {
            throw new InvalidOperationException($"expected a {typeof(T).Name} scalar but the query returned NULL");
        }

        if (result is T typed)
        {
            return typed;
        }

        if (typeof(T) == typeof(Guid))
        {
            return (T)(object)Guid.Parse(Convert.ToString(result, CultureInfo.InvariantCulture)!);
        }

        return (T)Convert.ChangeType(result, typeof(T), CultureInfo.InvariantCulture);
    }

    private static async Task<long> CountAsync(
        NpgsqlConnection connection,
        string sql,
        params (string Name, object? Value)[] arguments) =>
        await ScalarAsync<long>(connection, sql, arguments);

    private sealed record TaxonomyChildDto(
        Guid Id,
        string Slug,
        string TitleFa,
        short Depth,
        bool IsLeaf,
        bool AllowCustomAttributes);

    private sealed record TreeNodeDto(
        Guid Id,
        string Slug,
        string TitleFa,
        short Depth,
        List<TreeNodeChildDto> Children);

    private sealed record TreeNodeChildDto(Guid Id, string Slug, string TitleFa, short Depth);

    private sealed record LeafSearchItemDto(
        Guid Id,
        string Slug,
        string TitleFa,
        string PathFa,
        int AttributeCount);

    private sealed record LeafDetailDto(
        Guid Id,
        string Slug,
        string TitleFa,
        string PathFa,
        List<LeafGroupDto> Groups,
        bool AllowCustomAttributes);

    private sealed record LeafGroupDto(string GroupFa, List<LeafAttributeDto> Attributes);

    private sealed record LeafAttributeDto(
        string Code,
        string TitleFa,
        string DataType,
        bool IsRequired,
        bool IsVariant,
        string? UnitCode,
        LeafUnitDto? Unit,
        List<LeafOptionDto> Options,
        bool AllowCustom);

    private sealed record LeafUnitDto(string Code, string Symbol);

    private sealed record LeafOptionDto(string Code, string LabelFa, int SortOrder);
}
