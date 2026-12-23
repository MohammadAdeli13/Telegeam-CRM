using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Application.Taxonomy;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.UnitTests.Taxonomy;

/// <summary>
/// Focused unit tests for the v0.10.0 Chunk B building blocks (the full PG16 T1-T8 matrix lives in
/// Chunk C). These lock the deterministic error codes and the dataset ETag formula.
/// </summary>
public sealed class ProductAttributeValueServiceTests
{
    private static readonly Guid _tenantId = Guid.Parse("77777777-7777-7777-7777-777777777777");

    private static async Task<(CrmDbContext Db, ProductAttributeValueService Service, LeafFixture Fixture)> CreateAsync()
    {
        var tenantContext = new TenantContext();
        tenantContext.SetTenant(_tenantId);
        var options = new DbContextOptionsBuilder<CrmDbContext>()
            .UseInMemoryDatabase($"taxonomy-structured-values-{Guid.NewGuid()}")
            .AddInterceptors(new TenantGuardInterceptor(tenantContext))
            .Options;
        var db = new CrmDbContext(options, tenantContext);

        var leaf = new GlobalCategory
        {
            Id = Guid.NewGuid(),
            Slug = "leaf-1",
            TitleFa = "برگ",
            PathFa = "ریشه / میانی / برگ",
            Depth = 3,
            SortOrder = 1,
        };
        var parent = new GlobalCategory
        {
            Id = Guid.NewGuid(),
            Slug = "mid-1",
            TitleFa = "میانی",
            PathFa = "ریشه / میانی",
            Depth = 2,
            SortOrder = 1,
        };

        var material = new GlobalCategoryAttribute
        {
            Id = Guid.NewGuid(),
            CategoryId = leaf.Id,
            Code = "material",
            TitleFa = "جنس",
            GroupFa = "عمومی",
            DataType = "select",
            IsRequired = true,
            IsVariant = true,
            SortOrder = 1,
        };
        var weight = new GlobalCategoryAttribute
        {
            Id = Guid.NewGuid(),
            CategoryId = leaf.Id,
            Code = "weight",
            TitleFa = "وزن",
            GroupFa = "ابعاد",
            DataType = "number",
            UnitCode = "kg",
            SortOrder = 2,
        };
        var note = new GlobalCategoryAttribute
        {
            Id = Guid.NewGuid(),
            CategoryId = leaf.Id,
            Code = "note",
            TitleFa = "توضیح",
            GroupFa = "عمومی",
            DataType = "text",
            SortOrder = 3,
        };
        var cotton = new GlobalAttributeOption
        {
            Id = Guid.NewGuid(),
            AttributeId = material.Id,
            Code = "cotton",
            LabelFa = "پنبه",
            SortOrder = 1,
        };
        var kg = new GlobalUnit
        {
            Id = Guid.NewGuid(),
            Code = "kg",
            TitleFa = "کیلوگرم",
            Symbol = "kg",
        };

        db.GlobalCategories.AddRange(parent, leaf);
        db.GlobalCategoryAttributes.AddRange(material, weight, note);
        db.GlobalAttributeOptions.Add(cotton);
        db.GlobalUnits.Add(kg);
        await db.SaveChangesAsync();

        return (db, new ProductAttributeValueService(db), new LeafFixture(
            leaf.Id, parent.Id, material.Code, weight.Code, note.Code, cotton.Code));
    }

    [Fact]
    public async Task ResolveLeaf_Unknown_ThrowsGlobalCategoryNotFound()
    {
        var (db, service, _) = await CreateAsync();
        await using var _ = db;

        var exception = await Assert.ThrowsAsync<NotFoundException>(
            () => service.ResolveLeafAsync(Guid.NewGuid()));

        Assert.Equal("global_category_not_found", exception.Code);
    }

    [Fact]
    public async Task ResolveLeaf_DepthTwoNode_ThrowsGlobalCategoryNotSelectable()
    {
        var (db, service, fixture) = await CreateAsync();
        await using var _ = db;

        var exception = await Assert.ThrowsAsync<DomainException>(
            () => service.ResolveLeafAsync(fixture.ParentCategoryId));

        Assert.Equal("global_category_not_selectable", exception.Code);
    }

    [Fact]
    public async Task ValidInputs_ProduceTypedRows()
    {
        var (db, service, fixture) = await CreateAsync();
        await using var _ = db;

        var rows = await service.BuildValidatedValuesAsync(
            _tenantId,
            Guid.NewGuid(),
            fixture.LeafId,
            [
                new StructuredAttributeValueInputDto(fixture.MaterialCode, OptionCode: fixture.CottonOptionCode),
                new StructuredAttributeValueInputDto(fixture.WeightCode, NumberValue: 1.5m),
                new StructuredAttributeValueInputDto(fixture.NoteCode, TextValue: " handmade "),
            ]);

        Assert.Equal(3, rows.Count);
        Assert.Equal("cotton", rows.Single(r => r.DataType == "select").OptionCode);
        Assert.Equal(1.5m, rows.Single(r => r.DataType == "number").NumberValue);
        Assert.Equal("handmade", rows.Single(r => r.DataType == "text").TextValue);
    }

    [Fact]
    public async Task InvalidOptionCode_ThrowsTaxonomyInvalidOptionCode()
    {
        var (db, service, fixture) = await CreateAsync();
        await using var _ = db;

        var exception = await Assert.ThrowsAsync<DomainException>(() => service.BuildValidatedValuesAsync(
            _tenantId,
            Guid.NewGuid(),
            fixture.LeafId,
            [
                new StructuredAttributeValueInputDto(fixture.MaterialCode, OptionCode: "wool"),
                new StructuredAttributeValueInputDto(fixture.WeightCode, NumberValue: 2m),
            ]));

        Assert.Equal("taxonomy_invalid_option_code", exception.Code);
    }

    [Fact]
    public async Task NumericAttributeWithoutResolvableUnit_ThrowsTaxonomyUnitMissing()
    {
        var (db, service, fixture) = await CreateAsync();
        await using var _ = db;
        var numeric = await db.GlobalCategoryAttributes.SingleAsync(a => a.Code == fixture.WeightCode);
        numeric.UnitCode = null;
        await db.SaveChangesAsync();

        var exception = await Assert.ThrowsAsync<DomainException>(() => service.BuildValidatedValuesAsync(
            _tenantId,
            Guid.NewGuid(),
            fixture.LeafId,
            new[]
            {
                new StructuredAttributeValueInputDto(fixture.MaterialCode, OptionCode: fixture.CottonOptionCode),
                new StructuredAttributeValueInputDto(fixture.WeightCode, NumberValue: 2m),
            }));

        Assert.Equal("taxonomy_unit_missing", exception.Code);
    }

    [Fact]
    public async Task MissingRequiredAttribute_ThrowsWithMissingCodesInDetails()
    {
        var (db, service, fixture) = await CreateAsync();
        await using var _ = db;

        var exception = await Assert.ThrowsAsync<DomainException>(() => service.BuildValidatedValuesAsync(
            _tenantId,
            Guid.NewGuid(),
            fixture.LeafId,
            [new StructuredAttributeValueInputDto(fixture.WeightCode, NumberValue: 2m)]));

        Assert.Equal("taxonomy_attribute_required", exception.Code);
        var missing = Assert.IsType<List<string>>(exception.Details!["missingAttributeCodes"]);
        Assert.Contains(fixture.MaterialCode, missing);
    }

    [Fact]
    public async Task WrongDataTypeForTextAttribute_ThrowsTaxonomyWrongDataType()
    {
        var (db, service, fixture) = await CreateAsync();
        await using var _ = db;

        var exception = await Assert.ThrowsAsync<DomainException>(() => service.BuildValidatedValuesAsync(
            _tenantId,
            Guid.NewGuid(),
            fixture.LeafId,
            [
                new StructuredAttributeValueInputDto(fixture.MaterialCode, OptionCode: fixture.CottonOptionCode),
                new StructuredAttributeValueInputDto(fixture.NoteCode, NumberValue: 5m),
            ]));

        Assert.Equal("taxonomy_wrong_data_type", exception.Code);
    }

    [Fact]
    public async Task DuplicateAttributeCode_ThrowsProductAttributeValueConflict()
    {
        var (db, service, fixture) = await CreateAsync();
        await using var _ = db;

        var exception = await Assert.ThrowsAsync<DomainException>(() => service.BuildValidatedValuesAsync(
            _tenantId,
            Guid.NewGuid(),
            fixture.LeafId,
            [
                new StructuredAttributeValueInputDto(fixture.MaterialCode, OptionCode: fixture.CottonOptionCode),
                new StructuredAttributeValueInputDto(fixture.MaterialCode, OptionCode: fixture.CottonOptionCode),
            ]));

        Assert.Equal("product_attribute_value_conflict", exception.Code);
    }

    [Fact]
    public void Etag_HasDatasetVersionPrefixAndIsDeterministic()
    {
        var first = TaxonomyDatasetIdentityCalculator.ComputeETag("4.0.4", "aaaa", "bbbb");
        var second = TaxonomyDatasetIdentityCalculator.ComputeETag("4.0.4", "aaaa", "bbbb");
        var different = TaxonomyDatasetIdentityCalculator.ComputeETag("4.0.4", "aaaa", "cccc");

        Assert.Equal(first, second);
        Assert.NotEqual(first, different);
        Assert.StartsWith("\"4.0.4-", first, StringComparison.Ordinal);
        Assert.EndsWith("\"", first, StringComparison.Ordinal);
        Assert.Equal(24, first.Length);
    }

    public sealed record LeafFixture(
        Guid LeafId,
        Guid ParentCategoryId,
        string MaterialCode,
        string WeightCode,
        string NoteCode,
        string CottonOptionCode);
}
