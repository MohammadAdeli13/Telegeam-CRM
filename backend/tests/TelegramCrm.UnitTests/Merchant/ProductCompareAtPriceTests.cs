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
/// Wave 9 — <c>Product.CompareAtPrice</c> validation in <see cref="ProductService"/>: create rejects
/// <c>&lt;= Price</c> and accepts a strictly greater value (or none), and update validates the
/// <em>effective</em> pair after the patch — a PATCH that only lowers <c>Price</c> is refused when the
/// stored compare-at price would no longer be greater, a PATCH that only moves <c>CompareAtPrice</c> is
/// measured against the stored price, and an explicit clear bypasses the comparison.
/// </summary>
public sealed class ProductCompareAtPriceTests
{
    private static readonly Guid _tenantId = Guid.Parse("44444444-4444-4444-4444-444444444444");

    [Theory]
    [InlineData(100.00)]
    [InlineData(99.99)]
    public async Task Create_WithCompareAtPriceNotAbovePrice_IsRejected(decimal compareAtPrice)
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var categoryId = await SeedCategoryAsync(db);
        var service = CreateService(db, tenantContext);

        var exception = await Assert.ThrowsAsync<DomainException>(() => service.CreateAsync(
            new CreateProductRequest("Phone", null, null, 100.00m, 5, null, CategoryId: categoryId) { CompareAtPrice = compareAtPrice }));

        Assert.Equal("invalid_compare_at_price", exception.Code);
        Assert.Empty(db.Products);
    }

    [Fact]
    public async Task Create_WithCompareAtPriceAbovePrice_SucceedsAndPersistsIt()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var categoryId = await SeedCategoryAsync(db);
        var service = CreateService(db, tenantContext);

        var created = await service.CreateAsync(
            new CreateProductRequest("Phone", null, null, 100.00m, 5, null, CategoryId: categoryId) { CompareAtPrice = 149.00m });

        Assert.Equal(149.00m, created.CompareAtPrice);
        Assert.Equal(149.00m, (await LoadStoredAsync(db, created.Id)).CompareAtPrice);
    }

    [Fact]
    public async Task Create_WithoutCompareAtPrice_Succeeds()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var categoryId = await SeedCategoryAsync(db);
        var service = CreateService(db, tenantContext);

        var create = new CreateProductRequest("Phone", null, null, 100.00m, 5, null, CategoryId: categoryId);
        Assert.Null(create.CompareAtPrice);

        var created = await service.CreateAsync(create);

        Assert.Null(created.CompareAtPrice);
        Assert.Null((await LoadStoredAsync(db, created.Id)).CompareAtPrice);
    }

    [Theory]
    [InlineData(120.00)]
    [InlineData(130.00)]
    public async Task Update_RaisingSaleToOrAboveStoredOriginal_IsRefused(decimal price)
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var categoryId = await SeedCategoryAsync(db);
        var service = CreateService(db, tenantContext);
        var created = await service.CreateAsync(
            new CreateProductRequest("Phone", null, null, 100.00m, 5, null, CategoryId: categoryId) { CompareAtPrice = 120.00m });

        // Price-only PATCH validates against the stored original (120).
        var exception = await Assert.ThrowsAsync<DomainException>(
            () => service.UpdateAsync(created.Id, Patch(price: price)));

        Assert.Equal("invalid_compare_at_price", exception.Code);

        var stored = await LoadStoredAsync(db, created.Id);
        Assert.Equal(100.00m, stored.Price);
        Assert.Equal(120.00m, stored.CompareAtPrice);
    }

    [Fact]
    public async Task Update_ChangingOnlyCompareAtPrice_IsValidatedAgainstTheStoredPrice()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var categoryId = await SeedCategoryAsync(db);
        var service = CreateService(db, tenantContext);
        var created = await service.CreateAsync(
            new CreateProductRequest("Phone", null, null, 100.00m, 5, null, CategoryId: categoryId) { CompareAtPrice = 120.00m });

        var exception = await Assert.ThrowsAsync<DomainException>(
            () => service.UpdateAsync(created.Id, Patch(compareAtPrice: 100.00m)));

        Assert.Equal("invalid_compare_at_price", exception.Code);

        var accepted = await service.UpdateAsync(created.Id, Patch(compareAtPrice: 135.00m));

        Assert.Equal(135.00m, accepted.CompareAtPrice);
        Assert.Equal(135.00m, (await LoadStoredAsync(db, created.Id)).CompareAtPrice);
    }

    [Fact]
    public async Task Update_WithoutTheField_LeavesTheStoredCompareAtPriceUntouched()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var categoryId = await SeedCategoryAsync(db);
        var service = CreateService(db, tenantContext);
        var created = await service.CreateAsync(
            new CreateProductRequest("Phone", null, null, 100.00m, 5, null, CategoryId: categoryId) { CompareAtPrice = 120.00m });

        var patched = await service.UpdateAsync(created.Id, Patch(name: "Phone 2"));

        Assert.Equal("Phone 2", patched.Name);
        Assert.Equal(120.00m, patched.CompareAtPrice);
    }

    [Fact]
    public async Task Update_ClearCompareAtPrice_SetsNullAndSkipsTheComparison()
    {
        var (db, tenantContext) = CreateContext();
        await using var _ = db;
        var categoryId = await SeedCategoryAsync(db);
        var service = CreateService(db, tenantContext);
        var created = await service.CreateAsync(
            new CreateProductRequest("Phone", null, null, 100.00m, 5, null, CategoryId: categoryId) { CompareAtPrice = 120.00m });

        // Raising the price above the stored compare-at price would fail without the clear flag.
        var refused = await Assert.ThrowsAsync<DomainException>(
            () => service.UpdateAsync(created.Id, Patch(price: 130.00m)));
        Assert.Equal("invalid_compare_at_price", refused.Code);

        var cleared = await service.UpdateAsync(
            created.Id,
            Patch(price: 130.00m, clearCompareAtPrice: true));

        Assert.Equal(130.00m, cleared.Price);
        Assert.Null(cleared.CompareAtPrice);
        Assert.Null((await LoadStoredAsync(db, created.Id)).CompareAtPrice);
    }

    private static UpdateProductRequest Patch(
        string? name = null,
        decimal? price = null,
        decimal? compareAtPrice = null,
        bool? clearCompareAtPrice = null) =>
        new(
            CategoryId: null,
            Name: name,
            NameEn: null,
            Description: null,
            Price: price,
            CompareAtPrice: compareAtPrice,
            ClearCompareAtPrice: clearCompareAtPrice,
            IsActive: null);

    private static (CrmDbContext Db, TenantContext TenantContext) CreateContext()
    {
        var tenantContext = new TenantContext();
        tenantContext.SetTenant(_tenantId);

        var options = new DbContextOptionsBuilder<CrmDbContext>()
            .UseInMemoryDatabase($"product-compare-at-{Guid.NewGuid()}")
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

    private static async Task<Guid> SeedCategoryAsync(CrmDbContext db)
    {
        var category = new Category
        {
            TenantId = _tenantId,
            Name = "Electronics",
            Slug = "electronics",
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
