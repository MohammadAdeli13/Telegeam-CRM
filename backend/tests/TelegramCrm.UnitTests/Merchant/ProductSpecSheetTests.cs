using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Inventory;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.UnitTests.Merchant;

/// <summary>
/// v0.3.0-a1 §2.3–§2.5/§7.1 — the merchant-only spec sheet: <c>Sku</c> is trimmed and stored
/// uppercase and never silently blanked, <c>CostPrice</c> is a non-negative amount where <c>0</c> and
/// <c>null</c> are different answers, the specification sheet is trimmed and order-preserving with the
/// 30/64/512 caps and case-insensitive unique keys, and the PATCH matrix keeps, replaces or clears
/// each field exactly as documented.
/// </summary>
public sealed class ProductSpecSheetTests
{
    private static readonly Guid _tenantId = Guid.Parse("77777777-7777-7777-7777-777777777777");

    private static readonly CreateProductRequestValidator _createValidator = new();
    private static readonly UpdateProductRequestValidator _updateValidator = new();

    // -----------------------------------------------------------------------
    // Sku — trimmed, uppercased, never silently blank
    // -----------------------------------------------------------------------

    [Fact]
    public async Task Create_TrimsAndUppercasesTheSku()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        var categoryId = await SeedCategoryAsync(db);

        var created = await service.CreateAsync(new CreateProductRequest(
            "Phone", null, null, 100m, 5, null, CategoryId: categoryId, Sku: "  ab-12 x "));

        Assert.Equal("AB-12 X", created.Sku);
        Assert.Equal("AB-12 X", (await LoadStoredAsync(db, created.Id)).Sku);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    public void Create_WithABlankSku_IsAValidationFailure(string sku)
    {
        // A blank SKU must be a 400 on `sku`, never a silent null: the merchant typed something.
        var result = _createValidator.Validate(Request(sku: sku));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => string.Equals(failure.PropertyName, "Sku", StringComparison.Ordinal));
    }

    [Fact]
    public void Create_WithAnAbsentSku_IsAccepted()
    {
        var result = _createValidator.Validate(Request(sku: null));

        Assert.True(result.IsValid, Describe(result));
    }

    [Fact]
    public void Create_WithASixtyFiveCharacterSku_IsAValidationFailure()
    {
        var result = _createValidator.Validate(Request(sku: new string('a', 65)));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => string.Equals(failure.PropertyName, "Sku", StringComparison.Ordinal));
    }

    [Fact]
    public void Create_WithASixtyFourCharacterSku_SurroundedBySpaces_IsAccepted()
    {
        // The cap is measured after trimming, so padding must not push a legal value over the edge.
        var result = _createValidator.Validate(Request(sku: "  " + new string('a', 64) + "  "));

        Assert.True(result.IsValid, Describe(result));
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    public void Update_WithABlankSku_IsAValidationFailure(string sku)
    {
        var result = _updateValidator.Validate(Patch(sku: sku));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => string.Equals(failure.PropertyName, "Sku", StringComparison.Ordinal));
    }

    [Fact]
    public void Update_WithSkuAndClearSku_IsAValidationFailure()
    {
        var result = _updateValidator.Validate(Patch(sku: "abc", clearSku: true));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => string.Equals(failure.PropertyName, "Sku", StringComparison.Ordinal));
    }

    // -----------------------------------------------------------------------
    // CostPrice — >= 0, and 0 is not "unset"
    // -----------------------------------------------------------------------

    [Fact]
    public void Create_WithANegativeCostPrice_IsAValidationFailure()
    {
        var result = _createValidator.Validate(Request(costPrice: -0.01m));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => string.Equals(failure.PropertyName, "CostPrice", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Create_WithZeroCostPrice_StoresZero_WhichStaysDistinctFromUnset()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        var categoryId = await SeedCategoryAsync(db);

        var free = await service.CreateAsync(new CreateProductRequest(
            "Free sample", null, null, 100m, 5, null, CategoryId: categoryId, CostPrice: 0m));
        var unset = await service.CreateAsync(new CreateProductRequest(
            "Unrecorded", null, null, 100m, 5, null, CategoryId: categoryId, CostPrice: null));

        Assert.True(_createValidator.Validate(Request(costPrice: 0m)).IsValid);
        Assert.Equal(0m, free.CostPrice);
        Assert.Null(unset.CostPrice);
        Assert.Equal(0m, (await LoadStoredAsync(db, free.Id)).CostPrice);
        Assert.Null((await LoadStoredAsync(db, unset.Id)).CostPrice);
    }

    [Fact]
    public void Update_WithCostPriceAndClearCostPrice_IsAValidationFailure()
    {
        var result = _updateValidator.Validate(Patch(costPrice: 5m, clearCostPrice: true));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => string.Equals(failure.PropertyName, "CostPrice", StringComparison.Ordinal));
    }

    [Fact]
    public void Update_WithANegativeCostPrice_IsAValidationFailure()
    {
        var result = _updateValidator.Validate(Patch(costPrice: -1m));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => string.Equals(failure.PropertyName, "CostPrice", StringComparison.Ordinal));
    }

    // -----------------------------------------------------------------------
    // Specifications — trimming, order, caps, duplicate keys
    // -----------------------------------------------------------------------

    [Fact]
    public async Task Create_TrimsSpecificationRows_AndKeepsTheMerchantsOrder()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        var categoryId = await SeedCategoryAsync(db);

        var created = await service.CreateAsync(new CreateProductRequest(
            "Kettle",
            null,
            null,
            10m,
            1,
            null,
            CategoryId: categoryId,
            Specifications:
            [
                new(" Material ", " Steel "),
                new("Capacity", "1.7 L"),
                new("جنس", " چرم "),
            ]));

        Assert.Equal(
            ["Material", "Capacity", "جنس"],
            created.Specifications.Select(row => row.Key));
        Assert.Equal("Steel", created.Specifications[0].Value);
        Assert.Equal("چرم", created.Specifications[2].Value);

        // The stored document is canonical camelCase JSON, not the serializer default.
        var stored = await LoadStoredJsonAsync(db, created.Id);
        Assert.StartsWith("[{\"key\":\"Material\",\"value\":\"Steel\"}", stored, StringComparison.Ordinal);
        Assert.Equal(3, created.Specifications.Count);
    }

    [Fact]
    public void Create_WithThirtyOneRows_IsAValidationFailure()
    {
        var rows = Enumerable.Range(1, 31)
            .Select(index => new ProductSpecificationDto($"K{index}", $"V{index}"))
            .ToList();

        var result = _createValidator.Validate(Request(specifications: rows));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => string.Equals(failure.PropertyName, "Specifications", StringComparison.Ordinal));
    }

    [Fact]
    public void Create_WithThirtyRows_IsAccepted()
    {
        var rows = Enumerable.Range(1, ProductSpecifications.MaxRows)
            .Select(index => new ProductSpecificationDto($"K{index}", $"V{index}"))
            .ToList();

        var result = _createValidator.Validate(Request(specifications: rows));

        Assert.True(result.IsValid, Describe(result));
    }

    [Theory]
    [InlineData("Material", "material")]
    [InlineData(" Material ", "Material")]
    [InlineData("JENS", " jens ")]
    public void Create_WithADuplicateKeyThatOnlyDiffersByCaseOrSpace_IsAValidationFailure(
        string first,
        string second)
    {
        var result = _createValidator.Validate(Request(specifications:
        [
            new(first, "a"),
            new(second, "b"),
        ]));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => string.Equals(failure.PropertyName, "Specifications", StringComparison.Ordinal));
    }

    [Fact]
    public void Create_WithAKeyThatOnlyBecomesEqualAfterTrimming_IsAValidationFailure()
    {
        var result = _createValidator.Validate(Request(specifications:
        [
            new("  warranty ", "۱۲ ماه"),
            new("warranty", "۶ ماه"),
        ]));

        Assert.False(result.IsValid);
    }

    [Fact]
    public void Create_WithKeysThatStayDistinctAfterTrimming_IsAccepted()
    {
        var result = _createValidator.Validate(Request(specifications:
        [
            new("Warranty", "۱۲ ماه"),
            new("Size guide", "S / M / L"),
        ]));

        Assert.True(result.IsValid, Describe(result));
    }

    [Fact]
    public void Create_WithASixtyFiveCharacterKey_IsAValidationFailure()
    {
        var result = _createValidator.Validate(Request(specifications:
            [new(new string('k', ProductSpecifications.MaxKeyLength + 1), "v")]));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => failure.PropertyName.Contains("key", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public void Create_WithAFiveHundredThirteenCharacterValue_IsAValidationFailure()
    {
        var result = _createValidator.Validate(Request(specifications:
            [new("k", new string('v', ProductSpecifications.MaxValueLength + 1))]));

        Assert.False(result.IsValid);
        Assert.Contains(
            result.Errors,
            failure => failure.PropertyName.Contains("value", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public void Create_WithAKeyAndValueExactlyAtTheCaps_IsAccepted()
    {
        var result = _createValidator.Validate(Request(specifications:
            [new(new string('k', ProductSpecifications.MaxKeyLength), new string('v', ProductSpecifications.MaxValueLength))]));

        Assert.True(result.IsValid, Describe(result));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("{}")]
    [InlineData("[1,2]")]
    [InlineData("null")]
    [InlineData("not json")]
    public void Deserialize_ReturnsAnEmptySequence_ForAnythingThatIsNotASpecificationArray(string? json)
    {
        Assert.Empty(ProductSpecifications.Deserialize(json));
    }

    [Fact]
    public void Serialize_ReturnsAnEmptyArray_ForNoRows()
    {
        Assert.Equal("[]", ProductSpecifications.Serialize(null));
        Assert.Equal("[]", ProductSpecifications.Serialize([]));
    }

    [Fact]
    public void Serialize_AndDeserialize_RoundTripTrimmedRowsInOrder()
    {
        var json = ProductSpecifications.Serialize(
        [
            new(" Material ", " Steel "),
            new("جنس", " چرم "),
        ]);

        var rows = ProductSpecifications.Deserialize(json);

        Assert.Equal(2, rows.Count);
        Assert.Equal(new ProductSpecificationDto("Material", "Steel"), rows[0]);
        Assert.Equal(new ProductSpecificationDto("جنس", "چرم"), rows[1]);
    }

    // -----------------------------------------------------------------------
    // Typed definitions — choice rows carry values[], text rows carry a value
    // -----------------------------------------------------------------------

    [Fact]
    public async Task Create_WithAChoiceRow_RoundTripsValuesAndTheDisplayJoin()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        var categoryId = await SeedCategoryAsync(db,
        [
            new CategorySpecificationDefinitionDto("Color", "choice", ["قرمز", "آبی"]),
            new CategorySpecificationDefinitionDto("Material", "text", []),
        ]);

        var created = await service.CreateAsync(new CreateProductRequest(
            "Kettle",
            null,
            null,
            10m,
            1,
            null,
            CategoryId: categoryId,
            Specifications:
            [
                new(" Color ", string.Empty, [" آبی ", "قرمز"]),
                new("Material", " Steel "),
                new("   ", "ignored"),
            ]));

        Assert.Equal(["Color", "Material"], created.Specifications.Select(row => row.Key));
        Assert.Equal(["آبی", "قرمز"], created.Specifications[0].Values);
        Assert.Equal("آبی، قرمز", created.Specifications[0].Value);
        Assert.Null(created.Specifications[1].Values);

        var stored = await LoadStoredJsonAsync(db, created.Id);
        using (var document = JsonDocument.Parse(stored))
        {
            var row = document.RootElement[0];
            Assert.Equal("آبی، قرمز", row.GetProperty("value").GetString());
            Assert.Equal(["آبی", "قرمز"],
                row.GetProperty("values").EnumerateArray().Select(value => value.GetString()!).ToArray());
        }

        Assert.DoesNotContain("ignored", stored, StringComparison.Ordinal);
        Assert.Equal(["آبی", "قرمز"], ProductSpecifications.Deserialize(stored)[0].Values);
    }

    [Fact]
    public async Task Create_WithAnUnknownChoiceOption_IsRejectedWithoutWriting()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        var categoryId = await SeedCategoryAsync(db,
            [new CategorySpecificationDefinitionDto("Color", "choice", ["قرمز", "آبی"])]);

        var exception = await Assert.ThrowsAsync<DomainException>(() => service.CreateAsync(new CreateProductRequest(
            "Kettle",
            null,
            null,
            10m,
            1,
            null,
            CategoryId: categoryId,
            Specifications: [new("Color", string.Empty, ["سبز"])])));

        Assert.Equal("spec_option_invalid", exception.Code);
        Assert.Equal(0, await db.Products.CountAsync());
    }

    // -----------------------------------------------------------------------
    // PATCH matrix — absent keeps, [] clears, clearSku clears
    // -----------------------------------------------------------------------

    [Fact]
    public async Task Update_WithoutTheMerchantOnlyFields_KeepsEveryStoredValue()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        var categoryId = await SeedCategoryAsync(db);
        var created = await service.CreateAsync(new CreateProductRequest(
            "Phone",
            null,
            null,
            100m,
            5,
            null,
            CategoryId: categoryId,
            Sku: "KEEP-1",
            CostPrice: 80m,
            Specifications: [new("Material", "Steel")]));

        var patched = await service.UpdateAsync(created.Id, Patch(name: "Phone 2"));

        Assert.Equal("Phone 2", patched.Name);
        Assert.Equal("KEEP-1", patched.Sku);
        Assert.Equal(80m, patched.CostPrice);
        Assert.Single(patched.Specifications);
        Assert.Equal("Material", patched.Specifications[0].Key);
    }

    [Fact]
    public async Task Update_WithAnEmptySpecificationsArray_ClearsTheSheet()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        var categoryId = await SeedCategoryAsync(db);
        var created = await service.CreateAsync(new CreateProductRequest(
            "Phone",
            null,
            null,
            100m,
            5,
            null,
            CategoryId: categoryId,
            Specifications: [new("Material", "Steel")]));

        var patched = await service.UpdateAsync(created.Id, Patch(specifications: []));

        Assert.Empty(patched.Specifications);
        Assert.Equal("[]", await LoadStoredJsonAsync(db, created.Id));
    }

    [Fact]
    public async Task Update_WithASpecificationList_ReplacesTheWholeSheet()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        var categoryId = await SeedCategoryAsync(db);
        var created = await service.CreateAsync(new CreateProductRequest(
            "Phone",
            null,
            null,
            100m,
            5,
            null,
            CategoryId: categoryId,
            Specifications: [new("Material", "Steel"), new("Color", "Black")]));

        var patched = await service.UpdateAsync(
            created.Id,
            Patch(specifications: [new(" Only ", " One ")]));

        Assert.Single(patched.Specifications);
        Assert.Equal(new ProductSpecificationDto("Only", "One"), patched.Specifications[0]);
    }

    [Fact]
    public async Task Update_ClearSkuAndClearCostPrice_SetThemToNull()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        var categoryId = await SeedCategoryAsync(db);
        var created = await service.CreateAsync(new CreateProductRequest(
            "Phone",
            null,
            null,
            100m,
            5,
            null,
            CategoryId: categoryId,
            Sku: "CLEAR-1",
            CostPrice: 80m));

        var patched = await service.UpdateAsync(created.Id, Patch(clearSku: true, clearCostPrice: true));

        Assert.Null(patched.Sku);
        Assert.Null(patched.CostPrice);

        var stored = await LoadStoredAsync(db, created.Id);
        Assert.Null(stored.Sku);
        Assert.Null(stored.CostPrice);
    }

    [Fact]
    public async Task Update_WithANewSku_NormalisesItBeforeComparingAndStoring()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        var categoryId = await SeedCategoryAsync(db);
        var created = await service.CreateAsync(new CreateProductRequest(
            "Phone", null, null, 100m, 5, null, CategoryId: categoryId, Sku: "ABC-1"));

        // The same SKU, differently cased and padded, is not a new value.
        var patched = await service.UpdateAsync(created.Id, Patch(sku: " abc-1 "));

        Assert.Equal("ABC-1", patched.Sku);

        var renamed = await service.UpdateAsync(created.Id, Patch(sku: "abc-2"));
        Assert.Equal("ABC-2", renamed.Sku);
    }

    private static CreateProductRequest Request(
        string? sku = null,
        decimal? costPrice = null,
        IReadOnlyList<ProductSpecificationDto>? specifications = null) =>
        new(
            CategoryId: Guid.Parse("88888888-8888-8888-8888-888888888888"),
            Name: "Phone",
            NameEn: null,
            Description: null,
            Price: 100m,
            Stock: 5,
            IsActive: null,
            Sku: sku,
            CostPrice: costPrice,
            Specifications: specifications);

    private static UpdateProductRequest Patch(
        string? name = null,
        string? sku = null,
        bool? clearSku = null,
        decimal? costPrice = null,
        bool? clearCostPrice = null,
        IReadOnlyList<ProductSpecificationDto>? specifications = null) =>
        new(
            CategoryId: null,
            Name: name,
            NameEn: null,
            Description: null,
            Price: null,
            CompareAtPrice: null,
            ClearCompareAtPrice: null,
            IsActive: null,
            Sku: sku,
            CostPrice: costPrice,
            Specifications: specifications,
            ClearSku: clearSku,
            ClearCostPrice: clearCostPrice);

    private static string Describe(FluentValidation.Results.ValidationResult result) =>
        string.Join(" | ", result.Errors.Select(failure => $"{failure.PropertyName}: {failure.ErrorMessage}"));

    private static (CrmDbContext Db, TenantContext TenantContext) CreateContext()
    {
        var tenantContext = new TenantContext();
        tenantContext.SetTenant(_tenantId);

        var options = new DbContextOptionsBuilder<CrmDbContext>()
            .UseInMemoryDatabase($"product-spec-sheet-{Guid.NewGuid()}")
            .AddInterceptors(new TenantGuardInterceptor(tenantContext))
            .Options;

        return (new CrmDbContext(options, tenantContext), tenantContext);
    }

    private static ProductService CreateService(CrmDbContext db, TenantContext tenantContext) =>
        new(
            db,
            tenantContext,
            new SystemClock(),
            new StubFileStorage(),
            new MiniAppLinkBuilder("jarasapp_bot", "shop", NullLogger<MiniAppLinkBuilder>.Instance),
            new StockLifecycleService(db, new SystemClock(), NullLogger<StockLifecycleService>.Instance));

    private static async Task<Guid> SeedCategoryAsync(
        CrmDbContext db,
        IReadOnlyList<CategorySpecificationDefinitionDto>? template = null)
    {
        var category = new Category
        {
            TenantId = _tenantId,
            Name = "Electronics",
            Slug = $"electronics-{Guid.NewGuid():N}",
            SpecificationTemplateJson = template is null ? "[]" : CategorySpecificationTemplate.Serialize(template),
            CreatedAt = DateTimeOffset.UtcNow,
            UpdatedAt = DateTimeOffset.UtcNow,
        };

        db.Categories.Add(category);

        // v0.11.0 §3.2: a product created without `globalCategoryId` defaults to the locked
        // `other-products` leaf, so every product-create fixture needs the row the seed ships.
        if (!await db.GlobalCategories.AnyAsync(c => c.Slug == "other-products"))
        {
            db.GlobalCategories.Add(new GlobalCategory
            {
                Id = Guid.Parse("8c1f68e1-fd54-5dcc-aaf8-285e0a953af8"),
                Slug = "other-products",
                TitleFa = "سایر کالاها",
                PathFa = "سایر کالاها",
                Depth = 1,
                SortOrder = 0,
                AllowCustomAttributes = true,
            });
        }

        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        return category.Id;
    }

    private static async Task<Product> LoadStoredAsync(CrmDbContext db, Guid id)
    {
        db.ChangeTracker.Clear();
        return await db.Products.SingleAsync(p => p.Id == id);
    }

    private static async Task<string> LoadStoredJsonAsync(CrmDbContext db, Guid id)
    {
        db.ChangeTracker.Clear();
        return await db.Products
            .Where(p => p.Id == id)
            .Select(p => p.SpecificationsJson)
            .SingleAsync();
    }

    private sealed class StubFileStorage : IFileStorageService
    {
        public Task<string> SaveAsync(
            Guid tenantId,
            string entity,
            Guid entityId,
            string fileName,
            Stream content,
            CancellationToken cancellationToken = default) =>
            Task.FromResult($"{tenantId}/{entity}/{entityId}/{fileName}");

        public Task DeleteAsync(Guid tenantId, string storagePath, CancellationToken cancellationToken = default) =>
            Task.CompletedTask;

        public Task<Stream?> OpenReadAsync(Guid tenantId, string storagePath, CancellationToken cancellationToken = default) =>
            Task.FromResult<Stream?>(null);

        public string GetPublicUrl(string storagePath) => $"/files/{storagePath}";
    }
}
