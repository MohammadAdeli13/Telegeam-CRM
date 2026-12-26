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
/// ADR-0020 decision 1 / triage 1.3.a, 1.3.b, 1.3.c, 7.2.a — the whole publish → edit → apply chain against real
/// PostgreSQL 16.
/// </summary>
/// <remarks>
/// The unit suite covers the pure rules, but the worker's inserts and edits go through <c>ExecuteUpdateAsync</c>,
/// which the in-memory provider refuses to translate. This is the only place the stamped columns and the monotonic
/// revision advance can be observed for real.
/// </remarks>
public sealed class ChannelPublishFlowTests
{
    private const long _chatId = -1001234567890L;

    [PostgresFact]
    public async Task DescriptionOnlyEdit_QueuesOneUpdate_AndTheWorkerAdvancesRevisionAndHash()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, telegramUserId: 910000101);
        var productId = await SeedPublishedProductAsync(factory, merchant.TenantId);

        var published = await RunWorkerAsync(
            factory,
            merchant.TenantId,
            (worker, _) => worker.PublishAsync(productId, revision: 1, attempt: 0, lastError: null));

        Assert.False(published.Terminal);

        var firstHash = await ReadPostAsync(factory, merchant.TenantId, productId, post =>
        {
            // The «۱۱ دی -۶۲۱» card was a post row whose timestamps were never written.
            Assert.NotEqual(default, post.CreatedAt);
            Assert.NotEqual(default, post.UpdatedAt);
            Assert.Equal(ChannelPost.StatusPublished, post.Status);
            Assert.Equal(1, post.PublishedRevision);
            return post.CaptionHash;
        });
        Assert.NotNull(firstHash);

        // Only the description changes; nothing else in the channel-visible content is touched.
        using (var scope = factory.Services.CreateScope())
        {
            scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
            var products = scope.ServiceProvider.GetRequiredService<ProductService>();

            await products.UpdateAsync(
                productId,
                new UpdateProductRequest(
                    Name: null,
                    NameEn: null,
                    Description: "دوخت دستی با نخ ابریشمی",
                    Price: null)
                {
                    GlobalCategoryId = await scope.ServiceProvider
                        .GetRequiredService<CrmDbContext>()
                        .GlobalCategories
                        .Where(category => category.Slug == "other-products")
                        .Select(category => category.Id)
                        .SingleAsync(),
                });
        }

        var queued = await ReadOutboxAsync(factory, merchant.TenantId);
        var update = Assert.Single(queued);
        Assert.Equal(OutboxEventTypes.ChannelPostUpdate, update.Type);
        Assert.Contains(productId.ToString(), update.Payload, StringComparison.Ordinal);

        var applied = await RunWorkerAsync(
            factory,
            merchant.TenantId,
            (worker, db) =>
            {
                var payload = DeserializeUpdate(update.Payload);
                return worker.UpdateCaptionAsync(productId, payload.Revision, payload.CaptionHash, attempt: 0, lastError: null);
            });

        Assert.False(applied.Terminal);

        var editedHash = await ReadPostAsync(factory, merchant.TenantId, productId, post =>
        {
            Assert.Equal(ChannelPost.StatusEdited, post.Status);
            Assert.Equal(2, post.PublishedRevision);
            Assert.NotEqual(firstHash, post.CaptionHash);
            return post.CaptionHash;
        });

        Assert.Equal(UpdateCaptionHash(update.Payload), editedHash);
        Assert.Single(factory.TelegramSender.ChannelEdits);
        Assert.Contains(
            "دوخت دستی با نخ ابریشمی",
            factory.TelegramSender.ChannelEdits[0].CaptionHtml,
            StringComparison.Ordinal);

        // Idempotency: replaying the same queue item must not edit twice.
        var replayed = await RunWorkerAsync(
            factory,
            merchant.TenantId,
            (worker, _) => worker.UpdateCaptionAsync(productId, revision: 2, editedHash!, attempt: 0, lastError: null));

        Assert.False(replayed.Terminal);
        Assert.Single(factory.TelegramSender.ChannelEdits);
    }

    [PostgresFact]
    public async Task EqualRevision_WithAnOldHash_RendersAndEditsTheLiveCaption()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, telegramUserId: 910000104);
        var productId = await SeedPublishedProductAsync(factory, merchant.TenantId);

        await RunWorkerAsync(
            factory,
            merchant.TenantId,
            (worker, _) => worker.PublishAsync(productId, revision: 1, attempt: 0, lastError: null));

        var before = await ReadPostAsync(factory, merchant.TenantId, productId, post => post);
        const string oldHash = "old-caption-hash";
        await using (var scope = factory.Services.CreateAsyncScope())
        {
            scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            await db.ChannelPosts
                .Where(post => post.Id == before.Id)
                .ExecuteUpdateAsync(setters => setters.SetProperty(post => post.CaptionHash, oldHash));
        }

        var applied = await RunWorkerAsync(
            factory,
            merchant.TenantId,
            (worker, _) => worker.UpdateCaptionAsync(
                productId,
                revision: before.PublishedRevision,
                captionHash: oldHash,
                attempt: 0,
                lastError: null));

        Assert.False(applied.Terminal);
        var after = await ReadPostAsync(factory, merchant.TenantId, productId, post => post);
        Assert.Equal(before.PublishedRevision, after.PublishedRevision);
        Assert.NotEqual(oldHash, after.CaptionHash);
        Assert.NotEqual(before.UpdatedAt, after.UpdatedAt);
        Assert.Single(factory.TelegramSender.ChannelEdits);
        Assert.Contains("کتان سفید", factory.TelegramSender.ChannelEdits[0].CaptionHtml, StringComparison.Ordinal);
    }

    [PostgresFact]
    public async Task Edit_OlderThanTheLivePost_IsSkipped()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, telegramUserId: 910000102);
        var productId = await SeedPublishedProductAsync(factory, merchant.TenantId);

        await RunWorkerAsync(
            factory,
            merchant.TenantId,
            (worker, _) => worker.PublishAsync(productId, revision: 1, attempt: 0, lastError: null));

        var stale = await RunWorkerAsync(
            factory,
            merchant.TenantId,
            (worker, _) => worker.UpdateCaptionAsync(productId, revision: 0, "some-other-hash", attempt: 0, lastError: null));

        Assert.False(stale.Terminal);
        Assert.Empty(factory.TelegramSender.ChannelEdits);
        await ReadPostAsync(factory, merchant.TenantId, productId, post =>
        {
            Assert.Equal(1, post.PublishedRevision);
            return 0;
        });
    }

    [PostgresFact]
    public async Task FailedPublish_StampsTheRow_AndDoesNotHideTheZeroDate()
    {
        using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, telegramUserId: 910000103);
        var productId = await SeedPublishedProductAsync(factory, merchant.TenantId);

        // The bot lost its posting rights between queueing and dispatch.
        factory.ChatLookup.IsChannelAdmin = false;

        var result = await RunWorkerAsync(
            factory,
            merchant.TenantId,
            (worker, _) => worker.PublishAsync(productId, revision: 1, attempt: 0, lastError: null));

        Assert.True(result.Terminal);
        Assert.Equal(ChannelPost.ErrorPermissionDenied, result.TerminalError);

        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(merchant.TenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var failed = await db.ChannelPosts.AsNoTracking().SingleAsync(post => post.ProductId == productId);

        Assert.Equal(ChannelPost.StatusFailed, failed.Status);
        Assert.NotEqual(default, failed.CreatedAt);
        Assert.NotEqual(default, failed.UpdatedAt);
    }

    private static readonly System.Text.Json.JsonSerializerOptions _payloadJson =
        new(System.Text.Json.JsonSerializerDefaults.Web);

    private static ChannelPostUpdateOutboxPayload DeserializeUpdate(string payload) =>
        // The outbox writes camelCase (JsonSerializerDefaults.Web); the default options would silently bind Revision
        // to 0 and make the worker treat a fresh edit as stale.
        System.Text.Json.JsonSerializer.Deserialize<ChannelPostUpdateOutboxPayload>(payload, _payloadJson)!;

    private static string UpdateCaptionHash(string payload) => DeserializeUpdate(payload).CaptionHash;

    private static async Task<Guid> SeedPublishedProductAsync(CrmApiFactory factory, Guid tenantId)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var now = DateTimeOffset.UtcNow;
        var globalCategoryId = await db.GlobalCategories
            .Where(category => category.Slug == "other-products")
            .Select(category => category.Id)
            .SingleAsync();

        var product = new Product
        {
            Id = Guid.NewGuid(),
            TenantId = tenantId,
            GlobalCategoryId = globalCategoryId,
            Name = "کتان سفید",
            Description = "دوخت دستی",
            Price = 500_000m,
            Stock = 5,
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

        await db.SaveChangesAsync();
        return product.Id;
    }

    private static async Task<T> ReadPostAsync<T>(
        CrmApiFactory factory,
        Guid tenantId,
        Guid productId,
        Func<ChannelPost, T> read)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        var post = await db.ChannelPosts.AsNoTracking().SingleAsync(candidate => candidate.ProductId == productId);
        return read(post);
    }

    private static async Task<List<OutboxMessage>> ReadOutboxAsync(CrmApiFactory factory, Guid tenantId)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await db.OutboxMessages
            .AsNoTracking()
            .Where(message => message.Type == OutboxEventTypes.ChannelPostUpdate)
            .ToListAsync();
    }

    private static async Task<ChannelDispatchResult> RunWorkerAsync(
        CrmApiFactory factory,
        Guid tenantId,
        Func<ChannelPostWorker, CrmDbContext, Task<ChannelDispatchResult>> run)
    {
        await using var scope = factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var worker = scope.ServiceProvider.GetRequiredService<ChannelPostWorker>();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await run(worker, db);
    }
}
