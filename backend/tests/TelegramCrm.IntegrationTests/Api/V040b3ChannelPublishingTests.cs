using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Features;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.Infrastructure.Telegram;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.4.0 lane B3 — shop → channel publishing and live caption sync: the idempotent 202 enqueue, the
/// revision-ordered worker, the caption-hash guard, permission handling, the six-attempt retry budget and
/// tenant isolation (v0.4.0-contract §5).
/// </summary>
/// <remarks>
/// The Bot API is replaced by <see cref="FakeTelegramBotSender"/> and <see cref="FakeTelegramChatLookup"/>, and the
/// outbox worker is disabled in the fixture, so each test drains the processor explicitly. Assertions are taken
/// from PostgreSQL through <see cref="CrmDbContext"/> or over HTTP — never from an in-memory side effect.
/// </remarks>
public sealed class V040b3ChannelPublishingTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    /// <summary>The message id <see cref="FakeTelegramBotSender"/> hands out for a single-message post.</summary>
    private static readonly int[] _firstMessageIds = [10_001];

    private readonly CrmApiFactory _factory;

    public V040b3ChannelPublishingTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task Publish_QueuesExactlyOneRow_AndReturns202()
    {
        var merchant = await SetupConnectedAsync(95001);
        var productId = await SeedProductAsync(merchant.TenantId, "کتان لوکس");
        var before = await CountOutboxAsync(merchant.TenantId, OutboxEventTypes.ChannelPostPublish);

        using var response = await PublishAsync(merchant, productId, Key());

        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        var body = await V040TestSupport.ReadJsonAsync(response);
        Assert.True(body.GetProperty("queued").GetBoolean());
        Assert.Equal(
            before + 1,
            await CountOutboxAsync(merchant.TenantId, OutboxEventTypes.ChannelPostPublish));

        // Nothing has reached Telegram yet: publishing only enqueues.
        Assert.DoesNotContain(_factory.TelegramSender.ChannelPostSends, send => send.ChatId == ChatIdFor(95001));
    }

    [PostgresFact]
    public async Task Publish_Replay_SameKey_ReturnsStoredResponse_AndQueuesNothing()
    {
        var merchant = await SetupConnectedAsync(95002);
        var productId = await SeedProductAsync(merchant.TenantId, "کتان طرح‌دار");
        var key = Key();

        using var first = await PublishAsync(merchant, productId, key);
        Assert.Equal(HttpStatusCode.Accepted, first.StatusCode);
        var firstBody = await first.Content.ReadAsStringAsync();

        using var replay = await PublishAsync(merchant, productId, key);
        var replayBody = await replay.Content.ReadAsStringAsync();

        Assert.Equal(HttpStatusCode.Accepted, replay.StatusCode);
        Assert.Equal(firstBody, replayBody);
        Assert.Equal("true", Assert.Single(replay.Headers.GetValues("Idempotent-Replay")));
        Assert.Equal(1, await CountOutboxAsync(merchant.TenantId, OutboxEventTypes.ChannelPostPublish));
    }

    [PostgresFact]
    public async Task Publish_ReusesKey_ForDifferentPayload_Returns409()
    {
        var merchant = await SetupConnectedAsync(95003);
        var firstProduct = await SeedProductAsync(merchant.TenantId, "کتان اول");
        var secondProduct = await SeedProductAsync(merchant.TenantId, "کتان دوم");
        var key = Key();

        using var first = await PublishAsync(merchant, firstProduct, key);
        Assert.Equal(HttpStatusCode.Accepted, first.StatusCode);

        using var reused = await PublishAsync(merchant, secondProduct, key);

        Assert.Equal(HttpStatusCode.Conflict, reused.StatusCode);
        Assert.Contains(
            "idempotency_key_reused",
            await reused.Content.ReadAsStringAsync(),
            StringComparison.Ordinal);
        Assert.Equal(1, await CountOutboxAsync(merchant.TenantId, OutboxEventTypes.ChannelPostPublish));
    }

    [PostgresFact]
    public async Task Publish_FlagOff_Returns403_AndQueuesNothing()
    {
        var merchant = await SetupAsync(95004, publishing: false);
        var productId = await SeedProductAsync(merchant.TenantId, "کتان غیرفعال");

        using var response = await PublishAsync(merchant, productId, Key());

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Contains("feature_disabled", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        Assert.Equal(0, await CountOutboxAsync(merchant.TenantId, OutboxEventTypes.ChannelPostPublish));
    }

    [PostgresFact]
    public async Task Publish_WithoutActiveLink_Returns409()
    {
        var merchant = await SetupAsync(95005);
        var productId = await SeedProductAsync(merchant.TenantId, "کتان بی‌کانال");

        using var response = await PublishAsync(merchant, productId, Key());

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Contains("channel_not_connected", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        Assert.Equal(0, await CountOutboxAsync(merchant.TenantId, OutboxEventTypes.ChannelPostPublish));
    }

    [PostgresFact]
    public async Task Publish_ForeignProduct_IsMaskedAs404()
    {
        var owner = await SetupConnectedAsync(95006);
        var foreign = await SetupConnectedAsync(95007);
        var foreignProduct = await SeedProductAsync(foreign.TenantId, "کتان دیگری");

        using var response = await PublishAsync(owner, foreignProduct, Key());

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Contains("product_not_found", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        Assert.Equal(0, await CountOutboxAsync(owner.TenantId, OutboxEventTypes.ChannelPostPublish));
        Assert.Equal(0, await CountOutboxAsync(foreign.TenantId, OutboxEventTypes.ChannelPostPublish));
    }

    [PostgresFact]
    public async Task Worker_Publishes_StoresOrderedMessageIds_AndTheRevision()
    {
        var merchant = await SetupConnectedAsync(95008);
        var productId = await SeedProductAsync(merchant.TenantId, "کتان منتشرشدنی");
        var chatId = ChatIdFor(95008);
        var sendsBefore = _factory.TelegramSender.ChannelPostSends.Count;

        using var publish = await PublishAsync(merchant, productId, Key());
        Assert.Equal(HttpStatusCode.Accepted, publish.StatusCode);

        await DrainOutboxAsync();

        var post = Assert.Single(await ReadPostsAsync(merchant.TenantId, productId));
        Assert.Equal(chatId, post.ChatId);
        Assert.Equal(ChannelPost.StatusPublished, post.Status);
        Assert.Equal(_firstMessageIds, post.MessageIds);
        Assert.Equal(64, post.CaptionHash.Length);
        Assert.Null(post.MediaGroupId);
        Assert.Null(post.LastError);

        var send = Assert.Single(_factory.TelegramSender.ChannelPostSends.Skip(sendsBefore));
        Assert.Equal(chatId, send.ChatId);
        Assert.Empty(send.FileNames);

        var read = await merchant.Client.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/merchant/channel/posts?productId={productId}", UriKind.Relative),
            _json);

        Assert.Equal("published", read.GetProperty("status").GetString());
        Assert.Equal(10_001, Assert.Single(read.GetProperty("messageIds").EnumerateArray()).GetInt32());
    }

    [PostgresFact]
    public async Task Worker_SecondPublish_EditsInsteadOfPostingAgain()
    {
        var merchant = await SetupConnectedAsync(95009);
        var productId = await SeedProductAsync(merchant.TenantId, "کتان تکراری");
        var chatId = ChatIdFor(95009);
        var sendsBefore = _factory.TelegramSender.ChannelPostSends.Count;
        var editsBefore = _factory.TelegramSender.ChannelEdits.Count;

        using var first = await PublishAsync(merchant, productId, Key());
        Assert.Equal(HttpStatusCode.Accepted, first.StatusCode);
        await DrainOutboxAsync();

        // A second publish click for the same, unchanged revision must never create a second channel post.
        using var second = await PublishAsync(merchant, productId, Key());
        Assert.Equal(HttpStatusCode.Accepted, second.StatusCode);
        await DrainOutboxAsync();

        Assert.Single(await ReadPostsAsync(merchant.TenantId, productId));
        var sends = _factory.TelegramSender.ChannelPostSends.Skip(sendsBefore).ToList();
        Assert.Single(sends);
        Assert.Equal(chatId, sends[0].ChatId);

        // The caption is byte-identical, so the worker stops at the hash guard instead of editing.
        Assert.Empty(_factory.TelegramSender.ChannelEdits.Skip(editsBefore));
    }

    [PostgresFact]
    public async Task CaptionSyncOff_PriceChange_QueuesNothing()
    {
        var merchant = await SetupConnectedAsync(95010, captionSync: false);
        var productId = await SeedProductAsync(merchant.TenantId, "کتان بی‌سینک");

        using var publish = await PublishAsync(merchant, productId, Key());
        Assert.Equal(HttpStatusCode.Accepted, publish.StatusCode);
        await DrainOutboxAsync();

        using var patch = await PatchPriceAsync(merchant, productId, 75m);
        Assert.Equal(HttpStatusCode.OK, patch.StatusCode);

        Assert.Equal(0, await CountOutboxAsync(merchant.TenantId, OutboxEventTypes.ChannelPostUpdate));
    }

    [PostgresFact]
    public async Task CaptionSyncOn_PriceChange_QueuesOneUpdate_AndWorkerEditsOnce()
    {
        var merchant = await SetupConnectedAsync(95011, captionSync: true);
        var productId = await SeedProductAsync(merchant.TenantId, "کتان همگام");
        var chatId = ChatIdFor(95011);
        var editsBefore = _factory.TelegramSender.ChannelEdits.Count;

        using var publish = await PublishAsync(merchant, productId, Key());
        Assert.Equal(HttpStatusCode.Accepted, publish.StatusCode);
        await DrainOutboxAsync();
        var published = Assert.Single(await ReadPostsAsync(merchant.TenantId, productId));

        using var patch = await PatchPriceAsync(merchant, productId, 80m);
        Assert.Equal(HttpStatusCode.OK, patch.StatusCode);

        // One price change, one queued update, one edit.
        Assert.Equal(1, await CountOutboxAsync(merchant.TenantId, OutboxEventTypes.ChannelPostUpdate));

        await DrainOutboxAsync();

        var edit = Assert.Single(_factory.TelegramSender.ChannelEdits.Skip(editsBefore));
        Assert.Equal(chatId, edit.ChatId);
        Assert.Equal(10_001, edit.MessageId);

        var edited = Assert.Single(await ReadPostsAsync(merchant.TenantId, productId));
        Assert.Equal(ChannelPost.StatusEdited, edited.Status);
        Assert.True(edited.PublishedRevision > published.PublishedRevision);
        Assert.NotEqual(published.CaptionHash, edited.CaptionHash);
    }

    [PostgresFact]
    public async Task CaptionSync_TwoRapidChanges_QueueTwoRows_ButEditOnce()
    {
        var merchant = await SetupConnectedAsync(95019, captionSync: true);
        var productId = await SeedProductAsync(merchant.TenantId, "کتان پرتلاطم");
        var editsBefore = _factory.TelegramSender.ChannelEdits.Count;

        using var publish = await PublishAsync(merchant, productId, Key());
        Assert.Equal(HttpStatusCode.Accepted, publish.StatusCode);
        await DrainOutboxAsync();

        using (var first = await PatchPriceAsync(merchant, productId, 80m))
        {
            Assert.Equal(HttpStatusCode.OK, first.StatusCode);
        }

        using (var second = await PatchPriceAsync(merchant, productId, 90m))
        {
            Assert.Equal(HttpStatusCode.OK, second.StatusCode);
        }

        // Two revisions were queued (neither carried an equal-or-newer one yet), but the worker rebuilds the caption
        // from the live product, so the second delivery finds an identical caption and stops at the hash guard.
        Assert.Equal(2, await CountOutboxAsync(merchant.TenantId, OutboxEventTypes.ChannelPostUpdate));

        await DrainOutboxAsync();

        Assert.Single(_factory.TelegramSender.ChannelEdits.Skip(editsBefore));
    }

    [PostgresFact]
    public async Task CaptionSync_UnchangedCaption_IsSkipped()
    {
        var merchant = await SetupConnectedAsync(95012, captionSync: true);
        var productId = await SeedProductAsync(merchant.TenantId, "کتان ثابت");
        var editsBefore = _factory.TelegramSender.ChannelEdits.Count;

        using var publish = await PublishAsync(merchant, productId, Key());
        Assert.Equal(HttpStatusCode.Accepted, publish.StatusCode);
        await DrainOutboxAsync();
        var live = Assert.Single(await ReadPostsAsync(merchant.TenantId, productId));

        // Re-queue the revision that is already live: the worker must compare the hash and stop before any API call.
        await WithDbAsync(merchant.TenantId, async db =>
        {
            await db.OutboxMessages.AddAsync(new OutboxMessage
            {
                Type = OutboxEventTypes.ChannelPostUpdate,
                Payload = JsonSerializer.Serialize(
                    new ChannelPostUpdateOutboxPayload(productId, live.PublishedRevision, live.CaptionHash),
                    _json),
                OccurredAt = DateTimeOffset.UtcNow,
                NextAttemptAt = DateTimeOffset.UtcNow,
                TenantId = merchant.TenantId,
            });

            return await db.SaveChangesAsync();
        });

        await DrainOutboxAsync();

        Assert.Empty(_factory.TelegramSender.ChannelEdits.Skip(editsBefore));
        Assert.Equal(
            live.PublishedRevision,
            Assert.Single(await ReadPostsAsync(merchant.TenantId, productId)).PublishedRevision);
    }

    [PostgresFact]
    public async Task StaleRevision_NeverOverwritesANewerOne()
    {
        var merchant = await SetupConnectedAsync(95013, captionSync: true);
        var productId = await SeedProductAsync(merchant.TenantId, "کتان کهنه");
        var editsBefore = _factory.TelegramSender.ChannelEdits.Count;

        using var publish = await PublishAsync(merchant, productId, Key());
        Assert.Equal(HttpStatusCode.Accepted, publish.StatusCode);
        await DrainOutboxAsync();
        var live = Assert.Single(await ReadPostsAsync(merchant.TenantId, productId));

        // Move the post strictly past revision 0 first: only then does an older revision exist to be refused.
        using (var patch = await PatchPriceAsync(merchant, productId, 65m))
        {
            Assert.Equal(HttpStatusCode.OK, patch.StatusCode);
        }

        await DrainOutboxAsync();
        live = Assert.Single(await ReadPostsAsync(merchant.TenantId, productId));
        Assert.True(live.PublishedRevision >= 1);

        // The legitimate bump above produced a real edit; the stale-event assertion measures from here.
        var editsAfterBump = _factory.TelegramSender.ChannelEdits.Count;

        // An update that carries an older revision and a stale hash must not touch the live post.
        await WithDbAsync(merchant.TenantId, async db =>
        {
            await db.OutboxMessages.AddAsync(new OutboxMessage
            {
                Type = OutboxEventTypes.ChannelPostUpdate,
                Payload = JsonSerializer.Serialize(
                    new ChannelPostUpdateOutboxPayload(productId, live.PublishedRevision - 1, new string('a', 64)),
                    _json),
                OccurredAt = DateTimeOffset.UtcNow,
                NextAttemptAt = DateTimeOffset.UtcNow,
                TenantId = merchant.TenantId,
            });

            return await db.SaveChangesAsync();
        });

        await DrainOutboxAsync();

        Assert.Empty(_factory.TelegramSender.ChannelEdits.Skip(editsAfterBump));
        var unchanged = Assert.Single(await ReadPostsAsync(merchant.TenantId, productId));
        Assert.Equal(live.PublishedRevision, unchanged.PublishedRevision);
        Assert.Equal(live.CaptionHash, unchanged.CaptionHash);
    }

    [PostgresFact]
    public async Task Worker_WithoutChannelRights_MarksFailed_AndSendsNothing()
    {
        var merchant = await SetupConnectedAsync(95014);
        var productId = await SeedProductAsync(merchant.TenantId, "کتان ممنوع");
        var chatId = ChatIdFor(95014);
        var sendsBefore = _factory.TelegramSender.ChannelPostSends.Count;

        _factory.ChatLookup.IsChannelAdmin = false;
        try
        {
            using var publish = await PublishAsync(merchant, productId, Key());
            Assert.Equal(HttpStatusCode.Accepted, publish.StatusCode);

            await DrainOutboxAsync();
        }
        finally
        {
            _factory.ChatLookup.IsChannelAdmin = true;
        }

        Assert.Contains(chatId, _factory.ChatLookup.MemberChecks);
        Assert.Empty(_factory.TelegramSender.ChannelPostSends.Skip(sendsBefore));

        var post = Assert.Single(await ReadPostsAsync(merchant.TenantId, productId));
        Assert.Equal(ChannelPost.StatusFailed, post.Status);
        Assert.Equal(ChannelPost.ErrorPermissionDenied, post.LastError);
        Assert.Empty(post.MessageIds);
    }

    [PostgresFact]
    public async Task Worker_AdoptsTheBareSentinelRow_InsteadOfLeavingTwo()
    {
        var merchant = await SetupConnectedAsync(95041);
        var productId = await SeedProductAsync(merchant.TenantId, "کتان بی‌چت");
        var chatId = ChatIdFor(95041);

        // A terminal failure recorded before the chat was known leaves a ChatId = 0 sentinel.
        await WithDbAsync(merchant.TenantId, async db =>
        {
            db.ChannelPosts.Add(new ChannelPost
            {
                TenantId = merchant.TenantId,
                ProductId = productId,
                ChatId = 0,
                MessageIds = [],
                MediaGroupId = null,
                PublishedRevision = 0,
                CaptionHash = ChannelPublishCaptionBuilder.Hash(string.Empty),
                Status = ChannelPost.StatusFailed,
                LastError = ChannelPost.ErrorPermissionDenied,
            });
            return await db.SaveChangesAsync();
        });

        _factory.ChatLookup.IsChannelAdmin = false;
        try
        {
            using var publish = await PublishAsync(merchant, productId, Key());
            Assert.Equal(HttpStatusCode.Accepted, publish.StatusCode);

            await DrainOutboxAsync();
        }
        finally
        {
            _factory.ChatLookup.IsChannelAdmin = true;
        }

        var post = Assert.Single(await ReadPostsAsync(merchant.TenantId, productId));
        Assert.Equal(chatId, post.ChatId);
        Assert.Equal(ChannelPost.StatusFailed, post.Status);
        Assert.Equal(ChannelPost.ErrorPermissionDenied, post.LastError);
    }

    [PostgresFact]
    public async Task Worker_SixFailures_MarkFailed_AndStopRetrying()
    {
        var merchant = await SetupConnectedAsync(95015);
        var productId = await SeedProductAsync(merchant.TenantId, "کتان خراب");
        var sendsBefore = _factory.TelegramSender.ChannelPostSends.Count;

        _factory.TelegramSender.ChannelFailure = new DomainException(
            "channel_send_failed",
            "simulated Bot API failure");
        try
        {
            using var publish = await PublishAsync(merchant, productId, Key());
            Assert.Equal(HttpStatusCode.Accepted, publish.StatusCode);

            for (var attempt = 1; attempt <= _channelSendAttempts; attempt++)
            {
                await DrainOutboxAsync();
                if (attempt < _channelSendAttempts)
                {
                    await MakePublishRowsDueAsync(merchant.TenantId);
                }
            }
        }
        finally
        {
            _factory.TelegramSender.ChannelFailure = null;
        }

        var message = Assert.Single(await ReadPublishOutboxAsync(merchant.TenantId));
        Assert.Equal(_channelSendAttempts, message.Attempts);
        Assert.NotNull(message.ProcessedAt);
        Assert.Equal("channel_send_failed", message.LastError);

        var post = Assert.Single(await ReadPostsAsync(merchant.TenantId, productId));
        Assert.Equal(ChannelPost.StatusFailed, post.Status);

        // Attempts beyond the budget are never made.
        var sendsAfterBudget = _factory.TelegramSender.ChannelPostSends.Count;
        await DrainOutboxAsync();
        Assert.Equal(sendsAfterBudget, _factory.TelegramSender.ChannelPostSends.Count);
        Assert.Equal(sendsBefore, sendsAfterBudget);
    }

    [PostgresFact]
    public async Task GetPosts_IsNull_BeforeAnythingIsPublished()
    {
        var merchant = await SetupConnectedAsync(95016);
        var productId = await SeedProductAsync(merchant.TenantId, "کتان تازه");

        using var response = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/channel/posts?productId={productId}", UriKind.Relative));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("null", (await response.Content.ReadAsStringAsync()).Trim());
    }

    [PostgresFact]
    public async Task CrossTenant_PostsAndOutboxRows_NeverCross()
    {
        var first = await SetupConnectedAsync(95017);
        var second = await SetupConnectedAsync(95018);
        var firstProduct = await SeedProductAsync(first.TenantId, "کتان اول");
        var secondProduct = await SeedProductAsync(second.TenantId, "کتان دوم");

        using (var publish = await PublishAsync(first, firstProduct, Key()))
        {
            Assert.Equal(HttpStatusCode.Accepted, publish.StatusCode);
        }

        using (var publish = await PublishAsync(second, secondProduct, Key()))
        {
            Assert.Equal(HttpStatusCode.Accepted, publish.StatusCode);
        }

        await DrainOutboxAsync();

        var firstPost = Assert.Single(await ReadPostsAsync(first.TenantId, firstProduct));
        var secondPost = Assert.Single(await ReadPostsAsync(second.TenantId, secondProduct));
        Assert.NotEqual(firstPost.ChatId, secondPost.ChatId);
        Assert.Equal(ChatIdFor(95017), firstPost.ChatId);
        Assert.Equal(ChatIdFor(95018), secondPost.ChatId);

        using var foreignRead = await first.Client.GetAsync(
            new Uri($"/api/v1/merchant/channel/posts?productId={secondProduct}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.NotFound, foreignRead.StatusCode);
        Assert.Contains(
            "product_not_found",
            await foreignRead.Content.ReadAsStringAsync(),
            StringComparison.Ordinal);

        Assert.Equal(1, await CountOutboxAsync(first.TenantId, OutboxEventTypes.ChannelPostPublish));
        Assert.Equal(1, await CountOutboxAsync(second.TenantId, OutboxEventTypes.ChannelPostPublish));
    }

    [PostgresFact]
    public async Task VariantProduct_CaptionCarriesTheStockLine_AndVariantStockChangeEditsIt()
    {
        var merchant = await SetupConnectedAsync(95021, captionSync: true);
        var productId = await SeedProductAsync(merchant.TenantId, "کتان گونه‌دار");
        var variant = await V070VariantTestSupport.CreateVariantAsync(
            merchant, productId, price: 50m, stock: 3, label: "سفید");
        var chatId = ChatIdFor(95021);
        var sendsBefore = _factory.TelegramSender.ChannelPostSends.Count;
        var editsBefore = _factory.TelegramSender.ChannelEdits.Count;

        using var publish = await PublishAsync(merchant, productId, Key());
        Assert.Equal(HttpStatusCode.Accepted, publish.StatusCode);
        await DrainOutboxAsync();

        var send = Assert.Single(_factory.TelegramSender.ChannelPostSends.Skip(sendsBefore));
        Assert.Contains("<b>✅ موجود</b>", send.CaptionHtml, StringComparison.Ordinal);
        Assert.Contains("گزینه‌ها", send.CaptionHtml, StringComparison.Ordinal);
        Assert.DoesNotContain("گونه‌ها", send.CaptionHtml, StringComparison.Ordinal);
        Assert.Equal(0, await CountOutboxAsync(merchant.TenantId, OutboxEventTypes.ChannelPostUpdate));

        // Variant stock 3 -> 0 through the merchant API: the active-variant sum is now zero, so the caption must
        // flip to the out-of-stock line and the caption-sync queue must carry that change to the live post.
        using (var patch = await V070VariantTestSupport.PatchVariantRawAsync(
            merchant, productId, variant.Id, new { price = 50m, stock = 0 }))
        {
            Assert.Equal(HttpStatusCode.OK, patch.StatusCode);
        }

        Assert.Equal(1, await CountOutboxAsync(merchant.TenantId, OutboxEventTypes.ChannelPostUpdate));
        await DrainOutboxAsync();

        var edit = Assert.Single(_factory.TelegramSender.ChannelEdits.Skip(editsBefore));
        Assert.Equal(chatId, edit.ChatId);
        Assert.Contains("<b>❌ ناموجود</b>", edit.CaptionHtml, StringComparison.Ordinal);
        Assert.DoesNotContain("<b>✅ موجود</b>", edit.CaptionHtml, StringComparison.Ordinal);

        var post = Assert.Single(await ReadPostsAsync(merchant.TenantId, productId));
        Assert.Equal(ChannelPost.StatusEdited, post.Status);
    }

    private const int _channelSendAttempts = 6;

    /// <summary>
    /// Unique, well-formed Telegram chat id per test (only one shop may hold a chat as an <em>active</em> link, and
    /// the fixture database is shared by the class).
    /// </summary>
    private static long ChatIdFor(long seed) => -2_000_000_000_000L - seed;

    private static string Key() => $"b3-{Guid.NewGuid():N}";

    private Task<Guid> SeedProductAsync(Guid tenantId, string name) =>
        V040TestSupport.SeedProductAsync(_factory, tenantId, name, stock: 4, price: 50m);

    private async Task<MerchantTestClient> SetupAsync(long seed, bool publishing = true, bool captionSync = false)
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, seed);

        // v0.5.0 shops start with every flag on, so the intent has to be written explicitly instead of relying on
        // «never enabled» meaning «off». captionSync requires publishing, which requires ingestion.
        var flags = new Dictionary<string, bool>(StringComparer.Ordinal)
        {
            [FeatureFlagKeys.ChannelIngestion] = true,
            [FeatureFlagKeys.ChannelPublishing] = publishing || captionSync,
            [FeatureFlagKeys.ChannelCaptionSync] = captionSync,
        };

        using var written = await V040TestSupport.PutFlagsAsync(merchant, flags);
        Assert.True(
            written.StatusCode == HttpStatusCode.OK,
            $"setting flags failed: {await V040TestSupport.DescribeAsync(written)}");
        return merchant;
    }

    private async Task<MerchantTestClient> SetupConnectedAsync(long seed, bool captionSync = false)
    {
        var merchant = await SetupAsync(seed, captionSync: captionSync);
        _factory.ChatLookup.ChannelInfo = new TelegramChannelInfo(
            ChatIdFor(seed),
            "demo_channel",
            "Demo Channel",
            true);

        using var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/channel/connect", UriKind.Relative),
            new { chatId = ChatIdFor(seed) });

        Assert.True(
            response.StatusCode == HttpStatusCode.OK,
            $"Channel could not be connected: {await V040TestSupport.DescribeAsync(response)}");

        // The processor is tenant-blind, so a row left queued by an earlier test would be delivered during this
        // test's own drain and pollute the deltas the assertions measure. Flush before the caller takes a baseline.
        await FlushAsync();
        return merchant;
    }

    private static Task<HttpResponseMessage> PublishAsync(
        MerchantTestClient merchant,
        Guid productId,
        string idempotencyKey) =>
        V040TestSupport.SendAsync(
            merchant,
            HttpMethod.Post,
            "/api/v1/merchant/channel/posts/publish",
            JsonContent.Create(new { productId }, options: _json),
            idempotencyKey);

    private static Task<HttpResponseMessage> PatchPriceAsync(
        MerchantTestClient merchant,
        Guid productId,
        decimal price) =>
        V040TestSupport.SendAsync(
            merchant,
            HttpMethod.Patch,
            $"/api/v1/merchant/products/{productId}",
            JsonContent.Create(new { price, globalCategoryId = TestLeaves.Other }, options: _json));

    private async Task DrainOutboxAsync()
    {
        var processor = _factory.Services.GetRequiredService<OutboxProcessor>();
        while (await processor.ProcessBatchAsync() > 0)
        {
        }
    }

    /// <summary>
    /// Flushes anything a previous test left queued before the caller takes a baseline. The processor is
    /// tenant-blind, so without this a leftover row from another test would be delivered during this test's drain
    /// and show up in the delta the assertions measure.
    /// </summary>
    private async Task FlushAsync()
    {
        await DrainOutboxAsync();
    }

    /// <summary>
    /// Pulls the retry of one tenant's publish rows forward: the real backoff is 1 s … 10 min and a domain test must
    /// not sleep through it. Only that tenant's unprocessed publish rows are touched.
    /// </summary>
    private Task<int> MakePublishRowsDueAsync(Guid tenantId) =>
        WithDbAsync(tenantId, db => db.OutboxMessages
            .IgnoreQueryFilters()
            .Where(message => message.TenantId == tenantId &&
                message.Type == OutboxEventTypes.ChannelPostPublish &&
                message.ProcessedAt == null)
            .ExecuteUpdateAsync(setters => setters.SetProperty(
                message => message.NextAttemptAt,
                DateTimeOffset.UtcNow.AddMinutes(-1))));

    private Task<List<OutboxMessage>> ReadPublishOutboxAsync(Guid tenantId) =>
        WithDbAsync(tenantId, db => db.OutboxMessages
            .IgnoreQueryFilters()
            .Where(message => message.TenantId == tenantId &&
                message.Type == OutboxEventTypes.ChannelPostPublish)
            .ToListAsync());

    private Task<int> CountOutboxAsync(Guid tenantId, string type) =>
        WithDbAsync(tenantId, db => db.OutboxMessages
            .IgnoreQueryFilters()
            .CountAsync(message => message.TenantId == tenantId && message.Type == type));

    private Task<List<ChannelPost>> ReadPostsAsync(Guid tenantId, Guid productId) =>
        WithDbAsync(tenantId, db => db.ChannelPosts
            .IgnoreQueryFilters()
            .Where(post => post.TenantId == tenantId && post.ProductId == productId)
            .ToListAsync());

    private async Task<T> WithDbAsync<T>(Guid tenantId, Func<CrmDbContext, Task<T>> action)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        return await action(scope.ServiceProvider.GetRequiredService<CrmDbContext>());
    }
}
