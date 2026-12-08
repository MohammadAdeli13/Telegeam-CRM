using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.UnitTests.Merchant;

public sealed class CategorySpecificationTemplateTests
{
    [Fact]
    public void InvalidDefinitions_ValidatorAndServiceAgreeOnPaths()
    {
        var cases = new (IReadOnlyList<CategorySpecificationDefinitionDto> Definitions, string Field)[]
        {
            ([new(" ", "text", [])], "specificationTemplate[0].key"),
            ([new(null!, "text", [])], "specificationTemplate[0].key"),
            ([new(new string('x', 65), "text", [])], "specificationTemplate[0].key"),
            ([new(" Color ", "text", []), new("color", "text", [])], "specificationTemplate"),
            (Enumerable.Range(0, 31).Select(i => new CategorySpecificationDefinitionDto($"Key {i}", "text", [])).ToArray(),
                "specificationTemplate"),
            ([new("Color", "color", [])], "specificationTemplate[0].type"),
            ([new("Color", "choice", [])], "specificationTemplate[0].options"),
            ([new("Color", "choice", Enumerable.Range(0, 21).Select(i => $"Option {i}").ToArray())],
                "specificationTemplate[0].options"),
            ([new("Color", "choice", ["Red", " red "])], "specificationTemplate[0].options"),
            ([new("Color", "text", ["Red"])], "specificationTemplate[0].options"),
        };

        foreach (var (definitions, field) in cases)
        {
            var create = new CreateCategoryRequestValidator().Validate(
                new CreateCategoryRequest("Name", null, "name", null, null, SpecificationTemplate: definitions));
            var update = new UpdateCategoryRequestValidator().Validate(
                new UpdateCategoryRequest(null, null, null, null, null, SpecificationTemplate: definitions));
            Assert.Contains(create.Errors, e => e.PropertyName == field && e.ErrorCode == CategorySpecificationTemplate.InvalidCode);
            Assert.Contains(update.Errors, e => e.PropertyName == field && e.ErrorCode == CategorySpecificationTemplate.InvalidCode);
            var exception = Assert.Throws<DomainException>(() => CategorySpecificationTemplate.Serialize(definitions));
            Assert.Equal(CategorySpecificationTemplate.InvalidCode, exception.Code);
            Assert.Contains(field, Assert.IsType<Dictionary<string, string[]>>(exception.Details["errors"]).Keys);
        }
    }

    [Fact]
    public void Serialization_PreservesOrderUnicodeAndEscapedText_AtLimits()
    {
        var definitions = Enumerable.Range(0, 28)
            .Select(i => new CategorySpecificationDefinitionDto($"Key {i}", "text", []))
            .Concat(
            [
                new(new string('x', 64), "text", []),
                new("  رنگ <\"a\">  ", "choice", ["  قرمز ", "آبی"]),
            ])
            .ToArray();

        var json = CategorySpecificationTemplate.Serialize(definitions);
        var roundTripped = CategorySpecificationTemplate.Deserialize(json);

        Assert.Equal(definitions.Select(d => d.Key.Trim()), roundTripped.Select(d => d.Key));
        Assert.Equal("choice", roundTripped[^1].Type);
        Assert.Equal(["قرمز", "آبی"], roundTripped[^1].Options);
        Assert.Equal("[]", CategorySpecificationTemplate.Serialize(null));
        Assert.Empty(CategorySpecificationTemplate.Deserialize("null"));
    }

    [Fact]
    public void LegacyStringArray_DeserialisesAsTextDefinitionsWithoutOptions()
    {
        var definitions = CategorySpecificationTemplate.Deserialize("[\" Size \",\"رنگ\"]");

        Assert.Equal(2, definitions.Count);
        Assert.All(definitions, definition =>
        {
            Assert.Equal("text", definition.Type);
            Assert.Empty(definition.Options);
        });
        Assert.Equal(["Size", "رنگ"], definitions.Select(d => d.Key));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("not json")]
    [InlineData("{}")]
    [InlineData("[1]")]
    [InlineData("[null]")]
    [InlineData("[\"Color\",\" color \"]")]
    [InlineData("[{\"key\":\"Color\",\"type\":\"bogus\",\"options\":[]}]")]
    [InlineData("[{\"key\":\"Color\",\"type\":\"choice\",\"options\":[]}]")]
    public void CorruptStoredTemplate_ReadsAsEmpty(string? json) =>
        Assert.Empty(CategorySpecificationTemplate.Deserialize(json));

    [Fact]
    public async Task Crud_AbsentKeepsEmptyClearsReplaceTrims_AndNeverMutatesProductValues()
    {
        var tenant = new TenantContext();
        tenant.SetTenant(Guid.NewGuid());
        await using var db = new CrmDbContext(new DbContextOptionsBuilder<CrmDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString()).Options, tenant);
        var service = new CategoryService(db, tenant, new SystemClock());
        var created = await service.CreateAsync(new CreateCategoryRequest("Name", null, "name", null, null));
        Assert.Empty(created.SpecificationTemplate);
        var product = new Product
        {
            TenantId = tenant.TenantId!.Value,
            CategoryId = created.Id,
            Name = "Custom",
            SpecificationsJson = "[{\"key\":\"Custom\",\"value\":\"Retained\"}]",
        };
        db.Products.Add(product);
        await db.SaveChangesAsync();
        var original = product.SpecificationsJson;
        var template = new List<CategorySpecificationDefinitionDto>
        {
            new(" Size ", "text", []),
            new("رنگ", "choice", [" قرمز ", "آبی"]),
        };
        var replace = await service.UpdateAsync(created.Id,
            new UpdateCategoryRequest(null, null, null, null, null, SpecificationTemplate: template));
        Assert.Equal(["Size", "رنگ"], replace.SpecificationTemplate.Select(d => d.Key));
        Assert.Equal(["قرمز", "آبی"], replace.SpecificationTemplate[1].Options);
        var absent = await service.UpdateAsync(created.Id, new UpdateCategoryRequest("Rename", null, null, null, null));
        Assert.Equal(Snapshot(replace.SpecificationTemplate), Snapshot(absent.SpecificationTemplate));
        Assert.Equal(Snapshot(replace.SpecificationTemplate),
            Snapshot((await service.ListAsync(null, null, null)).Items.Single().SpecificationTemplate));
        Assert.Equal(Snapshot(replace.SpecificationTemplate), Snapshot((await service.GetAsync(created.Id)).SpecificationTemplate));
        var clear = await service.UpdateAsync(created.Id,
            new UpdateCategoryRequest(null, null, null, null, null, SpecificationTemplate: []));
        Assert.Empty(clear.SpecificationTemplate);
        Assert.Equal(original, (await db.Products.SingleAsync()).SpecificationsJson);
    }

    [Fact]
    public async Task EffectiveTemplate_IsRootToParentToOwn_AndAChildOverrideKeepsTheAncestorPosition()
    {
        var tenant = new TenantContext();
        tenant.SetTenant(Guid.NewGuid());
        await using var db = new CrmDbContext(new DbContextOptionsBuilder<CrmDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString()).Options, tenant);
        var service = new CategoryService(db, tenant, new SystemClock());

        var root = await service.CreateAsync(new CreateCategoryRequest("Root", null, "root", null, null,
            SpecificationTemplate:
            [
                new("Color", "choice", ["Red", "Blue"]),
                new("Size", "text", []),
            ]));
        var child = await service.CreateAsync(new CreateCategoryRequest("Child", null, "child", null, null, root.Id,
            SpecificationTemplate:
            [
                new("Size", "choice", ["S", "M"]),
                new("Material", "text", []),
            ]));
        var grandchild = await service.CreateAsync(new CreateCategoryRequest("Leaf", null, "leaf", null, null, child.Id));

        Assert.Equal(["Color", "Size"], root.EffectiveSpecificationTemplate.Select(d => d.Key));
        Assert.Equal(["Color", "Size", "Material"], grandchild.EffectiveSpecificationTemplate.Select(d => d.Key));

        var inheritedSize = grandchild.EffectiveSpecificationTemplate[1];
        Assert.Equal("Size", inheritedSize.Key);
        Assert.Equal("choice", inheritedSize.Type);
        Assert.Equal(["S", "M"], inheritedSize.Options);
        Assert.Equal(["Size", "Material"], child.SpecificationTemplate.Select(d => d.Key));
    }

    /// <summary>Record equality compares the <c>Options</c> list by reference, so compare a stable snapshot.</summary>
    private static string Snapshot(IReadOnlyList<CategorySpecificationDefinitionDto> definitions) =>
        string.Join("|", definitions.Select(definition =>
            $"{definition.Key}:{definition.Type}:{string.Join(",", definition.Options)}"));
}
