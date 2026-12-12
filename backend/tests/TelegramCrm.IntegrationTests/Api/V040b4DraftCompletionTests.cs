using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Api.Endpoints;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Features;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.Infrastructure.Telegram;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.4.0 lane B4 — draft completion must be one unit of work (H4). The pre-review found that the product was
/// committed before the images and the <c>completed</c> status, so a failure in between left a live product with no
/// images and a draft that still looked completable; pressing Complete again created a second product.
/// </summary>
public sealed class V040b4DraftCompletionTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public V040b4DraftCompletionTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task ImageWriteFailure_RollsBackTheProduct_AndLeavesTheDraftReady()
    {
        var chatId = ChatIdFor(94301);
        var merchant = await SetupReadyDraftAsync(94301, 1301, "album-atomic", chatId);
        var draft = Assert.Single(await ReadDraftsAsync(merchant.TenantId));

        // A storage path the ProductImages column cannot hold: the product insert and the image insert are now one
        // commit, so the image failure must take the product with it.
        var oversized = new string('x', 600);
        await WithDbAsync(merchant.TenantId, async db =>
        {
            var target = await db.ProductDrafts.FirstAsync(candidate => candidate.Id == draft.Id);
            var media = ChannelMediaJson.Deserialize(target.MediaJson)
                .Select(entry => entry with { StoragePath = oversized })
                .ToList();
            target.MediaJson = ChannelMediaJson.Serialize(media);
            return await db.SaveChangesAsync();
        });

        using var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/channel/drafts/complete", UriKind.Relative),
            new { ids = new[] { draft.Id } });

        Assert.True(
            response.StatusCode == HttpStatusCode.OK,
            $"completion is partial by design: {await V040TestSupport.DescribeAsync(response)}");

        var result = await response.Content.ReadFromJsonAsync<CompleteDraftsResult>(_json);
        Assert.Empty(result!.Completed);
        var failure = Assert.Single(result.Failed);
        Assert.Equal(draft.Id, failure.DraftId);

        Assert.Equal(0, await WithDbAsync(merchant.TenantId, db => db.Products
            .IgnoreQueryFilters()
            .CountAsync(product => product.TenantId == merchant.TenantId)));
        Assert.Equal(0, await WithDbAsync(merchant.TenantId, db => db.ProductImages
            .IgnoreQueryFilters()
            .CountAsync(image => image.TenantId == merchant.TenantId)));

        var after = await ReadDraftAsync(merchant.TenantId, draft.Id);
        Assert.Equal(ProductDraft.StatusReady, after!.Status);
        Assert.Null(after.ProductId);
    }

    [PostgresFact]
    public async Task Completion_SucceedsOnce_AndARepeatReturnsTheSameProduct()
    {
        var chatId = ChatIdFor(94302);
        var merchant = await SetupReadyDraftAsync(94302, 1311, "album-once", chatId);
        var draft = Assert.Single(await ReadDraftsAsync(merchant.TenantId));

        using var first = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/channel/drafts/complete", UriKind.Relative),
            new { ids = new[] { draft.Id } });

        Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        var firstResult = await first.Content.ReadFromJsonAsync<CompleteDraftsResult>(_json);
        var completed = Assert.Single(firstResult!.Completed);
        Assert.Empty(firstResult.Failed);

        var stored = await ReadDraftAsync(merchant.TenantId, draft.Id);
        Assert.Equal(ProductDraft.StatusCompleted, stored!.Status);
        Assert.Equal(completed.ProductId, stored.ProductId);

        var images = await WithDbAsync(merchant.TenantId, db => db.ProductImages
            .IgnoreQueryFilters()
            .CountAsync(image => image.ProductId == completed.ProductId));
        Assert.Equal(1, images);

        // Pressing Complete again must be idempotent: the same product id, no second product, no 422 draft_not_ready.
        using var second = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/channel/drafts/complete", UriKind.Relative),
            new { ids = new[] { draft.Id } });

        Assert.True(
            second.StatusCode == HttpStatusCode.OK,
            $"a repeat must be a success: {await V040TestSupport.DescribeAsync(second)}");

        var secondResult = await second.Content.ReadFromJsonAsync<CompleteDraftsResult>(_json);
        var repeated = Assert.Single(secondResult!.Completed);
        Assert.Empty(secondResult.Failed);
        Assert.Equal(completed.ProductId, repeated.ProductId);

        var products = await WithDbAsync(merchant.TenantId, db => db.Products
            .IgnoreQueryFilters()
            .Where(product => product.TenantId == merchant.TenantId && product.Name == "محصول آزمایشی")
            .ToListAsync());

        Assert.Single(products);
    }

    private static long ChatIdFor(long seed) => -1_000_000_000_000L - seed;

    private static object AlbumUpdate(int messageId, string groupId, long chatId) => new
    {
        update_id = messageId,
        channel_post = new
        {
            message_id = messageId,
            media_group_id = groupId,
            caption = "محصول آزمایشی\n۱٬۲۰۰٬۰۰۰ تومان",
            chat = new { id = chatId, type = "channel", username = "demo_channel", title = "Demo Channel" },
            photo = new[]
            {
                new { file_id = $"photo-{messageId}", file_unique_id = $"u{messageId}", width = 1280, height = 960 },
            },
        },
    };

    private async Task<MerchantTestClient> SetupReadyDraftAsync(
        long telegramUserId,
        int messageId,
        string groupId,
        long chatId)
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId);
        await V040TestSupport.EnableFlagsAsync(merchant, FeatureFlagKeys.ChannelIngestion);

        _factory.ChatLookup.ChannelInfo = new TelegramChannelInfo(
            chatId,
            "demo_channel",
            "Demo Channel",
            true);
        _factory.MediaFetcher.Reset();

        using (var connect = await merchant.Client.PostAsJsonAsync(
                   new Uri("/api/v1/merchant/channel/connect", UriKind.Relative),
                   new { chatId }))
        {
            Assert.Equal(HttpStatusCode.OK, connect.StatusCode);
        }

        using (var post = await PostWebhookAsync(AlbumUpdate(messageId, groupId, chatId)))
        {
            Assert.Equal(HttpStatusCode.OK, post.StatusCode);
        }

        await Task.Delay(TimeSpan.FromMilliseconds(2300));

        var processor = _factory.Services.GetRequiredService<OutboxProcessor>();
        while (await processor.ProcessBatchAsync() > 0)
        {
        }

        var draft = Assert.Single(await ReadDraftsAsync(merchant.TenantId));
        Assert.Equal(ProductDraft.StatusReady, draft.Status);
        Assert.False(string.IsNullOrWhiteSpace(Assert.Single(ChannelMediaJson.Deserialize(draft.MediaJson)).StoragePath));

        var categoryId = await CreateCategoryAsync(merchant);
        using var patch = await merchant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/channel/drafts/{draft.Id}", UriKind.Relative),
            new { categoryId });

        Assert.Equal(HttpStatusCode.OK, patch.StatusCode);
        return merchant;
    }

    private static async Task<string> CreateCategoryAsync(MerchantTestClient merchant)
    {
        using var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories/", UriKind.Relative),
            new { name = "دسته آزمایشی", slug = $"cat-{Guid.NewGuid():N}"[..20] });

        Assert.True(
            response.StatusCode is HttpStatusCode.OK or HttpStatusCode.Created,
            await response.Content.ReadAsStringAsync());

        var category = await response.Content.ReadFromJsonAsync<JsonElement>(_json);
        return category.GetProperty("id").GetString()!;
    }

    private async Task<HttpResponseMessage> PostWebhookAsync(object update)
    {
        using var client = _factory.CreateClient();
        using var request = new HttpRequestMessage(
            HttpMethod.Post,
            new Uri("/api/v1/telegram/webhook", UriKind.Relative))
        {
            Content = JsonContent.Create(update),
        };

        request.Headers.Add(TelegramWebhookEndpoints.SecretTokenHeader, CrmApiFactory.WebhookSecret);
        return await client.SendAsync(request);
    }

    private Task<List<ProductDraft>> ReadDraftsAsync(Guid tenantId) =>
        WithDbAsync(tenantId, db => db.ProductDrafts
            .IgnoreQueryFilters()
            .Where(draft => draft.TenantId == tenantId)
            .OrderBy(draft => draft.Seq)
            .ToListAsync());

    private Task<ProductDraft?> ReadDraftAsync(Guid tenantId, Guid id) =>
        WithDbAsync(tenantId, db => db.ProductDrafts
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(draft => draft.Id == id && draft.TenantId == tenantId));

    private async Task<T> WithDbAsync<T>(Guid tenantId, Func<CrmDbContext, Task<T>> action)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        return await action(scope.ServiceProvider.GetRequiredService<CrmDbContext>());
    }
}
