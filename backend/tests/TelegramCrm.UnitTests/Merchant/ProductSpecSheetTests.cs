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
/// <c>null</c> are different answers, and the v0.11.0 §3.3 custom specification rows are trimmed,
/// order-preserving and replaced/cleared with the PATCH matrix.
/// </summary>
public sealed class ProductSpecSheetTests
{
    private static readonly Guid _tenantId = Guid.Parse("77777777-7777-7777-7777-777777777777");
    private static readonly Guid _otherProductsId = Guid.Parse("8c1f68e1-fd54-5dcc-aaf8-285e0a953af8");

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
        await SeedGlobalCategoryAsync(db);

        var created = await service.CreateAsync(new CreateProductRequest(
            "Phone", null, null, 100m, 5, null, Sku: "  ab-12 x ", GlobalCategoryId: _otherProductsId));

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
        await SeedGlobalCategoryAsync(db);

        var free = await service.CreateAsync(new CreateProductRequest(
            "Free sample", null, null, 100m, 5, null,
            CostPrice: 0m, GlobalCategoryId: _otherProductsId));
        var unset = await service.CreateAsync(new CreateProductRequest(
            "Unrecorded", null, null, 100m, 5, null,
            CostPrice: null, GlobalCategoryId: _otherProductsId));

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
    // Custom specifications — trimming, order, caps, duplicate titles
    // -----------------------------------------------------------------------

    [Fact]
    public async Task Create_TrimsCustomSpecificationRows_AndKeepsTheMerchantsOrder()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        await SeedGlobalCategoryAsync(db);

        var created = await service.CreateAsync(new CreateProductRequest(
            "Kettle",
            null,
            null,
            10m,
            1,
            null,
            GlobalCategoryId: _otherProductsId,
            CustomSpecifications:
            [
                new(" Material ", " Steel "),
                new("Capacity", "1.7 L"),
                new("جنس", " چرم "),
            ]));

        var createdRows = Assert.IsAssignableFrom<IReadOnlyList<ProductCustomSpecificationRowDto>>(
            created.CustomSpecifications);
        Assert.Equal(
            ["Material", "Capacity", "جنس"],
            createdRows.Select(row => row.Title));
        Assert.Equal("Steel", createdRows[0].Value);
        Assert.Equal("چرم", createdRows[2].Value);
        Assert.Equal([0, 1, 2], createdRows.Select(row => row.Position));
    }

    [Fact]
    public async Task Create_WithTwentyOneRows_IsRejectedWithoutWriting()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        await SeedGlobalCategoryAsync(db);

        var rows = Enumerable.Range(1, ProductCustomSpecificationService.MaxRows + 1)
            .Select(index => new ProductCustomSpecificationDto($"T{index}", $"V{index}"))
            .ToList();

        var exception = await Assert.ThrowsAsync<DomainException>(() => service.CreateAsync(
            new CreateProductRequest(
                "Kettle", null, null, 10m, 1, null,
                GlobalCategoryId: _otherProductsId,
                CustomSpecifications: rows)));

        Assert.Equal("custom_specs_too_many", exception.Code);
        Assert.Empty(await db.Products.ToListAsync());
    }

    [Theory]
    [InlineData("Material", "material")]
    [InlineData(" Material ", "Material")]
    [InlineData("JENS", " jens ")]
    public async Task Create_WithADuplicateTitleThatOnlyDiffersByCaseOrSpace_IsRejected(
        string first,
        string second)
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        await SeedGlobalCategoryAsync(db);

        var exception = await Assert.ThrowsAsync<DomainException>(() => service.CreateAsync(
            new CreateProductRequest(
                "Kettle", null, null, 10m, 1, null,
                GlobalCategoryId: _otherProductsId,
                CustomSpecifications: [new(first, "a"), new(second, "b")])));

        Assert.Equal("duplicate_custom_spec_title", exception.Code);
    }

    [Fact]
    public async Task Create_WithATitleAtTheCaps_IsAccepted()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        await SeedGlobalCategoryAsync(db);

        var created = await service.CreateAsync(new CreateProductRequest(
            "Kettle", null, null, 10m, 1, null,
            GlobalCategoryId: _otherProductsId,
            CustomSpecifications:
            [
                new(
                    new string('t', ProductCustomSpecificationService.MaxTitleLength),
                    new string('v', ProductCustomSpecificationService.MaxValueLength)),
            ]));

        Assert.Single(created.CustomSpecifications!);
    }

    [Fact]
    public async Task Create_WithAnOverlongTitle_IsRejected()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        await SeedGlobalCategoryAsync(db);

        var exception = await Assert.ThrowsAsync<DomainException>(() => service.CreateAsync(
            new CreateProductRequest(
                "Kettle", null, null, 10m, 1, null,
                GlobalCategoryId: _otherProductsId,
                CustomSpecifications:
                [
                    new(new string('t', ProductCustomSpecificationService.MaxTitleLength + 1), "v"),
                ])));

        Assert.Equal("custom_spec_title_invalid", exception.Code);
    }

    [Fact]
    public async Task Create_WithAnOverlongValue_IsRejected()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        await SeedGlobalCategoryAsync(db);

        var exception = await Assert.ThrowsAsync<DomainException>(() => service.CreateAsync(
            new CreateProductRequest(
                "Kettle", null, null, 10m, 1, null,
                GlobalCategoryId: _otherProductsId,
                CustomSpecifications:
                [
                    new("Material", new string('v', ProductCustomSpecificationService.MaxValueLength + 1)),
                ])));

        Assert.Equal("custom_spec_value_invalid", exception.Code);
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
        await SeedGlobalCategoryAsync(db);
        var created = await service.CreateAsync(new CreateProductRequest(
            "Phone",
            null,
            null,
            100m,
            5,
            null,
            Sku: "KEEP-1",
            CostPrice: 80m,
            GlobalCategoryId: _otherProductsId,
            CustomSpecifications: [new("Material", "Steel")]));

        var patched = await service.UpdateAsync(created.Id, Patch(name: "Phone 2"));

        Assert.Equal("Phone 2", patched.Name);
        Assert.Equal("KEEP-1", patched.Sku);
        Assert.Equal(80m, patched.CostPrice);
        var patchedRows = Assert.Single(patched.CustomSpecifications!);
        Assert.Equal("Material", patchedRows.Title);
    }

    [Fact]
    public async Task Update_WithAnEmptyCustomSpecificationsArray_ClearsTheSheet()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        await SeedGlobalCategoryAsync(db);
        var created = await service.CreateAsync(new CreateProductRequest(
            "Phone",
            null,
            null,
            100m,
            5,
            null,
            GlobalCategoryId: _otherProductsId,
            CustomSpecifications: [new("Material", "Steel")]));

        var patched = await service.UpdateAsync(created.Id, Patch(customSpecifications: []));

        Assert.Empty(patched.CustomSpecifications!);
        Assert.Empty(await db.ProductCustomSpecifications.ToListAsync());
    }

    [Fact]
    public async Task Update_WithACustomSpecificationList_ReplacesTheWholeSheet()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        await SeedGlobalCategoryAsync(db);
        var created = await service.CreateAsync(new CreateProductRequest(
            "Phone",
            null,
            null,
            100m,
            5,
            null,
            GlobalCategoryId: _otherProductsId,
            CustomSpecifications: [new("Material", "Steel"), new("Color", "Black")]));

        var patched = await service.UpdateAsync(
            created.Id,
            Patch(customSpecifications: [new(" Only ", " One ")]));

        var patchedRow = Assert.Single(patched.CustomSpecifications!);
        Assert.Equal("Only", patchedRow.Title);
        Assert.Equal("One", patchedRow.Value);
        Assert.Equal(0, patchedRow.Position);
    }

    [Fact]
    public async Task Update_ClearSkuAndClearCostPrice_SetThemToNull()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var service = CreateService(db, tenantContext);
        await SeedGlobalCategoryAsync(db);
        var created = await service.CreateAsync(new CreateProductRequest(
            "Phone",
            null,
            null,
            100m,
            5,
            null,
            Sku: "CLEAR-1",
            CostPrice: 80m,
            GlobalCategoryId: _otherProductsId));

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
        await SeedGlobalCategoryAsync(db);
        var created = await service.CreateAsync(new CreateProductRequest(
            "Phone", null, null, 100m, 5, null, Sku: "ABC-1", GlobalCategoryId: _otherProductsId));

        // The same SKU, differently cased and padded, is not a new value.
        var patched = await service.UpdateAsync(created.Id, Patch(sku: " abc-1 "));

        Assert.Equal("ABC-1", patched.Sku);

        var renamed = await service.UpdateAsync(created.Id, Patch(sku: "abc-2"));
        Assert.Equal("ABC-2", renamed.Sku);
    }

    private static CreateProductRequest Request(
        string? sku = null,
        decimal? costPrice = null,
        IReadOnlyList<ProductCustomSpecificationDto>? customSpecifications = null) =>
        new(
            Name: "Phone",
            NameEn: null,
            Description: null,
            Price: 100m,
            Stock: 5,
            IsActive: null,
            Sku: sku,
            CostPrice: costPrice,
            GlobalCategoryId: _otherProductsId,
            CustomSpecifications: customSpecifications);

    private static UpdateProductRequest Patch(
        string? name = null,
        string? sku = null,
        bool? clearSku = null,
        decimal? costPrice = null,
        bool? clearCostPrice = null,
        IReadOnlyList<ProductCustomSpecificationDto>? customSpecifications = null)
    {
        var request = new UpdateProductRequest(
            Name: name,
            NameEn: null,
            Description: null,
            Price: null,
            CompareAtPrice: null,
            ClearCompareAtPrice: null,
            IsActive: null,
            Sku: sku,
            CostPrice: costPrice,
            ClearSku: clearSku,
            ClearCostPrice: clearCostPrice)
        {
            GlobalCategoryId = _otherProductsId,
        };
        return customSpecifications is null
            ? request
            : request with { CustomSpecifications = customSpecifications };
    }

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

    private static async Task SeedGlobalCategoryAsync(CrmDbContext db)
    {
        if (!await db.GlobalCategories.AnyAsync(c => c.Id == _otherProductsId))
        {
            db.GlobalCategories.Add(new GlobalCategory
            {
                Id = _otherProductsId,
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
    }

    private static async Task<Product> LoadStoredAsync(CrmDbContext db, Guid id)
    {
        db.ChangeTracker.Clear();
        return await db.Products.SingleAsync(p => p.Id == id);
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
