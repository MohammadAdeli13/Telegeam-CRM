using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Inventory;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.UnitTests.Merchant;

public sealed class ProductOnSaleFilterTests
{
    private static readonly Guid _tenantId = Guid.Parse("55555555-5555-5555-5555-555555555555");
    private static readonly Guid _otherProductsId = Guid.Parse("8c1f68e1-fd54-5dcc-aaf8-285e0a953af8");

    [Fact]
    public async Task List_OnSaleOnly_IncludesBulkDiscountAndLegacyCompareAtButExcludesPlainProduct()
    {
        var tenantContext = new TenantContext();
        tenantContext.SetTenant(_tenantId);
        var options = new DbContextOptionsBuilder<CrmDbContext>()
            .UseInMemoryDatabase($"product-on-sale-filter-{Guid.NewGuid()}")
            .AddInterceptors(new TenantGuardInterceptor(tenantContext))
            .Options;
        await using var db = new CrmDbContext(options, tenantContext);

        db.Tenants.Add(new Tenant { Id = _tenantId, Slug = "shop", Name = "Shop" });
        var bulkDiscounted = new Product
        {
            TenantId = _tenantId,
            GlobalCategoryId = _otherProductsId,
            Name = "Bulk discounted",
            Price = 900m,
            DiscountBasePrice = 1_000m,
            Stock = 1,
            CreatedAt = DateTimeOffset.UtcNow,
        };
        var legacyCompareAt = new Product
        {
            TenantId = _tenantId,
            GlobalCategoryId = _otherProductsId,
            Name = "Legacy compare-at",
            Price = 500m,
            CompareAtPrice = 600m,
            Stock = 1,
            CreatedAt = DateTimeOffset.UtcNow,
        };
        var plain = new Product
        {
            TenantId = _tenantId,
            GlobalCategoryId = _otherProductsId,
            Name = "Plain",
            Price = 300m,
            Stock = 1,
            CreatedAt = DateTimeOffset.UtcNow,
        };
        db.Products.AddRange(bulkDiscounted, legacyCompareAt, plain);
        await db.SaveChangesAsync();

        var service = new ProductService(
            db,
            tenantContext,
            new SystemClock(),
            new StubFileStorage(),
            new MiniAppLinkBuilder("jarasapp_bot", "shop", NullLogger<MiniAppLinkBuilder>.Instance),
            new StockLifecycleService(db, new SystemClock(), NullLogger<StockLifecycleService>.Instance));

        var result = await service.ListAsync(
            page: null,
            pageSize: null,
            q: null,
            isActive: null,
            onSaleOnly: true);

        Assert.Equal(
            new[] { bulkDiscounted.Id, legacyCompareAt.Id }.OrderBy(id => id),
            result.Items.Select(product => product.Id).OrderBy(id => id));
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
