using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Merchant;

public sealed class GlobalStructuredProductTests
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    [PostgresFact]
    public async Task StructuredValues_CreatePatchClearAndValidateAgainstLeafContract()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 980001001);
        await TaxonomyTestSupport.EnsureSeededAsync(factory);
        var taxonomy = await FindLeafAsync(factory, requireStructured: true);
        var categoryId = await CreateMerchantCategoryAsync(merchant);
        var submitted = Values(taxonomy);
        var created = await merchant.Client.PostAsJsonAsync("/api/v1/merchant/products", ProductBody(categoryId, taxonomy.Leaf.Id, submitted));
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        using var createdJson = JsonDocument.Parse(await created.Content.ReadAsStringAsync());
        var productId = Guid.Parse(createdJson.RootElement.GetProperty("id").GetString()!);
        Assert.Equal(taxonomy.Leaf.PathFa, createdJson.RootElement.GetProperty("globalCategoryPathFa").GetString());
        Assert.True(createdJson.RootElement.GetProperty("hasStructuredValues").GetBoolean());
        var initial = await ReadValuesAsync(factory, merchant.TenantId, productId);
        Assert.Equal(submitted.Length, initial.Count);
        Assert.All(initial, row => Assert.Equal(merchant.TenantId, row.TenantId));
        Assert.Contains(initial, row => row.DataType == "select" && row.OptionCode == taxonomy.SelectOption);
        Assert.Contains(initial, row => row.DataType == "number" && row.NumberValue == 12m);
        Assert.Contains(initial, row => row.DataType == "boolean" && row.BooleanValue == true);
        Assert.Contains(initial, row => row.DataType == "text" && row.TextValue == "verified");

        var replacement = Values(taxonomy).Take(1).ToArray();
        var replaced = await merchant.Client.PatchAsJsonAsync($"/api/v1/merchant/products/{productId}", new { structuredAttributeValues = replacement });
        Assert.Equal(HttpStatusCode.OK, replaced.StatusCode);
        Assert.Single(await ReadValuesAsync(factory, merchant.TenantId, productId));
        var omitted = await merchant.Client.PatchAsJsonAsync($"/api/v1/merchant/products/{productId}", new { name = "Retained" });
        Assert.Equal(HttpStatusCode.OK, omitted.StatusCode);
        Assert.Single(await ReadValuesAsync(factory, merchant.TenantId, productId));
        var empty = await merchant.Client.PatchAsJsonAsync($"/api/v1/merchant/products/{productId}", new { structuredAttributeValues = Array.Empty<object>() });
        Assert.Equal(HttpStatusCode.OK, empty.StatusCode);
        Assert.Empty(await ReadValuesAsync(factory, merchant.TenantId, productId));

        await AssertProblemAsync(merchant.Client, HttpMethod.Post, "/api/v1/merchant/products", ProductBody(categoryId, taxonomy.Parent.Id, []), HttpStatusCode.UnprocessableEntity, "global_category_not_selectable");
        await AssertProblemAsync(merchant.Client, HttpMethod.Post, "/api/v1/merchant/products", ProductBody(categoryId, Guid.NewGuid(), []), HttpStatusCode.NotFound, "global_category_not_found");
        await AssertProblemAsync(merchant.Client, HttpMethod.Post, "/api/v1/merchant/products", ProductBody(categoryId, taxonomy.Leaf.Id, [new { attributeCode = taxonomy.Select.Code, optionCode = "not-real" }]), HttpStatusCode.UnprocessableEntity, "taxonomy_invalid_option_code");
        await AssertRequiredFailureAsync(merchant.Client, categoryId, taxonomy);
    }

    [PostgresFact]
    public async Task ForeignTenantCannotReadOrClearStructuredProductValues()
    {
        using var factory = new CrmApiFactory();
        var tenantA = await MerchantTestClient.CreateAsync(factory, 980001004);
        await TaxonomyTestSupport.EnsureSeededAsync(factory);
        var taxonomy = await FindLeafAsync(factory, requireStructured: true);
        var categoryId = await CreateMerchantCategoryAsync(tenantA);
        var values = Values(taxonomy);
        var created = await tenantA.Client.PostAsJsonAsync(
            "/api/v1/merchant/products",
            ProductBody(categoryId, taxonomy.Leaf.Id, values));
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var productId = (await created.Content.ReadFromJsonAsync<JsonElement>(_json))!.GetProperty("id").GetGuid();
        var before = await ReadUnscopedProductStateAsync(factory, productId);
        Assert.Equal(tenantA.TenantId, before.TenantId);
        Assert.Equal(taxonomy.Leaf.Id, before.GlobalCategoryId);
        Assert.Equal(values.Length, before.Values.Count);
        Assert.All(before.Values, row => Assert.Equal(tenantA.TenantId, row.TenantId));

        var tenantB = await MerchantTestClient.CreateAsync(factory, 980001005);
        var detail = await tenantB.Client.GetAsync($"/api/v1/merchant/products/{productId}");
        Assert.Equal(HttpStatusCode.NotFound, detail.StatusCode);
        Assert.Equal("product_not_found", await ProblemCodeAsync(detail));
        await AssertProductStateUnchangedAsync(factory, tenantA.TenantId, tenantB.TenantId, productId, before);

        var patch = await tenantB.Client.PatchAsJsonAsync(
            $"/api/v1/merchant/products/{productId}",
            new { structuredAttributeValues = Array.Empty<object>() });
        Assert.Equal(HttpStatusCode.NotFound, patch.StatusCode);
        Assert.Equal("product_not_found", await ProblemCodeAsync(patch));
        await AssertProductStateUnchangedAsync(factory, tenantA.TenantId, tenantB.TenantId, productId, before);
    }

    [PostgresFact]
    public async Task PresetAxesExposeLinkedLeafAndStrictBulkWriteStampsServerMetadata()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 980001002);
        await TaxonomyTestSupport.EnsureSeededAsync(factory);
        var taxonomy = await FindLeafAsync(factory, requireStructured: true, requireVariant: true);
        var categoryId = await CreateMerchantCategoryAsync(merchant);
        var created = await merchant.Client.PostAsJsonAsync("/api/v1/merchant/products", ProductBody(categoryId, taxonomy.Leaf.Id, Values(taxonomy)));
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var productId = (await created.Content.ReadFromJsonAsync<JsonElement>(_json))!.GetProperty("id").GetGuid();
        var axesResponse = await merchant.Client.GetAsync($"/api/v1/merchant/products/{productId}/variants/preset-axes");
        Assert.Equal(HttpStatusCode.OK, axesResponse.StatusCode);
        var axesJson = await axesResponse.Content.ReadFromJsonAsync<JsonElement>(_json);
        Assert.Contains(axesJson.GetProperty("axes").EnumerateArray(), axis => axis.GetProperty("attributeCode").GetString() == taxonomy.Variant.Code);
        var bulk = await merchant.Client.PostAsJsonAsync($"/api/v1/merchant/products/{productId}/variants/bulk", new { presetAxes = true, variants = new[] { new { options = new[] { new { attributeCode = taxonomy.Variant.Code, optionCode = taxonomy.VariantOption } } } } });
        Assert.Equal(HttpStatusCode.Created, bulk.StatusCode);
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var variant = await db.ProductVariants.AsNoTracking().Where(row => row.ProductId == productId).OrderBy(row => row.CreatedAt).FirstAsync();
        var option = await db.ProductVariantOptions.AsNoTracking().SingleAsync(row => row.ProductVariantId == variant.Id);
        Assert.Equal(taxonomy.Variant.Code, option.AttributeCode);
        Assert.Equal(taxonomy.VariantOption, option.OptionValueCode);
        Assert.Equal(taxonomy.Variant.UnitCode, option.UnitCode);
        var duplicate = await merchant.Client.PostAsJsonAsync($"/api/v1/merchant/products/{productId}/variants/bulk", new { presetAxes = true, variants = new[] { new { options = new[] { new { attributeCode = taxonomy.Variant.Code, optionCode = taxonomy.VariantOption }, new { attributeCode = taxonomy.Variant.Code, optionCode = taxonomy.VariantOption } } } } });
        Assert.Equal(HttpStatusCode.UnprocessableEntity, duplicate.StatusCode);
        Assert.Equal("variant_axis_duplicate", await ProblemCodeAsync(duplicate));
    }

    [PostgresFact]
    public async Task FreeformLegacyAndNoTaxonomyPresetAxesRemainCompatible()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 980001003);
        await TaxonomyTestSupport.EnsureSeededAsync(factory);
        var taxonomy = await FindLeafAsync(factory, requireStructured: false);
        var categoryId = await CreateMerchantCategoryAsync(merchant);
        var created = await merchant.Client.PostAsJsonAsync("/api/v1/merchant/products", ProductBody(categoryId, null, []));
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var productId = (await created.Content.ReadFromJsonAsync<JsonElement>(_json))!.GetProperty("id").GetGuid();
        foreach (var body in new object?[]
        {
            new { variants = new[] { new { options = new[] { new { name = "size", value = "M" } } } } },
            new { presetAxes = (bool?)null, variants = new[] { new { options = new[] { new { name = "material", value = "linen" } } } } },
            new { presetAxes = false, variants = new[] { new { options = new[] { new { name = "color", value = "navy" } } } } },
        })
        {
            var response = await merchant.Client.PostAsJsonAsync($"/api/v1/merchant/products/{productId}/variants/bulk", body);
            Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        }

        foreach (var body in new object?[]
        {
            new { label = "single omitted", options = new[] { new { name = "size", value = "L" } } },
            new { label = "single null", presetAxes = (bool?)null, options = new[] { new { name = "material", value = "cotton" } } },
        })
        {
            var response = await merchant.Client.PostAsJsonAsync($"/api/v1/merchant/products/{productId}/variants", body);
            Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        }
        var axes = await merchant.Client.GetFromJsonAsync<JsonElement>($"/api/v1/merchant/products/{productId}/variants/preset-axes", _json);
        Assert.Empty(axes.GetProperty("axes").EnumerateArray());
        // PR-1: a product created without globalCategoryId is linked to the allow-custom `other-products`
        // leaf, which exposes zero variant axes — a presetAxes option naming any attribute code is a
        // cross-leaf attribute (422 taxonomy_cross_leaf_attribute).
        await AssertProblemAsync(merchant.Client, HttpMethod.Post, $"/api/v1/merchant/products/{productId}/variants/bulk", new { presetAxes = true, variants = new[] { new { options = new[] { new { attributeCode = "not-a-variant-axis", optionCode = "x" } } } } }, HttpStatusCode.UnprocessableEntity, "taxonomy_cross_leaf_attribute");
    }

    private static async Task<TaxonomyFixture> FindLeafAsync(CrmApiFactory factory, bool requireStructured, bool requireVariant = false)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var leaves = await db.GlobalCategories.AsNoTracking().Where(c => c.Depth == 3).OrderBy(c => c.Slug).ToListAsync();
        foreach (var leaf in leaves)
        {
            var attrs = await db.GlobalCategoryAttributes.AsNoTracking().Where(a => a.CategoryId == leaf.Id).OrderBy(a => a.SortOrder).ToListAsync();
            var select = attrs.FirstOrDefault(a => a.DataType == "select" && (!requireStructured || a.IsRequired));
            var number = attrs.FirstOrDefault(a => a.DataType == "number");
            var boolean = attrs.FirstOrDefault(a => a.DataType == "boolean");
            var text = attrs.FirstOrDefault(a => a.DataType == "text");
            var variant = attrs.FirstOrDefault(a => a.IsVariant && a.DataType == "select");
            if ((requireStructured && (select is null || number is null || boolean is null || text is null)) || (requireVariant && variant is null))
            {
                continue;
            }
            var selectOption = select is null ? null : await db.GlobalAttributeOptions.AsNoTracking().Where(o => o.AttributeId == select.Id).OrderBy(o => o.SortOrder).Select(o => o.Code).FirstOrDefaultAsync();
            var variantOption = variant is null ? null : await db.GlobalAttributeOptions.AsNoTracking().Where(o => o.AttributeId == variant.Id).OrderBy(o => o.SortOrder).Select(o => o.Code).FirstOrDefaultAsync();
            if ((select is not null && selectOption is null) || (variant is not null && variantOption is null))
            {
                continue;
            }
            return new TaxonomyFixture(leaf, await db.GlobalCategories.AsNoTracking().SingleAsync(c => c.Id == leaf.ParentId), select!, selectOption!, number!, boolean!, text!, variant ?? select!, variantOption ?? selectOption!);
        }
        throw new InvalidOperationException("Seeded taxonomy has no leaf matching the required integration fixture shape.");
    }

    private static object[] Values(TaxonomyFixture t) => [new { attributeCode = t.Select.Code, optionCode = t.SelectOption }, new { attributeCode = t.Number.Code, numberValue = 12m }, new { attributeCode = t.Boolean.Code, booleanValue = true }, new { attributeCode = t.Text.Code, textValue = "verified" }];
    private static object ProductBody(Guid categoryId, Guid? globalCategoryId, object[] values) => new { categoryId, globalCategoryId, structuredAttributeValues = values, name = "Structured QA product", price = 1250m, stock = 8, isActive = true };

    private static async Task<Guid> CreateMerchantCategoryAsync(MerchantTestClient merchant)
    {
        var slug = $"qa-{Guid.NewGuid():N}"[..15];
        var response = await merchant.Client.PostAsJsonAsync("/api/v1/merchant/categories", new { name = slug, slug, isActive = true });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<JsonElement>(_json))!.GetProperty("id").GetGuid();
    }

    private static async Task<ProductState> ReadUnscopedProductStateAsync(CrmApiFactory factory, Guid productId)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var product = await db.Products.IgnoreQueryFilters().AsNoTracking().SingleAsync(row => row.Id == productId);
        var values = await db.ProductAttributeValues.IgnoreQueryFilters().AsNoTracking()
            .Where(row => row.ProductId == productId)
            .OrderBy(row => row.AttributeId)
            .Select(row => new AttributeValueState(
                row.Id,
                row.TenantId,
                row.ProductId,
                row.AttributeId,
                row.DataType,
                row.TextValue,
                row.NumberValue,
                row.BooleanValue,
                row.OptionCode))
            .ToListAsync();
        return new ProductState(product.TenantId, product.GlobalCategoryId, product.SpecificationsJson, values);
    }

    private static async Task AssertProductStateUnchangedAsync(
        CrmApiFactory factory,
        Guid tenantAId,
        Guid tenantBId,
        Guid productId,
        ProductState expected)
    {
        var actual = await ReadUnscopedProductStateAsync(factory, productId);
        Assert.Equal(expected.TenantId, actual.TenantId);
        Assert.Equal(tenantAId, actual.TenantId);
        Assert.Equal(expected.GlobalCategoryId, actual.GlobalCategoryId);
        Assert.Equal(expected.SpecificationsJson, actual.SpecificationsJson);
        Assert.Equal(expected.Values, actual.Values);
        Assert.All(actual.Values, row => Assert.Equal(tenantAId, row.TenantId));

        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantBId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        Assert.Empty(await db.Products.AsNoTracking().Where(row => row.Id == productId).ToListAsync());
        Assert.Empty(await db.ProductAttributeValues.AsNoTracking().Where(row => row.ProductId == productId).ToListAsync());
    }

    private static async Task<List<ProductAttributeValue>> ReadValuesAsync(CrmApiFactory factory, Guid tenantId, Guid productId)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        return await scope.ServiceProvider.GetRequiredService<CrmDbContext>().ProductAttributeValues.AsNoTracking().Where(v => v.ProductId == productId).ToListAsync();
    }

    private sealed record ProductState(
        Guid TenantId,
        Guid? GlobalCategoryId,
        string SpecificationsJson,
        IReadOnlyList<AttributeValueState> Values);

    private sealed record AttributeValueState(
        Guid Id,
        Guid TenantId,
        Guid ProductId,
        Guid AttributeId,
        string DataType,
        string? TextValue,
        decimal? NumberValue,
        bool? BooleanValue,
        string? OptionCode);

    private static async Task AssertRequiredFailureAsync(HttpClient client, Guid categoryId, TaxonomyFixture t)
    {
        var response = await client.PostAsJsonAsync("/api/v1/merchant/products", ProductBody(categoryId, t.Leaf.Id, []));
        Assert.Equal(HttpStatusCode.UnprocessableEntity, response.StatusCode);
        Assert.Equal("taxonomy_attribute_required", await ProblemCodeAsync(response));
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Contains(t.Select.Code, json.RootElement.GetProperty("details").GetProperty("missingAttributeCodes").EnumerateArray().Select(x => x.GetString()));
    }

    private static async Task AssertProblemAsync(HttpClient client, HttpMethod method, string uri, object body, HttpStatusCode status, string code)
    {
        using var request = new HttpRequestMessage(method, uri) { Content = JsonContent.Create(body, options: _json) };
        var response = await client.SendAsync(request);
        Assert.Equal(status, response.StatusCode);
        Assert.Equal(code, await ProblemCodeAsync(response));
    }

    private static async Task<string?> ProblemCodeAsync(HttpResponseMessage response)
    {
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return json.RootElement.GetProperty("code").GetString();
    }

    private sealed record TaxonomyFixture(GlobalCategory Leaf, GlobalCategory Parent, GlobalCategoryAttribute Select, string SelectOption, GlobalCategoryAttribute Number, GlobalCategoryAttribute Boolean, GlobalCategoryAttribute Text, GlobalCategoryAttribute Variant, string VariantOption);
}
