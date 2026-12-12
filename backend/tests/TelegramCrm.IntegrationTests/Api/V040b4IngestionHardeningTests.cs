using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Api.Endpoints;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Features;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.4.0 lane B4 — regressions for the independent pre-review of lanes B1/B2: the concurrent-album race that
/// silently dropped a photo (C1), the lost draft-counter increment (M5) and the missing feature-flag gate (H1).
/// </summary>
/// <remarks>
/// The race tests fire the real webhook endpoint concurrently through <see cref="CrmApiFactory"/>, so each request
/// gets its own <see cref="CrmDbContext"/> scope exactly like production. Every assertion afterwards is read from
/// PostgreSQL through <see cref="CrmDbContext"/>.
/// </remarks>
public sealed class V040b4IngestionHardeningTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public V040b4IngestionHardeningTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task ConcurrentAlbumItems_BothPhotosSurvive_AndOneSessionStaysOpen()
    {
        var chatId = ChatIdFor(94201);
        var merchant = await SetupConnectedAsync(94201);

        // Two items of one album arriving as two parallel deliveries: before the fix both saw «no open session»,
        // both inserted, and the filtered unique index rejected the loser — rolling back its draft media and its
        // outbox row while the webhook still answered 200.
        var responses = await Task.WhenAll(
            PostWebhookAsync(AlbumUpdate(1201, "album-race", chatId)),
            PostWebhookAsync(AlbumUpdate(1202, "album-race", chatId)));

        foreach (var response in responses)
        {
            Assert.True(
                response.StatusCode == HttpStatusCode.OK,
                $"webhook must still answer 200: {await V040TestSupport.DescribeAsync(response)}");
            response.Dispose();
        }

        var draft = Assert.Single(await ReadDraftsAsync(merchant.TenantId));
        Assert.Equal(2, draft.SourceMessageIds.Length);
        Assert.Contains(1201, draft.SourceMessageIds);
        Assert.Contains(1202, draft.SourceMessageIds);

        var media = ChannelMediaJson.Deserialize(draft.MediaJson);
        Assert.Equal(2, media.Count);
        Assert.Contains(media, entry => entry.FileId == "photo-1201");
        Assert.Contains(media, entry => entry.FileId == "photo-1202");

        var session = Assert.Single(await ReadSessionsAsync(merchant.TenantId));
        Assert.Equal(IngestionSession.StatusOpen, session.Status);
        Assert.Equal(1, session.DraftCount);

        // Each accepted album item schedules its own debounced finalisation, but every row must point at the one
        // merged draft — nothing was rolled back and no second draft was announced.
        var queued = await ReadIngestOutboxAsync(merchant.TenantId);
        Assert.NotEmpty(queued);
        Assert.All(
            queued,
            message => Assert.Equal(draft.Id, JsonSerializer.Deserialize<ChannelIngestOutboxPayload>(message.Payload, _json)!.DraftId));
    }

    [PostgresFact]
    public async Task ConcurrentPosts_WithSeparateGroups_KeepBothDraftsAndBothCounters()
    {
        var chatId = ChatIdFor(94202);
        var merchant = await SetupConnectedAsync(94202);

        var responses = await Task.WhenAll(
            PostWebhookAsync(AlbumUpdate(1211, "album-a", chatId)),
            PostWebhookAsync(AlbumUpdate(1212, "album-b", chatId)));

        foreach (var response in responses)
        {
            Assert.True(
                response.StatusCode == HttpStatusCode.OK,
                $"webhook must still answer 200: {await V040TestSupport.DescribeAsync(response)}");
            response.Dispose();
        }

        var drafts = await ReadDraftsAsync(merchant.TenantId);
        Assert.Equal(2, drafts.Count);
        Assert.Contains(drafts, draft => draft.FirstMessageId == 1211);
        Assert.Contains(drafts, draft => draft.FirstMessageId == 1212);

        // The counter is a shared row: a read-modify-write on it lost one increment even when both inserts landed.
        var session = Assert.Single(await ReadSessionsAsync(merchant.TenantId));
        Assert.Equal(2, session.DraftCount);

        Assert.Equal(2, (await ReadIngestOutboxAsync(merchant.TenantId)).Count);
    }

    [PostgresFact]
    public async Task ReplayOfTheSameAlbumItem_IsSuccess_AndCreatesNoSecondDraft()
    {
        var chatId = ChatIdFor(94203);
        var merchant = await SetupConnectedAsync(94203);

        using var first = await PostWebhookAsync(AlbumUpdate(1221, "album-replay", chatId));
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);

        using var replay = await PostWebhookAsync(AlbumUpdate(1221, "album-replay", chatId));
        Assert.True(
            replay.StatusCode == HttpStatusCode.OK,
            $"a redelivery must be a silent success: {await V040TestSupport.DescribeAsync(replay)}");

        var draft = Assert.Single(await ReadDraftsAsync(merchant.TenantId));
        Assert.Single(draft.SourceMessageIds);
        Assert.Single(ChannelMediaJson.Deserialize(draft.MediaJson));
        Assert.Single(await ReadIngestOutboxAsync(merchant.TenantId));

        var session = Assert.Single(await ReadSessionsAsync(merchant.TenantId));
        Assert.Equal(1, session.DraftCount);
    }

    [PostgresFact]
    public async Task FlagOff_WebhookIsStill200_ButWritesNothingAndFetchesNoMedia()
    {
        var chatId = ChatIdFor(94204);
        var merchant = await SetupConnectedAsync(94204);
        await DisableIngestionAsync(merchant);

        _factory.MediaFetcher.Reset();

        using var response = await PostWebhookAsync(AlbumUpdate(1231, "album-off", chatId));

        Assert.True(
            response.StatusCode == HttpStatusCode.OK,
            $"Telegram must not be told to retry: {await V040TestSupport.DescribeAsync(response)}");

        Assert.Empty(await ReadDraftsAsync(merchant.TenantId));
        Assert.Empty(await ReadIngestOutboxAsync(merchant.TenantId));
        Assert.Empty(await ReadSessionsAsync(merchant.TenantId));
        Assert.Equal(0, _factory.MediaFetcher.CallCount);
    }

    [PostgresFact]
    public async Task FlagOff_FinalizerDoesNothing_AndTouchesNoMedia()
    {
        var chatId = ChatIdFor(94205);
        var merchant = await SetupConnectedAsync(94205);

        using var post = await PostWebhookAsync(AlbumUpdate(1241, "album-late", chatId));
        Assert.Equal(HttpStatusCode.OK, post.StatusCode);

        var draft = Assert.Single(await ReadDraftsAsync(merchant.TenantId));
        await DisableIngestionAsync(merchant);
        _factory.MediaFetcher.Reset();

        using (var scope = _factory.Services.CreateScope())
        {
            var finalizer = scope.ServiceProvider.GetRequiredService<ChannelDraftFinalizer>();
            await finalizer.FinalizeAsync(draft.Id);
        }

        var after = await ReadDraftAsync(merchant.TenantId, draft.Id);
        Assert.Equal(ProductDraft.StatusCollecting, after!.Status);
        Assert.Equal(0, _factory.MediaFetcher.CallCount);
        Assert.Equal(0, await WithDbAsync(merchant.TenantId, db => db.Products.CountAsync()));
    }

    [PostgresFact]
    public async Task FlagOff_ExpirySweepLeavesDraftAndSessionAlone()
    {
        var chatId = ChatIdFor(94206);
        var merchant = await SetupConnectedAsync(94206);

        using var post = await PostWebhookAsync(AlbumUpdate(1251, "album-sweep", chatId));
        Assert.Equal(HttpStatusCode.OK, post.StatusCode);

        var draftId = Assert.Single(await ReadDraftsAsync(merchant.TenantId)).Id;

        await WithDbAsync(merchant.TenantId, async db =>
        {
            var draft = await db.ProductDrafts.FirstAsync(candidate => candidate.Id == draftId);
            draft.ExpiresAt = DateTimeOffset.UtcNow.AddMinutes(-5);

            var session = await db.IngestionSessions.FirstAsync(row => row.Status == IngestionSession.StatusOpen);
            session.CreatedAt = DateTimeOffset.UtcNow.Subtract(TimeSpan.FromHours(72));
            session.UpdatedAt = session.CreatedAt;

            return await db.SaveChangesAsync();
        });

        await DisableIngestionAsync(merchant);

        using var scope = _factory.Services.CreateScope();
        var processor = scope.ServiceProvider.GetRequiredService<ChannelDraftExpiryProcessor>();
        var result = await processor.ProcessBatchAsync();

        Assert.Equal(0, result.ExpiredDrafts);
        Assert.Equal(0, result.ClosedSessions);
        Assert.Equal(ProductDraft.StatusCollecting, (await ReadDraftAsync(merchant.TenantId, draftId))!.Status);

        var session = Assert.Single(await ReadSessionsAsync(merchant.TenantId));
        Assert.Equal(IngestionSession.StatusOpen, session.Status);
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

    private async Task<MerchantTestClient> SetupConnectedAsync(long telegramUserId)
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId);
        await V040TestSupport.EnableFlagsAsync(merchant, FeatureFlagKeys.ChannelIngestion);

        _factory.ChatLookup.ChannelInfo = new TelegramChannelInfo(
            ChatIdFor(telegramUserId),
            "demo_channel",
            "Demo Channel",
            true);
        _factory.MediaFetcher.Reset();

        using var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/channel/connect", UriKind.Relative),
            new { chatId = ChatIdFor(telegramUserId) });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        return merchant;
    }

    private static async Task DisableIngestionAsync(MerchantTestClient merchant)
    {
        // v0.5.0 shops start with every flag on, and the dependency graph is validated against the resulting map, so
        // the channel chain has to come down in one write: captionSync → publishing → ingestion.
        await V040TestSupport.DisableFlagsAsync(
            merchant,
            FeatureFlagKeys.ChannelCaptionSync,
            FeatureFlagKeys.ChannelPublishing,
            FeatureFlagKeys.ChannelIngestion);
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

    private Task<List<IngestionSession>> ReadSessionsAsync(Guid tenantId) =>
        WithDbAsync(tenantId, db => db.IngestionSessions
            .IgnoreQueryFilters()
            .Where(session => session.TenantId == tenantId)
            .ToListAsync());

    private Task<List<OutboxMessage>> ReadIngestOutboxAsync(Guid tenantId) =>
        WithDbAsync(tenantId, db => db.OutboxMessages
            .IgnoreQueryFilters()
            .Where(message => message.TenantId == tenantId && message.Type == OutboxEventTypes.ChannelIngest)
            .ToListAsync());

    private async Task<T> WithDbAsync<T>(Guid tenantId, Func<CrmDbContext, Task<T>> action)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        return await action(scope.ServiceProvider.GetRequiredService<CrmDbContext>());
    }
}
