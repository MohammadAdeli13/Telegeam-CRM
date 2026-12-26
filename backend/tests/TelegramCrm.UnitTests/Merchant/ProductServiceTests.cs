using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Features;
using TelegramCrm.Application.Inventory;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.UnitTests.Merchant;

/// <summary>
/// ADR-0020 decision 1 / triage 1.3.c — a specification-sheet edit changes the rendered channel post, so it must
/// bump <c>ChannelRevision</c> and queue exactly one caption update; an edit that renders identically must not.
/// </summary>
public sealed class ProductServiceTests
{
    private static readonly DateTimeOffset _now = new(2026, 12, 14, 9, 30, 0, TimeSpan.Zero);
    private static readonly Guid _otherProductsId = Guid.Parse("8c1f68e1-fd54-5dcc-aaf8-285e0a953af8");

    [Fact]
    public async Task SpecificationOnlyEdit_BumpsTheRevision_AndQueuesOneCaptionUpdate()
    {
        await using var bed = await TestBed.CreateAsync();
        var service = bed.CreateService();

        await service.UpdateAsync(
            bed.ProductId,
            new UpdateProductRequest(
                Name: null,
                NameEn: null,
                Description: null,
                Price: null)
            {
                GlobalCategoryId = _otherProductsId,
                CustomSpecifications = [new ProductCustomSpecificationDto("جنس", "پشم")],
            });

        var product = await bed.Db.Products.IgnoreQueryFilters().SingleAsync();
        Assert.Equal(2, product.ChannelRevision);

        var update = Assert.Single(await bed.Db.OutboxMessages.IgnoreQueryFilters().ToListAsync());
        Assert.Equal(OutboxEventTypes.ChannelPostUpdate, update.Type);
        Assert.Contains(bed.ProductId.ToString(), update.Payload, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ReorderingTheSheet_BumpsTheRevision_BecauseTheRenderedLineOrderChanged()
    {
        await using var bed = await TestBed.CreateAsync();
        var service = bed.CreateService();

        await service.UpdateAsync(
            bed.ProductId,
            new UpdateProductRequest(
                Name: null,
                NameEn: null,
                Description: null,
                Price: null)
            {
                GlobalCategoryId = _otherProductsId,
                CustomSpecifications =
                [
                    new ProductCustomSpecificationDto("رنگ", "سفید"),
                    new ProductCustomSpecificationDto("جنس", "کتان"),
                ],
            });

        var product = await bed.Db.Products.IgnoreQueryFilters().SingleAsync();
        Assert.Equal(2, product.ChannelRevision);
        Assert.Single(await bed.Db.OutboxMessages.IgnoreQueryFilters().ToListAsync());
    }

    [Fact]
    public async Task SpecOnlyEditThatRendersTheSamePost_DoesNotBumpTheRevision()
    {
        await using var bed = await TestBed.CreateAsync();
        var service = bed.CreateService();

        // Same key, same value, same order — the merchant re-saved the sheet without changing anything a reader sees.
        await service.UpdateAsync(
            bed.ProductId,
            new UpdateProductRequest(
                Name: null,
                NameEn: null,
                Description: null,
                Price: null)
            {
                GlobalCategoryId = _otherProductsId,
                CustomSpecifications = [new ProductCustomSpecificationDto("جنس", "کتان")],
            });

        var product = await bed.Db.Products.IgnoreQueryFilters().SingleAsync();
        Assert.Equal(1, product.ChannelRevision);
        Assert.Empty(await bed.Db.OutboxMessages.IgnoreQueryFilters().ToListAsync());
    }

    [Fact]
    public async Task EditingOnlyTheEnglishName_DoesNotBumpTheRevision_BecauseThePostRendersTheDefaultLanguage()
    {
        await using var bed = await TestBed.CreateAsync();
        var service = bed.CreateService();

        await service.UpdateAsync(
            bed.ProductId,
            new UpdateProductRequest(
                Name: null,
                NameEn: "White linen",
                Description: null,
                Price: null)
            {
                GlobalCategoryId = _otherProductsId,
            });

        var product = await bed.Db.Products.IgnoreQueryFilters().SingleAsync();
        Assert.Equal("White linen", product.NameEn);
        Assert.Equal(1, product.ChannelRevision);
        Assert.Empty(await bed.Db.OutboxMessages.IgnoreQueryFilters().ToListAsync());
    }

    /// <summary>
    /// v0.8.2 axis 1: revision equality is not staleness. A live post stamped with an old hash at the same revision
    /// must still queue a caption repair through the sync service (the worker then edits Telegram and persists the
    /// hash), while a lower revision must never be queued.
    /// </summary>
    [Fact]
    public async Task CaptionSync_AtEqualRevision_WithAnOldHash_QueuesARepair_AndSkipsOlderRevisions()
    {
        await using var bed = await TestBed.CreateAsync();
        var product = await bed.Db.Products.IgnoreQueryFilters().SingleAsync();
        Assert.Equal(1, product.ChannelRevision);

        var queued = await bed.CaptionSync.QueueUpdateAsync(product);

        Assert.True(queued);
        await bed.Db.SaveChangesAsync();
        var update = Assert.Single(await bed.Db.OutboxMessages.IgnoreQueryFilters().ToListAsync());
        Assert.Equal(OutboxEventTypes.ChannelPostUpdate, update.Type);
        Assert.Contains(bed.ProductId.ToString(), update.Payload, StringComparison.Ordinal);
        Assert.Contains("\"revision\":1", update.Payload, StringComparison.Ordinal);

        // A stale event (revision below the live post's PublishedRevision) is still dropped before queueing.
        var staleProduct = await bed.Db.Products.IgnoreQueryFilters().SingleAsync();
        var post = await bed.Db.ChannelPosts.IgnoreQueryFilters().SingleAsync();
        post.PublishedRevision = 2;
        await bed.Db.SaveChangesAsync();
        Assert.False(await bed.CaptionSync.QueueUpdateAsync(staleProduct));
        Assert.Single(await bed.Db.OutboxMessages.IgnoreQueryFilters().ToListAsync());
    }

    private sealed class TestBed : IAsyncDisposable
    {
        private TestBed(
            CrmDbContext db,
            TenantContext tenantContext,
            ChannelCaptionSyncService captionSync,
            MiniAppLinkBuilder miniAppLinks)
        {
            Db = db;
            TenantContext = tenantContext;
            CaptionSync = captionSync;
            MiniAppLinks = miniAppLinks;
        }

        public CrmDbContext Db { get; }

        public TenantContext TenantContext { get; }

        public ChannelCaptionSyncService CaptionSync { get; }

        public MiniAppLinkBuilder MiniAppLinks { get; }

        public Guid ProductId { get; private init; }

        public static async Task<TestBed> CreateAsync()
        {
            var tenantContext = new TenantContext();
            var options = new DbContextOptionsBuilder<CrmDbContext>()
                .UseInMemoryDatabase($"product-service-{Guid.NewGuid():N}")
                .AddInterceptors(new TenantGuardInterceptor(tenantContext))
                .Options;

            var db = new CrmDbContext(options, tenantContext);
            var clock = new FixedClock(_now);
            var featuresOptions = new FeaturesOptions { Enabled = true };
            var features = new FeatureFlagService(db, tenantContext, new FakeOwner(), clock, featuresOptions);
            var miniAppLinks = new MiniAppLinkBuilder(
                "jarasapp_bot",
                "shop",
                NullLogger<MiniAppLinkBuilder>.Instance);

            var tenant = new Tenant
            {
                Id = Guid.NewGuid(),
                Slug = "demo-shop",
                Name = "فروشگاه آزمایشی",
                DefaultLanguage = "fa",
                Currency = "IRT",
                IsActive = true,
                FeatureFlags = TenantFeatureFlags.DefaultJson,
                CreatedAt = _now,
                UpdatedAt = _now,
            };
            db.Tenants.Add(tenant);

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

            var product = new Product
            {
                Id = Guid.NewGuid(),
                TenantId = tenant.Id,
                GlobalCategoryId = _otherProductsId,
                Name = "کتان سفید",
                Description = "دوخت دستی",
                Price = 500_000m,
                Stock = 5,
                ChannelRevision = 1,
                CreatedAt = _now,
                UpdatedAt = _now,
            };
            db.Products.Add(product);
            db.ProductCustomSpecifications.Add(new ProductCustomSpecification
            {
                TenantId = tenant.Id,
                ProductId = product.Id,
                Title = "جنس",
                Value = "کتان",
                Position = 0,
            });

            // A live post is what makes a caption update meaningful: without one there is nothing to edit.
            db.ChannelPosts.Add(new ChannelPost
            {
                Id = Guid.NewGuid(),
                TenantId = tenant.Id,
                ProductId = product.Id,
                ChatId = -1001234567890,
                MessageIds = [11],
                MediaGroupId = null,
                PublishedRevision = 1,
                CaptionHash = "hash-of-the-live-post",
                Status = ChannelPost.StatusPublished,
                CreatedAt = _now.AddHours(-2),
                UpdatedAt = _now.AddHours(-2),
            });

            await db.SaveChangesAsync();
            tenantContext.SetTenant(tenant.Id);

            var captionSync = new ChannelCaptionSyncService(
                db,
                features,
                miniAppLinks,
                clock,
                NullLogger<ChannelCaptionSyncService>.Instance);

            return new TestBed(db, tenantContext, captionSync, miniAppLinks) { ProductId = product.Id };
        }

        public ProductService CreateService() => new(
            Db,
            TenantContext,
            new FixedClock(_now),
            new FakeStorage(),
            MiniAppLinks,
            new FakeStockLifecycle(),
            CaptionSync);

        public ValueTask DisposeAsync() => Db.DisposeAsync();
    }

    private sealed class FixedClock(DateTimeOffset utcNow) : IClock
    {
        public DateTimeOffset UtcNow { get; } = utcNow;
    }

    private sealed class FakeOwner : ICurrentUser
    {
        public Guid? UserId => Guid.Parse("33333333-3333-3333-3333-333333333333");

        public long? TelegramUserId => 123456789;

        public string? Role => "owner";

        public bool IsAuthenticated => true;
    }

    private sealed class FakeStorage : IFileStorageService
    {
        public Task<string> SaveAsync(
            Guid tenantId,
            string entity,
            Guid entityId,
            string fileName,
            Stream content,
            CancellationToken cancellationToken = default) =>
            throw new NotSupportedException("A specification edit never touches storage.");

        public Task DeleteAsync(Guid tenantId, string storagePath, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException("A specification edit never touches storage.");

        public Task<Stream?> OpenReadAsync(Guid tenantId, string storagePath, CancellationToken cancellationToken = default) =>
            Task.FromResult<Stream?>(null);

        public string GetPublicUrl(string storagePath) => $"/media/{storagePath}";
    }

    private sealed class FakeStockLifecycle : IStockLifecycleService
    {
        public Task TrackChangeAsync(
            Guid productId,
            int previousStock,
            int newStock,
            StockMovementSource? movementSource,
            CancellationToken cancellationToken,
            Guid? variantId = null,
            bool skipChannelSync = false) =>
            throw new NotSupportedException("A specification edit never changes stock.");
    }
}
