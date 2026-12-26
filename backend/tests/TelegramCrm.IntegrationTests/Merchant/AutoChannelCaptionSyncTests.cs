using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Merchant;

/// <summary>
/// v0.8.3 — every product-affecting write advances <c>Products.ChannelRevision</c> and stages exactly one
/// <c>channel.post.update</c> outbox row in the same transaction, and the worker turns that row into a real
/// Telegram edit against live PostgreSQL 16.
/// </summary>
/// <remarks>
/// New shops start with every feature flag on (<c>TenantFeatureFlags.Default</c>), so none of these tests touch
/// the flag endpoint — the fact that the outbox row appears at all proves the default includes
/// <c>channel.captionSync</c> and <c>channel.publishing</c>.
/// </remarks>
public sealed class AutoChannelCaptionSyncTests
{
    private const long _chatId = -1001234567890L;

    private static readonly JsonSerializerOptions _payloadJson = new(JsonSerializerDefaults.Web);

    [PostgresFact]
    public async Task ProductEdits_TitleSpecsAndIsActive_QueueOneUpdateEach_AndTheWorkerEditsThePost()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, telegramUserId: 920000101);
        var (productId, _) = await SeedPublishedProductAsync(factory, merchant.TenantId, "کتان سفید");
        await PublishAsync(factory, merchant.TenantId, productId);

        // (a) title edit
        using (var rename = await merchant.Client.PatchAsJsonAsync(
                   new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative),
                   new { name = "کتان سفید ممتاز", globalCategoryId = TestLeaves.Other }))
        {
            Assert.Equal(HttpStatusCode.OK, rename.StatusCode);
        }

        Assert.Equal(2, await RevisionAsync(factory, merchant.TenantId, productId));
        var first = Assert.Single(await PendingUpdatesAsync(factory, merchant.TenantId, productId));
        Assert.Equal(2, first.Revision);
        await EditFromOutboxAsync(factory, merchant.TenantId, productId, first);
        Assert.Contains("کتان سفید ممتاز", factory.TelegramSender.ChannelEdits[0].CaptionHtml, StringComparison.Ordinal);

        // (b) specifications edit — v0.11.0 §4.6 captions read ProductCustomSpecifications, never the legacy JSON.
        await using (var scope = factory.Services.CreateAsyncScope())
        {
            scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            var otherProductsId = await db.GlobalCategories
                .Where(category => category.Slug == "other-products")
                .Select(category => category.Id)
                .SingleAsync();
            var product = await db.Products.SingleAsync(item => item.Id == productId);
            product.GlobalCategoryId = otherProductsId;
            await db.SaveChangesAsync();
        }

        using (var specs = await merchant.Client.PatchAsJsonAsync(
                   new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative),
                   new
                   {
                       globalCategoryId = TestLeaves.Other,
                       customSpecifications = new[] { new { title = "جنس", value = "ابریشم" } },
                   }))
        {
            Assert.Equal(HttpStatusCode.OK, specs.StatusCode);
        }

        Assert.Equal(3, await RevisionAsync(factory, merchant.TenantId, productId));
        var second = Assert.Single(await PendingUpdatesAsync(factory, merchant.TenantId, productId, afterRevision: 2));
        Assert.Equal(3, second.Revision);
        await EditFromOutboxAsync(factory, merchant.TenantId, productId, second);
        Assert.Equal(2, factory.TelegramSender.ChannelEdits.Count);

        // (c) description edit — the body text is channel-visible too
        using (var describe = await merchant.Client.PatchAsJsonAsync(
                   new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative),
                   new { description = "دوخت دستی با نخ ابریشم", globalCategoryId = TestLeaves.Other }))
        {
            Assert.Equal(HttpStatusCode.OK, describe.StatusCode);
        }

        Assert.Equal(4, await RevisionAsync(factory, merchant.TenantId, productId));
        var described = Assert.Single(await PendingUpdatesAsync(factory, merchant.TenantId, productId, afterRevision: 3));
        Assert.Equal(4, described.Revision);
        await EditFromOutboxAsync(factory, merchant.TenantId, productId, described);
        Assert.Equal(3, factory.TelegramSender.ChannelEdits.Count);

        // (d) visibility toggle — an inactive product isn't purchasable, so the live post flips to sold out
        using (var hide = await merchant.Client.PatchAsJsonAsync(
                   new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative),
                   new { isActive = false, globalCategoryId = TestLeaves.Other }))
        {
            Assert.Equal(HttpStatusCode.OK, hide.StatusCode);
        }

        Assert.Equal(5, await RevisionAsync(factory, merchant.TenantId, productId));
        var hidden = Assert.Single(await PendingUpdatesAsync(factory, merchant.TenantId, productId, afterRevision: 4));
        Assert.Equal(5, hidden.Revision);
        await EditFromOutboxAsync(factory, merchant.TenantId, productId, hidden);
        Assert.Contains("ناموجود", factory.TelegramSender.ChannelEdits[3].CaptionHtml, StringComparison.Ordinal);
    }

    [PostgresFact]
    public async Task ProductStockAdjust_BumpsTheRevisionExactlyOnce_AndTheWorkerEditsThePost()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, telegramUserId: 920000102);
        var (productId, _) = await SeedPublishedProductAsync(factory, merchant.TenantId, "کیف چرم");
        await PublishAsync(factory, merchant.TenantId, productId);

        using (var adjust = await merchant.Client.PostAsJsonAsync(
                   new Uri($"/api/v1/merchant/products/{productId}/stock-adjust", UriKind.Relative),
                   new { delta = -5, reason = "v083 stock" }))
        {
            Assert.Equal(HttpStatusCode.OK, adjust.StatusCode);
        }

        // No explicit bump in ProductService anymore: the lifecycle hook owns the single bump.
        Assert.Equal(2, await RevisionAsync(factory, merchant.TenantId, productId));
        var update = Assert.Single(await PendingUpdatesAsync(factory, merchant.TenantId, productId));
        Assert.Equal(2, update.Revision);

        await EditFromOutboxAsync(factory, merchant.TenantId, productId, update);

        // A price edit is channel-visible too: one bump, one outbox row, one more Telegram edit.
        using (var price = await merchant.Client.PatchAsJsonAsync(
                   new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative),
                   new { price = 650_000m, globalCategoryId = TestLeaves.Other }))
        {
            Assert.Equal(HttpStatusCode.OK, price.StatusCode);
        }

        Assert.Equal(3, await RevisionAsync(factory, merchant.TenantId, productId));
        var priceUpdate = Assert.Single(await PendingUpdatesAsync(factory, merchant.TenantId, productId, afterRevision: 2));
        Assert.Equal(3, priceUpdate.Revision);
        await EditFromOutboxAsync(factory, merchant.TenantId, productId, priceUpdate);
        var post = await ReadPostAsync(factory, merchant.TenantId, productId);
        Assert.Equal(3, post.PublishedRevision);
        Assert.Equal(2, factory.TelegramSender.ChannelEdits.Count);
    }

    [PostgresFact]
    public async Task VariantStockAndVariantEdit_BumpTheRevisionExactlyOnce_AndTheWorkerEditsThePost()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, telegramUserId: 920000103);
        var (productId, _) = await SeedPublishedProductAsync(factory, merchant.TenantId, "پیراهن");
        var variant = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 100_000m, stock: 0);

        var before = await RevisionAsync(factory, merchant.TenantId, productId);
        await PublishAsync(factory, merchant.TenantId, productId);

        // Variant stock write: the variant service bumps once and asks the lifecycle hook to skip its own bump.
        using (var adjust = await merchant.Client.PostAsJsonAsync(
                   new Uri($"/api/v1/merchant/products/{productId}/variants/{variant.Id}/stock-adjust", UriKind.Relative),
                   new { delta = 1 }))
        {
            Assert.Equal(HttpStatusCode.OK, adjust.StatusCode);
        }

        Assert.Equal(before + 1, await RevisionAsync(factory, merchant.TenantId, productId));
        var stockUpdate = Assert.Single(await PendingUpdatesAsync(factory, merchant.TenantId, productId));
        Assert.Equal(before + 1, stockUpdate.Revision);
        await EditFromOutboxAsync(factory, merchant.TenantId, productId, stockUpdate);

        // Variant price edit: one bump, caption re-rendered with the variant's new price.
        using (var edit = await V070VariantTestSupport.PatchVariantRawAsync(
                   merchant, productId, variant.Id, new { price = 120_000m }))
        {
            Assert.Equal(HttpStatusCode.OK, edit.StatusCode);
        }

        Assert.Equal(before + 2, await RevisionAsync(factory, merchant.TenantId, productId));
        var priceUpdate = Assert.Single(await PendingUpdatesAsync(
            factory, merchant.TenantId, productId, afterRevision: before + 1));
        Assert.Equal(before + 2, priceUpdate.Revision);
        await EditFromOutboxAsync(factory, merchant.TenantId, productId, priceUpdate);

        var post = await ReadPostAsync(factory, merchant.TenantId, productId);
        Assert.Equal(before + 2, post.PublishedRevision);
        Assert.Equal(2, factory.TelegramSender.ChannelEdits.Count);
    }

    [PostgresFact]
    public async Task BulkDiscount_ApplyAndClear_ProductAndCategoryScope_BumpOncePerChangedProduct()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, telegramUserId: 920000104);
        var (productA, categoryA) = await SeedPublishedProductAsync(factory, merchant.TenantId, "شال نخی");
        var (productB, _) = await SeedPublishedProductAsync(
            factory, merchant.TenantId, "کلاه پشمی", distinctLeaf: true);
        await PublishAsync(factory, merchant.TenantId, productA);
        await PublishAsync(factory, merchant.TenantId, productB);

        var revisionA = 1;
        var revisionB = 1;

        // Product-scope apply: only A is rewritten, B is untouched.
        using (var apply = await merchant.Client.PostAsJsonAsync(
                   new Uri("/api/v1/merchant/products/discount", UriKind.Relative),
                   new { productIds = new[] { productA }, mode = "percent", value = 10m }))
        {
            Assert.Equal(HttpStatusCode.OK, apply.StatusCode);
        }

        revisionA++;
        Assert.Equal(revisionA, await RevisionAsync(factory, merchant.TenantId, productA));
        Assert.Equal(revisionB, await RevisionAsync(factory, merchant.TenantId, productB));
        var applyUpdate = Assert.Single(await PendingUpdatesAsync(factory, merchant.TenantId, productA));
        Assert.Equal(revisionA, applyUpdate.Revision);
        Assert.Empty(await PendingUpdatesAsync(factory, merchant.TenantId, productB));
        await EditFromOutboxAsync(factory, merchant.TenantId, productA, applyUpdate);

        // Product-scope clear restores the exact price and bumps once more.
        using (var clear = await merchant.Client.PostAsJsonAsync(
                   new Uri("/api/v1/merchant/products/discount", UriKind.Relative),
                   new { productIds = new[] { productA }, mode = "clear" }))
        {
            Assert.Equal(HttpStatusCode.OK, clear.StatusCode);
        }

        revisionA++;
        Assert.Equal(revisionA, await RevisionAsync(factory, merchant.TenantId, productA));
        var clearUpdate = Assert.Single(await PendingUpdatesAsync(
            factory, merchant.TenantId, productA, afterRevision: revisionA - 1));
        Assert.Equal(revisionA, clearUpdate.Revision);
        await EditFromOutboxAsync(factory, merchant.TenantId, productA, clearUpdate);
        Assert.Equal(2, factory.TelegramSender.ChannelEdits.Count);

        // Re-clearing an already-clean product is a skipped row: no bump, no outbox row.
        using (var noop = await merchant.Client.PostAsJsonAsync(
                   new Uri("/api/v1/merchant/products/discount", UriKind.Relative),
                   new { productIds = new[] { productA }, mode = "clear" }))
        {
            Assert.Equal(HttpStatusCode.OK, noop.StatusCode);
        }

        Assert.Equal(revisionA, await RevisionAsync(factory, merchant.TenantId, productA));
        Assert.Empty(await PendingUpdatesAsync(factory, merchant.TenantId, productA, afterRevision: revisionA));

        // Category-scope apply: expands to the category's products (B lives in its own category, so it must not move).
        using (var categoryApply = await merchant.Client.PostAsJsonAsync(
                   new Uri("/api/v1/merchant/products/discount", UriKind.Relative),
                   new { globalCategoryId = categoryA, mode = "percent", value = 5m }))
        {
            Assert.Equal(HttpStatusCode.OK, categoryApply.StatusCode);
        }

        revisionA++;
        Assert.Equal(revisionA, await RevisionAsync(factory, merchant.TenantId, productA));
        Assert.Equal(revisionB, await RevisionAsync(factory, merchant.TenantId, productB));
        var categoryUpdate = Assert.Single(await PendingUpdatesAsync(
            factory, merchant.TenantId, productA, afterRevision: revisionA - 1));
        Assert.Equal(revisionA, categoryUpdate.Revision);
        Assert.Empty(await PendingUpdatesAsync(factory, merchant.TenantId, productB));
        await EditFromOutboxAsync(factory, merchant.TenantId, productA, categoryUpdate);

        // Category-scope clear bumps A back once; still exactly one outbox row per operation.
        using (var categoryClear = await merchant.Client.PostAsJsonAsync(
                   new Uri("/api/v1/merchant/products/discount", UriKind.Relative),
                   new { globalCategoryId = categoryA, mode = "clear" }))
        {
            Assert.Equal(HttpStatusCode.OK, categoryClear.StatusCode);
        }

        revisionA++;
        Assert.Equal(revisionA, await RevisionAsync(factory, merchant.TenantId, productA));
        Assert.Single(await PendingUpdatesAsync(factory, merchant.TenantId, productA, afterRevision: revisionA - 1));
    }

    [PostgresFact]
    public async Task CurrencyChange_BumpsEachChangedProductOnce_AndTheWorkerEditsThePost()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, telegramUserId: 920000105);
        var (productId, _) = await SeedPublishedProductAsync(factory, merchant.TenantId, "فرش دستباف");
        await PublishAsync(factory, merchant.TenantId, productId);

        using (var change = await merchant.Client.PostAsJsonAsync(
                   new Uri("/api/v1/merchant/shop/change-currency", UriKind.Relative),
                   new { fromCurrency = "IRR", targetCurrency = "IRT", mode = "AutoFixedRatio" }))
        {
            Assert.Equal(HttpStatusCode.OK, change.StatusCode);
        }

        Assert.Equal(2, await RevisionAsync(factory, merchant.TenantId, productId));
        var update = Assert.Single(await PendingUpdatesAsync(factory, merchant.TenantId, productId));
        Assert.Equal(2, update.Revision);

        await EditFromOutboxAsync(factory, merchant.TenantId, productId, update);
        var post = await ReadPostAsync(factory, merchant.TenantId, productId);
        Assert.Equal(2, post.PublishedRevision);
        Assert.Single(factory.TelegramSender.ChannelEdits);
    }

    [PostgresFact]
    public async Task OrderCancellation_RestoresStock_BumpsRevision_AndQueuesTheCaptionUpdate()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, telegramUserId: 920000106);
        var (productId, _) = await SeedPublishedProductAsync(factory, merchant.TenantId, "کوسن مخمل", stock: 0);
        await PublishAsync(factory, merchant.TenantId, productId);

        var orderId = await V040TestSupport.SeedOrderAsync(
            factory,
            merchant.TenantId,
            orderNumber: 9201,
            status: TelegramCrm.Domain.Enums.OrderStatus.Confirmed,
            lines: [new SeedLine(productId, "کوسن مخمل", 2, 500_000m)]);

        using (var cancel = await merchant.Client.PatchAsJsonAsync(
                   new Uri($"/api/v1/merchant/orders/{orderId}/status", UriKind.Relative),
                   new { status = "Cancelled", reason = "v083 cancel" }))
        {
            Assert.Equal(HttpStatusCode.OK, cancel.StatusCode);
        }

        Assert.Equal(2, await V040TestSupport.StockOfAsync(merchant, productId));
        Assert.Equal(2, await RevisionAsync(factory, merchant.TenantId, productId));
        var update = Assert.Single(await PendingUpdatesAsync(factory, merchant.TenantId, productId));
        Assert.Equal(2, update.Revision);

        await EditFromOutboxAsync(factory, merchant.TenantId, productId, update);
        Assert.Single(factory.TelegramSender.ChannelEdits);
    }

    [PostgresFact]
    public async Task MultiVariantCheckout_SameProduct_QueuesOneCaptionUpdateForTheOrder()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, telegramUserId: 920000107);
        var (productId, _) = await SeedPublishedProductAsync(factory, merchant.TenantId, "ست پیراهن");
        // The last line of the product sees the final stock of every line and owns the single outbox row.
        var first = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 100_000m, stock: 1);
        var second = await V070VariantTestSupport.CreateVariantAsync(merchant, productId, price: 120_000m, stock: 1);

        var before = await RevisionAsync(factory, merchant.TenantId, productId);
        await PublishAsync(factory, merchant.TenantId, productId);

        using var customer = await V070VariantTestSupport.CreateCustomerAsync(factory, 920207);
        var addressId = await CustomerAddressTestData.CreateAsync(customer, merchant.Slug);
        using var request = new HttpRequestMessage(HttpMethod.Post, $"/api/v1/storefront/{merchant.Slug}/orders")
        {
            Content = JsonContent.Create(new
            {
                items = new[]
                {
                    new { productId, quantity = 1, variantId = first.Id },
                    new { productId, quantity = 1, variantId = second.Id },
                },
                phone = StorefrontOrderTestData.BuyerPhone,
                addressId,
            }),
        };
        request.Headers.Add("Idempotency-Key", Guid.NewGuid().ToString("N"));
        using var response = await customer.SendAsync(request);
        var body = await response.Content.ReadAsStringAsync();
        Assert.True(response.StatusCode == HttpStatusCode.Created, $"Multi-variant checkout failed: {body}");

        // Both lines are separate product-affecting stock writes, but the order is one channel event.
        Assert.Equal(before + 1, await RevisionAsync(factory, merchant.TenantId, productId));
        var update = Assert.Single(await PendingUpdatesAsync(
            factory, merchant.TenantId, productId, afterRevision: before));
        Assert.Equal(before + 1, update.Revision);

        await EditFromOutboxAsync(factory, merchant.TenantId, productId, update);
        var post = await ReadPostAsync(factory, merchant.TenantId, productId);
        Assert.Equal(before + 1, post.PublishedRevision);
        Assert.Single(factory.TelegramSender.ChannelEdits);
    }

    // -----------------------------------------------------------------------------------------------
    // Helpers
    // -----------------------------------------------------------------------------------------------

    private static async Task<(Guid ProductId, Guid CategoryId)> SeedPublishedProductAsync(
        CrmApiFactory factory,
        Guid tenantId,
        string name,
        int stock = 5,
        bool distinctLeaf = false)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var now = DateTimeOffset.UtcNow;
        var globalCategoryId = distinctLeaf
            ? await db.GlobalCategories
                .Where(category => category.Slug != "other-products")
                .Where(category => !db.GlobalCategories.Any(child => child.ParentId == category.Id))
                .OrderBy(category => category.Id)
                .Select(category => category.Id)
                .FirstAsync()
            : await db.GlobalCategories
                .Where(category => category.Slug == "other-products")
                .Select(category => category.Id)
                .SingleAsync();

        var product = new Product
        {
            Id = Guid.NewGuid(),
            TenantId = tenantId,
            GlobalCategoryId = globalCategoryId,
            Name = name,
            Description = "دوخت دستی",
            Price = 500_000m,
            Stock = stock,
            IsActive = true,
            ChannelRevision = 1,
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.Products.Add(product);
        db.ProductCustomSpecifications.Add(new ProductCustomSpecification
        {
            TenantId = tenantId,
            ProductId = product.Id,
            Title = "جنس",
            Value = "کتان",
            Position = 0,
        });

        if (!await db.ChannelLinks.AnyAsync(link => link.TenantId == tenantId && link.ChatId == _chatId))
        {
            db.ChannelLinks.Add(new ChannelLink
            {
                Id = Guid.NewGuid(),
                TenantId = tenantId,
                ChatId = _chatId,
                Title = "کانال فروشگاه",
                IsActive = true,
                CreatedAt = now,
                UpdatedAt = now,
            });
        }

        await db.SaveChangesAsync();
        return (product.Id, globalCategoryId);
    }

    private static async Task PublishAsync(CrmApiFactory factory, Guid tenantId, Guid productId)
    {
        var revision = await RevisionAsync(factory, tenantId, productId);
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var worker = scope.ServiceProvider.GetRequiredService<ChannelPostWorker>();
        var result = await worker.PublishAsync(productId, revision, attempt: 0, lastError: null);
        Assert.False(result.Terminal);
    }

    private static async Task<long> RevisionAsync(CrmApiFactory factory, Guid tenantId, Guid productId)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.Products.AsNoTracking()
            .Where(product => product.Id == productId)
            .Select(product => product.ChannelRevision)
            .SingleAsync();
    }

    private static async Task<ChannelPost> ReadPostAsync(CrmApiFactory factory, Guid tenantId, Guid productId)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.ChannelPosts.AsNoTracking().SingleAsync(post => post.ProductId == productId);
    }

    /// <summary>Pending caption-update payloads for one product, ordered by revision.</summary>
    private static async Task<List<ChannelPostUpdateOutboxPayload>> PendingUpdatesAsync(
        CrmApiFactory factory, Guid tenantId, Guid productId, long afterRevision = 0)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var payloads = await db.OutboxMessages
            .AsNoTracking()
            .Where(message => message.Type == OutboxEventTypes.ChannelPostUpdate)
            .Select(message => message.Payload)
            .ToListAsync();

        return payloads
            .Select(payload => JsonSerializer.Deserialize<ChannelPostUpdateOutboxPayload>(payload, _payloadJson))
            .Where(payload => payload is not null && payload.ProductId == productId && payload.Revision > afterRevision)
            .Select(payload => payload!)
            .OrderBy(payload => payload.Revision)
            .ToList();
    }

    private static async Task EditFromOutboxAsync(
        CrmApiFactory factory, Guid tenantId, Guid productId, ChannelPostUpdateOutboxPayload payload)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var worker = scope.ServiceProvider.GetRequiredService<ChannelPostWorker>();
        var result = await worker.UpdateCaptionAsync(
            productId, payload.Revision, payload.CaptionHash, attempt: 0, lastError: null);
        Assert.False(result.Terminal);
    }
}
