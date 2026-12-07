using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.UnitTests.Merchant;

public sealed class CategorySpecificationTemplateTests
{
    public static TheoryData<string[], string> InvalidTemplates => new()
    {
        { [" "], "specificationTemplate[0]" },
        { [null!], "specificationTemplate[0]" },
        { [new string('x', 65)], "specificationTemplate[0]" },
        { [" Color ", "color"], "specificationTemplate" },
        { Enumerable.Range(0, 31).Select(i => $"Key {i}").ToArray(), "specificationTemplate" },
    };

    [Theory]
    [MemberData(nameof(InvalidTemplates))]
    public void InvalidTemplate_ValidatorAndServiceAgreeOnPaths(string[] keys, string field)
    {
        var create = new CreateCategoryRequestValidator().Validate(
            new CreateCategoryRequest("Name", null, "name", null, null, SpecificationTemplate: keys));
        var update = new UpdateCategoryRequestValidator().Validate(
            new UpdateCategoryRequest(null, null, null, null, null, SpecificationTemplate: keys));
        Assert.Contains(create.Errors, e => e.PropertyName == field && e.ErrorCode == CategorySpecificationTemplate.InvalidCode);
        Assert.Contains(update.Errors, e => e.PropertyName == field && e.ErrorCode == CategorySpecificationTemplate.InvalidCode);
        var exception = Assert.Throws<DomainException>(() => CategorySpecificationTemplate.Serialize(keys));
        Assert.Equal(CategorySpecificationTemplate.InvalidCode, exception.Code);
        Assert.Contains(field, Assert.IsType<Dictionary<string, string[]>>(exception.Details["errors"]).Keys);
    }

    [Fact]
    public void Serialization_PreservesOrderUnicodeAndEscapedText_AtLimits()
    {
        var keys = Enumerable.Range(0, 28).Select(i => $"Key {i}")
            .Concat([new string('x', 64), "  رنگ <\"a\">  "]).ToArray();
        var json = CategorySpecificationTemplate.Serialize(keys);
        Assert.Equal(keys.Select(k => k.Trim()), CategorySpecificationTemplate.Deserialize(json));
        Assert.Equal("[]", CategorySpecificationTemplate.Serialize(null));
        Assert.Empty(CategorySpecificationTemplate.Deserialize("null"));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("not json")]
    [InlineData("{}")]
    [InlineData("[1]")]
    [InlineData("[null]")]
    [InlineData("[\"Color\",\" color \"]")]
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
            SpecificationsJson = "[{\"key\":\"Custom\",\"value\":\"Retained\"}]"
        };
        db.Products.Add(product);
        await db.SaveChangesAsync();
        var original = product.SpecificationsJson;
        var replace = await service.UpdateAsync(created.Id,
            new UpdateCategoryRequest(null, null, null, null, null, SpecificationTemplate: [" Size ", "رنگ"]));
        Assert.Equal(new List<string> { "Size", "رنگ" }, replace.SpecificationTemplate);
        var absent = await service.UpdateAsync(created.Id, new UpdateCategoryRequest("Rename", null, null, null, null));
        Assert.Equal(replace.SpecificationTemplate, absent.SpecificationTemplate);
        Assert.Equal(replace.SpecificationTemplate, (await service.ListAsync(null, null, null)).Items.Single().SpecificationTemplate);
        Assert.Equal(replace.SpecificationTemplate, (await service.GetAsync(created.Id)).SpecificationTemplate);
        var clear = await service.UpdateAsync(created.Id,
            new UpdateCategoryRequest(null, null, null, null, null, SpecificationTemplate: []));
        Assert.Empty(clear.SpecificationTemplate);
        Assert.Equal(original, (await db.Products.SingleAsync()).SpecificationsJson);
    }
}
