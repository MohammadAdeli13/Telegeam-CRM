using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Storefront;

/// <summary>
/// v0.10.0 contract §3.4, §4.3, §4.5-T8: a product linked to a depth-3 global leaf surfaces its typed
/// <c>ProductAttributeValues</c> on the storefront PDP as <c>globalSpecificationGroups</c> — select →
/// option label, number → value + unit symbol, boolean → Persian label, text → stored text — grouped by
/// <c>GroupFa</c> and ordered by attribute <c>SortOrder</c>; no <c>sku</c>/<c>variantSku</c>/<c>costPrice</c>
/// key appears at any depth; and an unlinked product serializes an empty group array.
/// </summary>
public sealed class StorefrontGlobalSpecificationTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public StorefrontGlobalSpecificationTests(CrmApiFactory factory) => _factory = factory;

    // -------------------------------------------------------------------------------------------
    // §3.4 / §4.3 / §4.5-T8 linked product: typed groups + deep no-leak walk
    // -------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task LinkedProduct_PdpProjectsTypedGroups_Ordered_AndLeaksNoMerchantFields()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, 996001);

        // Choose a depth-3 leaf that carries one attribute of every data type, with a real option row
        // for the select and a resolvable unit for the number, entirely from the DB.
        var leafId = await ChooseLeafWithAllDataTypesAsync();

        var selectAttr = await WithDbAsync(db => db.GlobalCategoryAttributes.AsNoTracking()
            .Where(a => a.CategoryId == leafId && a.DataType == "select"
                        && db.GlobalAttributeOptions.Any(o => o.AttributeId == a.Id))
            .OrderBy(a => a.SortOrder).ThenBy(a => a.Code)
            .Select(a => new { a.Id, a.Code })
            .FirstAsync());
        var numberAttr = await WithDbAsync(db => db.GlobalCategoryAttributes.AsNoTracking()
            .Where(a => a.CategoryId == leafId && a.DataType == "number" && a.UnitCode != null)
            .OrderBy(a => a.SortOrder).ThenBy(a => a.Code)
            .Select(a => new { a.Id, a.Code, a.UnitCode })
            .FirstAsync());
        var booleanAttr = await WithDbAsync(db => db.GlobalCategoryAttributes.AsNoTracking()
            .Where(a => a.CategoryId == leafId && a.DataType == "boolean")
            .OrderBy(a => a.SortOrder).ThenBy(a => a.Code)
            .Select(a => new { a.Id, a.Code })
            .FirstAsync());
        var textAttr = await WithDbAsync(db => db.GlobalCategoryAttributes.AsNoTracking()
            .Where(a => a.CategoryId == leafId && a.DataType == "text")
            .OrderBy(a => a.SortOrder).ThenBy(a => a.Code)
            .Select(a => new { a.Id, a.Code })
            .FirstAsync());

        var option = await WithDbAsync(db => db.GlobalAttributeOptions.AsNoTracking()
            .Where(o => o.AttributeId == selectAttr.Id)
            .OrderBy(o => o.SortOrder).ThenBy(o => o.Code)
            .Select(o => new { o.Code, o.LabelFa })
            .FirstAsync());

        var unit = await WithDbAsync(db => db.GlobalUnits.AsNoTracking()
            .Where(u => u.Code == numberAttr.UnitCode)
            .Select(u => new { u.Code, u.Symbol })
            .FirstAsync());

        // Attributes of the leaf, to assert ordering by (SortOrder, Code) across the flattened projection.
        var orderedAttributes = await WithDbAsync(db => db.GlobalCategoryAttributes.AsNoTracking()
            .Where(a => a.CategoryId == leafId)
            .OrderBy(a => a.SortOrder).ThenBy(a => a.Code)
            .Select(a => new { a.Code, a.GroupFa })
            .ToListAsync());

        const string textValue = "متن نمونهٔ مشخصات";
        const decimal numberValue = 1234.5m;
        const bool booleanValue = true;

        var productId = await CreateStorefrontVisibleProductAsync(
            merchant, leafId,
            structuredValues: new object[]
            {
                new { attributeCode = selectAttr.Code, optionCode = option.Code },
                new { attributeCode = numberAttr.Code, numberValue },
                new { attributeCode = booleanAttr.Code, booleanValue },
                new { attributeCode = textAttr.Code, textValue },
            });

        using var anon = _factory.CreateClient();
        using var response = await anon.GetAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/products/{productId}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var json = JsonSerializer.Deserialize<JsonElement>(await response.Content.ReadAsStringAsync());

        Assert.True(json.TryGetProperty("globalSpecificationGroups", out var groupsElement),
            "PDP payload must carry globalSpecificationGroups");
        Assert.Equal(JsonValueKind.Array, groupsElement.ValueKind);
        var groups = groupsElement.EnumerateArray().ToList();
        Assert.NotEmpty(groups);

        var items = groups
            .SelectMany(g => g.GetProperty("items").EnumerateArray().ToList())
            .ToList();

        var actualCodes = items.Select(i => i.GetProperty("attributeCode").GetString()!).ToList();
        var actualCodeSet = actualCodes.ToHashSet(StringComparer.Ordinal);
        var projectedAttributes = orderedAttributes.Where(a => actualCodeSet.Contains(a.Code)).ToList();
        var expectedGroupOrder = projectedAttributes
            .GroupBy(a => a.GroupFa)
            .OrderBy(g => projectedAttributes.FindIndex(a => a.GroupFa == g.Key))
            .Select(g => g.Key)
            .ToList();
        Assert.Equal(expectedGroupOrder, groups.Select(g => g.GetProperty("groupFa").GetString()!).ToList());
        foreach (var group in groups)
        {
            var groupName = group.GetProperty("groupFa").GetString();
            var expectedGroupCodes = projectedAttributes.Where(a => a.GroupFa == groupName).Select(a => a.Code).ToList();
            var actualGroupCodes = group.GetProperty("items").EnumerateArray()
                .Select(item => item.GetProperty("attributeCode").GetString()!).ToList();
            Assert.Equal(expectedGroupCodes, actualGroupCodes);
        }

        // Ordering matches attribute SortOrder (then Code) across the flattened projection.
        var expectedPresentCodes = projectedAttributes.Select(a => a.Code).ToList();
        Assert.Equal(expectedPresentCodes, actualCodes);

        // select -> optionLabelFa == LabelFa
        var selectItem = items.Single(i => i.GetProperty("attributeCode").GetString() == selectAttr.Code);
        Assert.Equal(option.LabelFa, selectItem.GetProperty("optionLabelFa").GetString());

        // number -> unitSymbol == GlobalUnits.Symbol, displayValue contains the number and the symbol
        var numberItem = items.Single(i => i.GetProperty("attributeCode").GetString() == numberAttr.Code);
        Assert.Equal(unit.Symbol, numberItem.GetProperty("unitSymbol").GetString());
        var displayValue = numberItem.GetProperty("displayValue").GetString();
        Assert.False(string.IsNullOrWhiteSpace(displayValue));
        Assert.Contains(unit.Symbol, displayValue!, StringComparison.Ordinal);
        // v0.11.0 §5.4 bug 2: the server formats the whole value+unit string and renders Persian
        // digits in FA (`0.####`), so the client renders `displayValue` verbatim.
        Assert.Contains("۱۲۳۴.۵", displayValue!, StringComparison.Ordinal);

        // boolean -> Persian label
        var booleanItem = items.Single(i => i.GetProperty("attributeCode").GetString() == booleanAttr.Code);
        Assert.Equal(booleanValue ? "بله" : "خیر", booleanItem.GetProperty("displayValue").GetString());

        // text -> stored text
        var textItem = items.Single(i => i.GetProperty("attributeCode").GetString() == textAttr.Code);
        Assert.Equal(textValue, textItem.GetProperty("displayValue").GetString());

        // T8: recursive deep walk — no merchant-only key anywhere in the entire payload.
        AssertNoForbiddenKeys(json, string.Empty);
    }

    // -------------------------------------------------------------------------------------------
    // §3.4 unlinked product: empty groups array, rest of the payload unchanged
    // -------------------------------------------------------------------------------------------

    [PostgresFact]
    public async Task UnlinkedProduct_PdpHasEmptyGlobalSpecificationGroups_AndUnchangedPayload()
    {
        await TaxonomyTestSupport.EnsureSeededAsync(_factory);
        var merchant = await MerchantTestClient.CreateAsync(_factory, 996002);

        var productId = await CreateStorefrontVisibleProductAsync(
            merchant, globalCategoryId: null, structuredValues: null);

        using var anon = _factory.CreateClient();
        using var response = await anon.GetAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/products/{productId}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var json = JsonSerializer.Deserialize<JsonElement>(await response.Content.ReadAsStringAsync());

        Assert.True(json.TryGetProperty("globalSpecificationGroups", out var groups));
        Assert.Equal(JsonValueKind.Array, groups.ValueKind);
        Assert.Equal(0, groups.GetArrayLength());

        // The rest of the PDP payload is intact: identity + a non-empty specification array.
        Assert.Equal(productId, json.GetProperty("id").GetGuid());
        Assert.True(json.TryGetProperty("specifications", out var specs));
        Assert.Equal(JsonValueKind.Array, specs.ValueKind);
        Assert.True(specs.GetArrayLength() > 0, "custom specifications must still be projected");

        AssertNoForbiddenKeys(json, string.Empty);
    }

    // -------------------------------------------------------------------------------------------
    // helpers
    // -------------------------------------------------------------------------------------------

    /// <summary>
    /// Picks a depth-3 leaf that has at least one 'select' attribute with an option, one 'number'
    /// attribute with a unit, one 'boolean' and one 'text' attribute — all present in the dataset.
    /// </summary>
    private async Task<Guid> ChooseLeafWithAllDataTypesAsync()
    {
        return await WithDbAsync(async db =>
        {
            var candidates = await db.GlobalCategories.AsNoTracking()
                .Where(c => c.Depth == 3)
                .Select(c => c.Id)
                .ToListAsync();

            foreach (var categoryId in candidates)
            {
                var types = await db.GlobalCategoryAttributes.AsNoTracking()
                    .Where(a => a.CategoryId == categoryId)
                    .Select(a => new { a.DataType, a.UnitCode, a.Id })
                    .ToListAsync();

                var hasSelectWithOption = types.Any(t => t.DataType == "select");
                var hasNumberWithUnit = types.Any(t => t.DataType == "number" && t.UnitCode != null);
                var hasBoolean = types.Any(t => t.DataType == "boolean");
                var hasText = types.Any(t => t.DataType == "text");
                if (!hasSelectWithOption || !hasNumberWithUnit || !hasBoolean || !hasText)
                {
                    continue;
                }

                var selectIds = types.Where(t => t.DataType == "select").Select(t => t.Id).ToList();
                var hasOptions = await db.GlobalAttributeOptions.AsNoTracking()
                    .AnyAsync(o => selectIds.Contains(o.AttributeId));
                if (hasOptions)
                {
                    return categoryId;
                }
            }

            throw new InvalidOperationException("No depth-3 leaf carries select+option, number+unit, boolean and text.");
        });
    }

    private async Task<Guid> CreateStorefrontVisibleProductAsync(
        MerchantTestClient merchant,
        Guid? globalCategoryId,
        object[]? structuredValues)
    {
        using var categoryResponse = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = "دستهٔ مشخصات", slug = $"gspec-{Guid.NewGuid():N}"[..20] });
        Assert.Equal(HttpStatusCode.Created, categoryResponse.StatusCode);
        var categoryJson = await categoryResponse.Content.ReadFromJsonAsync<JsonElement>(_json);
        var categoryId = categoryJson.GetProperty("id").GetGuid();

        var values = new List<object>();
        if (globalCategoryId is { } leafId)
        {
            var attrs = await WithDbAsync(db => db.GlobalCategoryAttributes.AsNoTracking()
                .Where(a => a.CategoryId == leafId)
                .OrderBy(a => a.SortOrder).ThenBy(a => a.Code)
                .Select(a => new { a.Id, a.Code, a.DataType, a.IsRequired })
                .ToListAsync());
            var codes = structuredValues?.Select(row =>
                    JsonSerializer.SerializeToElement(row, _json).GetProperty("attributeCode").GetString()!)
                .ToHashSet(StringComparer.Ordinal) ?? new HashSet<string>(StringComparer.Ordinal);

            // Satisfy any additional required attributes with the first legal dataset value.
            foreach (var attr in attrs.Where(a => a.IsRequired && !codes.Contains(a.Code)))
            {
                switch (attr.DataType)
                {
                    case "select":
                        var optionCode = await WithDbAsync(db => db.GlobalAttributeOptions.AsNoTracking()
                            .Where(o => o.AttributeId == attr.Id).OrderBy(o => o.SortOrder)
                            .Select(o => o.Code).FirstAsync());
                        values.Add(new { attributeCode = attr.Code, optionCode });
                        break;
                    case "number":
                        values.Add(new { attributeCode = attr.Code, numberValue = 10m });
                        break;
                    case "boolean":
                        values.Add(new { attributeCode = attr.Code, booleanValue = true });
                        break;
                    default:
                        values.Add(new { attributeCode = attr.Code, textValue = "test" });
                        break;
                }
            }
        }

        if (structuredValues is not null)
        {
            values.AddRange(structuredValues);
        }

        using var productResponse = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new
            {
                categoryId,
                name = "محصول با مشخصات جهانی",
                price = 250_000m,
                stock = 12,
                isActive = true,
                globalCategoryId,
                structuredAttributeValues = globalCategoryId is null ? null : values,
                specifications = new[] { new { key = "جنس", value = "پنبه" } },
            });
        Assert.Equal(HttpStatusCode.Created, productResponse.StatusCode);
        var productJson = await productResponse.Content.ReadFromJsonAsync<JsonElement>(_json);
        return productJson.GetProperty("id").GetGuid();
    }

    /// <summary>
    /// Recursively walks every object/array and fails with the exact path when it finds an object
    /// property named <c>sku</c>, <c>variantSku</c> or <c>costPrice</c> (case-insensitive).
    /// </summary>
    private static void AssertNoForbiddenKeys(JsonElement element, string path)
    {
        switch (element.ValueKind)
        {
            case JsonValueKind.Object:
                foreach (var property in element.EnumerateObject())
                {
                    var childPath = $"{path}.{property.Name}";
                    Assert.False(
                        property.Name is "sku" or "variantSku" or "costPrice",
                        $"forbidden merchant-only key '{property.Name}' leaked at path '{childPath}'");
                    AssertNoForbiddenKeys(property.Value, childPath);
                }

                break;
            case JsonValueKind.Array:
                var index = 0;
                foreach (var child in element.EnumerateArray())
                {
                    AssertNoForbiddenKeys(child, $"{path}[{index}]");
                    index++;
                }

                break;
        }
    }

    private async Task<T> WithDbAsync<T>(Func<CrmDbContext, Task<T>> read)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await read(db);
    }
}
