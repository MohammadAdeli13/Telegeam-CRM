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
/// v0.4.0 lane B2 — Telegram channel ingestion: link/connect, media-group aggregation, replay safety,
/// asynchronous finalisation, draft review, TTL sweep and tenant isolation.
/// </summary>
/// <remarks>
/// Every assertion is taken over HTTP or from PostgreSQL through <see cref="CrmDbContext"/>; the Bot API is
/// replaced by <see cref="FakeTelegramChatLookup"/> and <see cref="FakeTelegramMediaFetcher"/> so media bytes
/// and channel permissions are deterministic. Channel ids are derived from the test's Telegram user id because the
/// fixture database is shared by the class and a chat may hold only one active link.
/// </remarks>
public sealed class V040b2ChannelIngestionTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly CrmApiFactory _factory;

    public V040b2ChannelIngestionTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task EveryChannelEndpoint_FlagOff_Returns403FeatureDisabled()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 94001);

        // v0.5.0 shops start with every flag on, so the kill switch is reached by writing the channel chain off
        // explicitly (captionSync → publishing → ingestion, validated as one resulting map).
        await V040TestSupport.DisableFlagsAsync(
            merchant,
            FeatureFlagKeys.ChannelCaptionSync,
            FeatureFlagKeys.ChannelPublishing,
            FeatureFlagKeys.ChannelIngestion);

        foreach (var (method, uri) in new (HttpMethod, string)[]
                 {
                     (HttpMethod.Get, "/api/v1/merchant/channel"),
                     (HttpMethod.Post, "/api/v1/merchant/channel/connect"),
                     (HttpMethod.Delete, "/api/v1/merchant/channel/link"),
                     (HttpMethod.Get, "/api/v1/merchant/channel/drafts"),
                     (HttpMethod.Post, "/api/v1/merchant/channel/drafts/merge"),
                     (HttpMethod.Post, "/api/v1/merchant/channel/drafts/complete"),
                     (HttpMethod.Post, "/api/v1/merchant/channel/session/end"),
                 })
        {
            using var request = new HttpRequestMessage(method, new Uri(uri, UriKind.Relative))
            {
                Content = method == HttpMethod.Get ? null : JsonContent.Create(new { }),
            };

            using var response = await merchant.Client.SendAsync(request);
            var body = await response.Content.ReadAsStringAsync();

            Assert.True(
                response.StatusCode == HttpStatusCode.Forbidden,
                $"{uri} should be gated: {await V040TestSupport.DescribeAsync(response)}");
            Assert.Contains("feature_disabled", body, StringComparison.Ordinal);
        }
    }

    [PostgresFact]
    public async Task Connect_StoresLinkAndMirrorsTenantChannel()
    {
        var chatId = ChatIdFor(94002);
        var merchant = await SetupMerchantAsync(94002);

        using var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/channel/connect", UriKind.Relative),
            new { handle = "@demo_channel" });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var link = await response.Content.ReadFromJsonAsync<ChannelLinkDto>(_json);
        Assert.Equal(chatId, link!.ChatId);
        Assert.Equal("demo_channel", link.Username);
        Assert.True(link.IsActive);

        var status = await merchant.Client.GetFromJsonAsync<ChannelStatusDto>(
            new Uri("/api/v1/merchant/channel", UriKind.Relative), _json);

        Assert.NotNull(status!.Link);
        Assert.Equal(chatId, status.Link!.ChatId);
        // v0.5.0: a new shop is created with the whole flag set on, so connecting does not have to buy publishing.
        Assert.True(status.Flags.Ingestion);
        Assert.True(status.Flags.Publishing);
        Assert.Null(status.Session);

        var tenantChannel = await WithDbAsync(merchant.TenantId, db =>
            db.Tenants.Where(t => t.Id == merchant.TenantId).Select(t => t.TelegramChannel).FirstAsync());
        Assert.Equal("@demo_channel", tenantChannel);
    }

    [PostgresFact]
    public async Task Connect_WithoutManageRights_Returns403()
    {
        var merchant = await SetupMerchantAsync(94003, manage: false);

        using var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/channel/connect", UriKind.Relative),
            new { handle = "@demo_channel" });

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Contains("channel_permission_denied", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
    }

    [PostgresFact]
    public async Task Connect_SameChatTwice_Returns409_AndUnlinkDeactivates()
    {
        var chatId = ChatIdFor(94004);
        var first = await SetupMerchantAsync(94004);

        using var ok = await first.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/channel/connect", UriKind.Relative),
            new { chatId });
        Assert.Equal(HttpStatusCode.OK, ok.StatusCode);

        var second = await SetupMerchantAsync(94005);
        _factory.ChatLookup.ChannelInfo = new TelegramChannelInfo(chatId, "demo_channel", "Demo Channel", true);
        using var conflict = await second.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/channel/connect", UriKind.Relative),
            new { chatId });

        Assert.Equal(HttpStatusCode.Conflict, conflict.StatusCode);
        Assert.Contains("channel_already_linked", await conflict.Content.ReadAsStringAsync(), StringComparison.Ordinal);

        using var unlink = await first.Client.DeleteAsync(new Uri("/api/v1/merchant/channel/link", UriKind.Relative));
        Assert.Equal(HttpStatusCode.NoContent, unlink.StatusCode);

        var status = await first.Client.GetFromJsonAsync<ChannelStatusDto>(
            new Uri("/api/v1/merchant/channel", UriKind.Relative), _json);
        Assert.Null(status!.Link);

        // v0.5.0 — the unlinked row stays as history, so reconnecting the shop's own channel must reactivate it
        // rather than answering 409 to itself.
        using var relink = await first.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/channel/connect", UriKind.Relative),
            new { chatId });
        Assert.Equal(HttpStatusCode.OK, relink.StatusCode);

        var relinked = await first.Client.GetFromJsonAsync<ChannelStatusDto>(
            new Uri("/api/v1/merchant/channel", UriKind.Relative), _json);
        Assert.NotNull(relinked!.Link);
        Assert.Equal(chatId, relinked.Link!.ChatId);
        Assert.True(relinked.Link.IsActive);
    }

    /// <summary>
    /// A shop that unlinks its channel must not burn the chat id: another shop may link it, the unlinked row stays
    /// behind as that shop's own audit trail, and only an <em>active</em> link keeps the 409.
    /// </summary>
    /// <remarks>
    /// The bug this pins down: the connect lookup matched any historical row for the chat id and the plain unique
    /// index on <c>ChatId</c> made a second row impossible, so a chat was bindable exactly once per database for
    /// ever. Steps: (a) A links, (b) A unlinks, (c) B links the same chat, (d) A is refused while B holds it,
    /// (e) B unlinks and reconnects into its <em>same</em> row.
    /// </remarks>
    [PostgresFact]
    public async Task UnlinkedChat_IsFreeForAnotherShop_AndOnlyAnActiveLinkConflicts()
    {
        var chatId = ChatIdFor(94050);
        var first = await SetupMerchantAsync(94050);

        // (a) shop A links the chat.
        using (var connect = await first.Client.PostAsJsonAsync(
                   new Uri("/api/v1/merchant/channel/connect", UriKind.Relative),
                   new { chatId }))
        {
            Assert.True(
                connect.StatusCode == HttpStatusCode.OK,
                $"A could not link its own chat: {await V040TestSupport.DescribeAsync(connect)}");
        }

        var firstLink = Assert.Single(await ReadLinksAsync(first.TenantId, chatId));
        Assert.True(firstLink.IsActive);

        // (b) shop A unlinks: the row is deactivated, never deleted — drafts, sessions and posts reference it.
        using (var unlink = await first.Client.DeleteAsync(new Uri("/api/v1/merchant/channel/link", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.NoContent, unlink.StatusCode);
        }

        Assert.False(Assert.Single(await ReadLinksAsync(first.TenantId, chatId)).IsActive);

        // (c) shop B links the same chat id — the exact case that used to answer 409 for ever.
        var second = await SetupMerchantAsync(94051);
        _factory.ChatLookup.ChannelInfo = new TelegramChannelInfo(chatId, "demo_channel", "Demo Channel", true);

        using (var connect = await second.Client.PostAsJsonAsync(
                   new Uri("/api/v1/merchant/channel/connect", UriKind.Relative),
                   new { chatId }))
        {
            Assert.True(
                connect.StatusCode == HttpStatusCode.OK,
                $"B could not link a chat A had unlinked: {await V040TestSupport.DescribeAsync(connect)}");

            var link = await connect.Content.ReadFromJsonAsync<ChannelLinkDto>(_json);
            Assert.Equal(chatId, link!.ChatId);
            Assert.True(link.IsActive);
        }

        var secondLink = Assert.Single(
            await ReadLinksAsync(second.TenantId, chatId),
            row => row.TenantId == second.TenantId);
        Assert.True(secondLink.IsActive);
        Assert.NotEqual(firstLink.Id, secondLink.Id);

        // A's historical row is not touched by B's link: same id, same owner, still inactive.
        var firstRow = await ReadLinkAsync(first.TenantId, firstLink.Id);
        Assert.NotNull(firstRow);
        Assert.Equal(first.TenantId, firstRow!.TenantId);
        Assert.False(firstRow.IsActive);

        // (d) while B holds the chat, A is the shop that gets the conflict.
        using (var conflict = await first.Client.PostAsJsonAsync(
                   new Uri("/api/v1/merchant/channel/connect", UriKind.Relative),
                   new { chatId }))
        {
            Assert.Equal(HttpStatusCode.Conflict, conflict.StatusCode);
            Assert.Contains("channel_already_linked", await conflict.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        }

        var whileBActive = await ReadLinksAsync(first.TenantId, chatId);
        Assert.Equal(2, whileBActive.Count);
        Assert.Equal(secondLink.Id, Assert.Single(whileBActive, row => row.IsActive).Id);

        // (e) B unlinks and reconnects the same chat: its own row is reactivated, not duplicated.
        using (var unlink = await second.Client.DeleteAsync(new Uri("/api/v1/merchant/channel/link", UriKind.Relative)))
        {
            Assert.Equal(HttpStatusCode.NoContent, unlink.StatusCode);
        }

        using (var relink = await second.Client.PostAsJsonAsync(
                   new Uri("/api/v1/merchant/channel/connect", UriKind.Relative),
                   new { chatId }))
        {
            Assert.True(
                relink.StatusCode == HttpStatusCode.OK,
                $"B could not relink after its own unlink: {await V040TestSupport.DescribeAsync(relink)}");
        }

        var afterRelink = await ReadLinksAsync(first.TenantId, chatId);
        Assert.Equal(2, afterRelink.Count);
        var reactivated = Assert.Single(afterRelink, row => row.IsActive);
        Assert.Equal(secondLink.Id, reactivated.Id);
        Assert.Equal(second.TenantId, reactivated.TenantId);
        Assert.Equal(firstLink.Id, afterRelink.Single(row => !row.IsActive).Id);
    }

    /// <summary>
    /// Two shops activating the same chat at the same time: the filtered unique index decides, exactly one wins and
    /// the loser gets the contract's <c>409 channel_already_linked</c> instead of a 500 from a raw constraint
    /// violation — and writes nothing at all.
    /// </summary>
    [PostgresFact]
    public async Task TwoShopsRacingForTheSameChat_OneWinsTheOtherConflicts()
    {
        var chatId = ChatIdFor(94052);
        var first = await SetupMerchantAsync(94052);
        var second = await SetupMerchantAsync(94053);
        _factory.ChatLookup.ChannelInfo = new TelegramChannelInfo(chatId, "race_channel", "Race Channel", true);

        var responses = await Task.WhenAll(
            first.Client.PostAsJsonAsync(
                new Uri("/api/v1/merchant/channel/connect", UriKind.Relative),
                new { chatId }),
            second.Client.PostAsJsonAsync(
                new Uri("/api/v1/merchant/channel/connect", UriKind.Relative),
                new { chatId }));

        try
        {
            var statuses = string.Join(", ", responses.Select(response => (int)response.StatusCode));
            var winners = Enumerable.Range(0, responses.Length)
                .Where(index => responses[index].StatusCode == HttpStatusCode.OK)
                .ToList();
            var losers = Enumerable.Range(0, responses.Length)
                .Where(index => responses[index].StatusCode == HttpStatusCode.Conflict)
                .ToList();

            Assert.True(
                winners.Count == 1 && losers.Count == 1,
                $"expected exactly one 200 and one 409, got [{statuses}]");

            Assert.Contains(
                "channel_already_linked",
                await responses[losers[0]].Content.ReadAsStringAsync(),
                StringComparison.Ordinal);

            var rows = await ReadLinksAsync(first.TenantId, chatId);
            Assert.True(rows.Count == 1, $"exactly one row for the chat should exist, found {rows.Count}");
            Assert.True(rows[0].IsActive);

            var winnerTenantId = winners[0] == 0 ? first.TenantId : second.TenantId;
            var loserTenantId = losers[0] == 0 ? first.TenantId : second.TenantId;
            Assert.Equal(winnerTenantId, rows[0].TenantId);

            // The loser's unit of work rolled back whole: no half-active link and no mirrored Tenant.TelegramChannel.
            var loserChannel = await WithDbAsync(loserTenantId, db => db.Tenants
                .Where(tenant => tenant.Id == loserTenantId)
                .Select(tenant => tenant.TelegramChannel)
                .FirstAsync());
            Assert.Null(loserChannel);
        }
        finally
        {
            foreach (var response in responses)
            {
                response.Dispose();
            }
        }
    }

    [PostgresFact]
    public async Task Connect_AcceptsEveryHandleShape_AndBothChatIdTypes()
    {
        // Each shape gets its own shop. The fixture database is shared by the class and an active link blocks a
        // second one, so reusing a chat would test the 409 path instead of the parsing this is about.
        var seed = 94030;
        foreach (var handle in new[]
                 {
                     "@jarasapp_official",
                     "jarasapp_official",
                     "https://t.me/jarasapp_official",
                     "https://t.me/jarasapp_official/",
                 })
        {
            var current = seed++;
            var merchant = await SetupMerchantAsync(current);
            var chatId = ChatIdFor(current);
            _factory.ChatLookup.ChannelInfo = new TelegramChannelInfo(chatId, "jarasapp_official", "Jaras", true);

            using var response = await merchant.Client.PostAsJsonAsync(
                new Uri("/api/v1/merchant/channel/connect", UriKind.Relative),
                new { handle });

            Assert.True(
                response.StatusCode == HttpStatusCode.OK,
                $"handle '{handle}' failed: {(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");

            var link = await response.Content.ReadFromJsonAsync<ChannelLinkDto>(_json);
            Assert.Equal(chatId, link!.ChatId);
            Assert.Equal("jarasapp_official", link.Username);
        }

        // chatId as a decimal string (what a bot payload carries) and as a JSON number (what the Mini App sends).
        foreach (var asString in new[] { true, false })
        {
            var current = seed++;
            var merchant = await SetupMerchantAsync(current);
            var chatId = ChatIdFor(current);
            _factory.ChatLookup.ChannelInfo = new TelegramChannelInfo(chatId, "jarasapp_official", "Jaras", true);

            object body = asString
                ? new { chatId = chatId.ToString(System.Globalization.CultureInfo.InvariantCulture) }
                : new { chatId };

            using var response = await merchant.Client.PostAsJsonAsync(
                new Uri("/api/v1/merchant/channel/connect", UriKind.Relative),
                body);

            Assert.True(
                response.StatusCode == HttpStatusCode.OK,
                $"chatId as string={asString} failed: {(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");

            var link = await response.Content.ReadFromJsonAsync<ChannelLinkDto>(_json);
            Assert.Equal(chatId, link!.ChatId);
            Assert.Equal("jarasapp_official", link.Username);
        }
    }

    [PostgresFact]
    public async Task Connect_PositiveChatId_IsRejectedWithoutCallingTelegram()
    {
        var merchant = await SetupMerchantAsync(94040);
        _factory.ChatLookup.ChannelInfo = new TelegramChannelInfo(ChatIdFor(94040), "jarasapp_official", "Jaras", true);
        var callsBefore = _factory.ChatLookup.ChannelCalls.Count;

        // A channel id is always negative; a positive number is a user id, so the request is refused up front
        // instead of spending a getChat round trip on an id the Bot API can only answer "not found" for.
        using var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/channel/connect", UriKind.Relative),
            new { chatId = 123456 });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Contains("channel_invalid", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        Assert.Equal(callsBefore, _factory.ChatLookup.ChannelCalls.Count);
    }

    [PostgresFact]
    public async Task Connect_UnknownChannel_Returns404ChannelNotFound()
    {
        var merchant = await SetupMerchantAsync(94021);

        // getChat answered «no such chat» — the merchant mistyped the handle, so this is a 404 they can fix, not a
        // permissions problem and not a 500 from an unhandled Telegram error.
        _factory.ChatLookup.ChannelStatus = TelegramChannelLookupStatus.NotFound;
        _factory.ChatLookup.ChannelInfo = null;

        using var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/channel/connect", UriKind.Relative),
            new { handle = "@totally_missing_channel" });

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Contains("channel_not_found", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
    }

    [PostgresFact]
    public async Task ChannelPost_CreatesOneDraft_AndOneDebouncedOutboxRow()
    {
        var chatId = ChatIdFor(94006);
        var merchant = await SetupConnectedAsync(94006);

        using var response = await PostWebhookAsync(new
        {
            update_id = 1,
            channel_post = new
            {
                message_id = 500,
                media_group_id = (string?)null,
                caption = "قهوه اسپرسو\n۱٬۲۰۰٬۰۰۰ تومان\nدانه تازه رست",
                chat = new { id = chatId, type = "channel", username = "demo_channel", title = "Demo Channel" },
                photo = new[] { new { file_id = "photo-500", file_unique_id = "u500", width = 1280, height = 960 } },
            },
        });

        Assert.True(
            response.StatusCode == HttpStatusCode.OK,
            $"webhook returned {(int)response.StatusCode}: {await response.Content.ReadAsStringAsync()}");

        var drafts = await ReadDraftsAsync(merchant.TenantId);
        var draft = Assert.Single(drafts);
        Assert.Equal(ProductDraft.StatusCollecting, draft.Status);
        Assert.Equal(500, draft.FirstMessageId);
        Assert.Single(ChannelMediaJson.Deserialize(draft.MediaJson));

        var outbox = await ReadIngestOutboxAsync(merchant.TenantId);
        var message = Assert.Single(outbox);
        Assert.True(
            message.OccurredAt >= DateTimeOffset.UtcNow.AddSeconds(1),
            "the ingest row must be debounced by ~2s");
    }

    [PostgresFact]
    public async Task Album_AggregatesIntoOneDraft_AndReplayIsNoOp()
    {
        var chatId = ChatIdFor(94007);
        var merchant = await SetupConnectedAsync(94007);

        for (var index = 0; index < 3; index++)
        {
            using var response = await PostWebhookAsync(AlbumUpdate(700 + index, "album-1", chatId));
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        }

        using var replay = await PostWebhookAsync(AlbumUpdate(700, "album-1", chatId));
        Assert.Equal(HttpStatusCode.OK, replay.StatusCode);

        var drafts = await ReadDraftsAsync(merchant.TenantId);
        var draft = Assert.Single(drafts);
        Assert.Equal(3, draft.SourceMessageIds.Length);
        Assert.Equal(700, draft.SourceMessageIds[0]);
        Assert.Equal(701, draft.SourceMessageIds[1]);
        Assert.Equal(702, draft.SourceMessageIds[2]);
        Assert.Equal(700, draft.FirstMessageId);

        var media = ChannelMediaJson.Deserialize(draft.MediaJson);
        Assert.Equal(3, media.Count);
        Assert.Equal(0, media[0].Position);
        Assert.Equal(1, media[1].Position);
        Assert.Equal(2, media[2].Position);
        Assert.Equal("photo-700", media[0].FileId);
        Assert.Equal("photo-701", media[1].FileId);
        Assert.Equal("photo-702", media[2].FileId);
    }

    [PostgresFact]
    public async Task ForwardedChannelPost_IntoPrivateChat_CreatesDraft()
    {
        var chatId = ChatIdFor(94008);
        var merchant = await SetupConnectedAsync(94008);

        using var response = await PostWebhookAsync(new
        {
            update_id = 9,
            message = new
            {
                message_id = 42,
                chat = new { id = 94008L, type = "private" },
                forward_origin = new
                {
                    type = "channel",
                    chat = new { id = chatId, username = "demo_channel", title = "Demo Channel" },
                    message_id = 880,
                    date = 1_776_000_000,
                },
                caption = "کتاب صوتی\n۴۵۰٬۰۰۰ تومان",
                document = new { file_id = "doc-880", file_unique_id = "d880", file_name = "book.pdf", mime_type = "application/pdf" },
            },
        });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var draft = Assert.Single(await ReadDraftsAsync(merchant.TenantId));

        // Identity for a forwarded post is the delivery message id: the same channel post forwarded twice
        // stays two separate drafts, while a redelivery of the same update is still a no-op.
        Assert.Equal(42, draft.FirstMessageId);
        Assert.Equal(chatId, draft.SourceChatId);
        Assert.Equal("کتاب صوتی\n۴۵۰٬۰۰۰ تومان", draft.Caption);
    }

    [PostgresFact]
    public async Task UnlinkedChat_IsIgnored_AndWritesNothing()
    {
        var chatId = ChatIdFor(94009);
        var merchant = await SetupMerchantAsync(94009);

        using var response = await PostWebhookAsync(AlbumUpdate(901, "album-x", chatId));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        Assert.Empty(await ReadDraftsAsync(merchant.TenantId));
        Assert.Empty(await ReadIngestOutboxAsync(merchant.TenantId));
    }

    [PostgresFact]
    public async Task Finalisation_StoresMediaAndMarksDraftReady()
    {
        var chatId = ChatIdFor(94010);
        var merchant = await SetupConnectedAsync(94010);

        using var response = await PostWebhookAsync(AlbumUpdate(950, "album-fin", chatId));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        await Task.Delay(TimeSpan.FromMilliseconds(2300));
        await DrainOutboxAsync();

        var draft = Assert.Single(await ReadDraftsAsync(merchant.TenantId));
        Assert.Equal(ProductDraft.StatusReady, draft.Status);
        Assert.Equal("محصول آزمایشی", draft.Title);
        Assert.Equal(1_200_000m, draft.Price);

        var entry = Assert.Single(ChannelMediaJson.Deserialize(draft.MediaJson));
        Assert.False(string.IsNullOrWhiteSpace(entry.StoragePath));
        Assert.Null(entry.Error);
        Assert.Single(_factory.MediaFetcher.Calls);
    }

    [PostgresFact]
    public async Task Finalisation_MediaFailure_KeepsDraftReadyWithError()
    {
        var chatId = ChatIdFor(94011);
        var merchant = await SetupConnectedAsync(94011);
        _factory.MediaFetcher.FailingFileIds.Add("photo-960");

        using var response = await PostWebhookAsync(AlbumUpdate(960, "album-fail", chatId));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        await Task.Delay(TimeSpan.FromMilliseconds(2300));
        await DrainOutboxAsync();

        var draft = Assert.Single(await ReadDraftsAsync(merchant.TenantId));
        Assert.Equal(ProductDraft.StatusReady, draft.Status);

        var entry = Assert.Single(ChannelMediaJson.Deserialize(draft.MediaJson));
        Assert.Null(entry.StoragePath);
        Assert.Equal(ChannelDraftFinalizer.MediaFetchFailed, entry.Error);
    }

    [PostgresFact]
    public async Task DuplicateDetection_FlagsExistingProductWithSameTitle()
    {
        var chatId = ChatIdFor(94012);
        var merchant = await SetupConnectedAsync(94012);
        await V040TestSupport.SeedProductAsync(_factory, merchant.TenantId, "محصول آزمایشی", stock: 5);

        using var response = await PostWebhookAsync(AlbumUpdate(970, "album-dup", chatId));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        await Task.Delay(TimeSpan.FromMilliseconds(2300));
        await DrainOutboxAsync();

        var draft = Assert.Single(await ReadDraftsAsync(merchant.TenantId));
        Assert.NotNull(draft.DuplicateOfProductId);
    }

    [PostgresFact]
    public async Task DraftReview_PatchMergeCompleteAndDiscard()
    {
        var chatId = ChatIdFor(94013);
        var merchant = await SetupConnectedAsync(94013);

        using var first = await PostWebhookAsync(AlbumUpdate(981, "album-review", chatId));
        Assert.Equal(HttpStatusCode.OK, first.StatusCode);

        using var second = await PostWebhookAsync(new
        {
            update_id = 22,
            channel_post = new
            {
                message_id = 982,
                caption = "بطری آب\n۹۹٬۰۰۰ تومان",
                chat = new { id = chatId, type = "channel", username = "demo_channel", title = "Demo Channel" },
                photo = new[] { new { file_id = "photo-982", file_unique_id = "u982", width = 800, height = 600 } },
            },
        });
        Assert.Equal(HttpStatusCode.OK, second.StatusCode);

        await Task.Delay(TimeSpan.FromMilliseconds(2300));
        await DrainOutboxAsync();

        var drafts = await ReadDraftsAsync(merchant.TenantId);
        Assert.Equal(2, drafts.Count);
        var target = drafts.Single(draft => draft.FirstMessageId == 981);
        var source = drafts.Single(draft => draft.FirstMessageId == 982);

        using var patch = await merchant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/channel/drafts/{target.Id}", UriKind.Relative),
            new { title = "محصول نهایی", price = 2_500_000m });
        Assert.Equal(HttpStatusCode.OK, patch.StatusCode);

        using var merge = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/channel/drafts/merge", UriKind.Relative),
            new { sourceId = source.Id, targetId = target.Id });
        Assert.Equal(HttpStatusCode.OK, merge.StatusCode);

        var merged = await merge.Content.ReadFromJsonAsync<ChannelDraftDto>(_json);
        Assert.Equal("محصول نهایی", merged!.Title);
        Assert.Equal(2_500_000m, merged.Price);
        Assert.Equal(2, merged.Media.Count);

        var mergedSource = await ReadDraftAsync(merchant.TenantId, source.Id);
        Assert.Equal(ProductDraft.StatusMerged, mergedSource!.Status);

        var categoryId = await CreateCategoryAsync(merchant);
        using var patchCategory = await merchant.Client.PatchAsJsonAsync(
            new Uri($"/api/v1/merchant/channel/drafts/{target.Id}", UriKind.Relative),
            new { categoryId });
        Assert.Equal(HttpStatusCode.OK, patchCategory.StatusCode);

        using var complete = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/channel/drafts/complete", UriKind.Relative),
            new { ids = new[] { target.Id } });
        Assert.Equal(HttpStatusCode.OK, complete.StatusCode);

        var result = await complete.Content.ReadFromJsonAsync<CompleteDraftsResult>(_json);
        var completed = Assert.Single(result!.Completed);
        Assert.Empty(result.Failed);

        var product = await merchant.Client.GetFromJsonAsync<JsonElement>(
            new Uri($"/api/v1/merchant/products/{completed.ProductId}", UriKind.Relative), _json);
        Assert.Equal("محصول نهایی", product.GetProperty("name").GetString());

        var completedDraft = await ReadDraftAsync(merchant.TenantId, target.Id);
        Assert.Equal(ProductDraft.StatusCompleted, completedDraft!.Status);

        using var third = await PostWebhookAsync(AlbumUpdate(983, "album-discard", chatId));
        Assert.Equal(HttpStatusCode.OK, third.StatusCode);
        await Task.Delay(TimeSpan.FromMilliseconds(2300));
        await DrainOutboxAsync();

        var discardTarget = Assert.Single(await ReadDraftsAsync(merchant.TenantId), d => d.FirstMessageId == 983);
        using var discard = await merchant.Client.PostAsync(
            new Uri($"/api/v1/merchant/channel/drafts/{discardTarget.Id}/discard", UriKind.Relative), null);
        Assert.Equal(HttpStatusCode.NoContent, discard.StatusCode);

        Assert.Equal(ProductDraft.StatusDiscarded, (await ReadDraftAsync(merchant.TenantId, discardTarget.Id))!.Status);
    }

    [PostgresFact]
    public async Task EndSession_ClosesSession_AndQueuesExactlyOneBotReply()
    {
        var chatId = ChatIdFor(94014);
        var merchant = await SetupConnectedAsync(94014);

        using var post = await PostWebhookAsync(AlbumUpdate(990, "album-end", chatId));
        Assert.Equal(HttpStatusCode.OK, post.StatusCode);

        using var end = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/channel/session/end", UriKind.Relative),
            new { });
        Assert.Equal(HttpStatusCode.OK, end.StatusCode);

        var replyCount = await WithDbAsync(merchant.TenantId, db => db.OutboxMessages
            .CountAsync(message => message.Type == OutboxEventTypes.BotReply));
        Assert.Equal(1, replyCount);

        using var again = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/channel/session/end", UriKind.Relative),
            new { });
        Assert.Equal(HttpStatusCode.Conflict, again.StatusCode);
        Assert.Contains("session_not_open", await again.Content.ReadAsStringAsync(), StringComparison.Ordinal);
    }

    [PostgresFact]
    public async Task CrossTenant_DraftIdIsMasked404()
    {
        var firstChatId = ChatIdFor(94015);
        var first = await SetupConnectedAsync(94015);
        using var post = await PostWebhookAsync(AlbumUpdate(995, "album-iso", firstChatId));
        Assert.Equal(HttpStatusCode.OK, post.StatusCode);

        var draft = Assert.Single(await ReadDraftsAsync(first.TenantId));

        var second = await SetupMerchantAsync(94016);
        using var response = await second.Client.GetAsync(
            new Uri($"/api/v1/merchant/channel/drafts/{draft.Id}", UriKind.Relative));

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Contains("draft_not_found", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        Assert.Empty(await ReadDraftsAsync(second.TenantId));
    }

    [PostgresFact]
    public async Task TtlSweep_ExpiresDraftsAndClosesStaleSessions()
    {
        var chatId = ChatIdFor(94017);
        var merchant = await SetupConnectedAsync(94017);

        using var post = await PostWebhookAsync(AlbumUpdate(997, "album-ttl", chatId));
        Assert.Equal(HttpStatusCode.OK, post.StatusCode);

        var draftId = Assert.Single(await ReadDraftsAsync(merchant.TenantId)).Id;

        await WithDbAsync(merchant.TenantId, async db =>
        {
            var draft = await db.ProductDrafts.FirstAsync(d => d.Id == draftId);
            draft.ExpiresAt = DateTimeOffset.UtcNow.AddMinutes(-5);

            var session = await db.IngestionSessions.FirstAsync(s => s.Status == IngestionSession.StatusOpen);
            session.CreatedAt = DateTimeOffset.UtcNow.Subtract(TimeSpan.FromHours(72));
            session.UpdatedAt = session.CreatedAt;

            return await db.SaveChangesAsync();
        });

        using var scope = _factory.Services.CreateScope();
        var processor = scope.ServiceProvider.GetRequiredService<ChannelDraftExpiryProcessor>();
        var result = await processor.ProcessBatchAsync();

        Assert.Equal(1, result.ExpiredDrafts);
        Assert.Equal(1, result.ClosedSessions);
        Assert.Equal(ProductDraft.StatusExpired, (await ReadDraftAsync(merchant.TenantId, draftId))!.Status);

        var secondResult = await processor.ProcessBatchAsync();
        Assert.Equal(0, secondResult.ExpiredDrafts);
        Assert.Equal(0, secondResult.ClosedSessions);
    }

    /// <summary>Unique, well-formed Telegram chat id per test (only one shop may hold a chat as an active link).</summary>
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

    private async Task<MerchantTestClient> SetupMerchantAsync(long telegramUserId, bool manage = true)
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId);
        await V040TestSupport.EnableFlagsAsync(merchant, FeatureFlagKeys.ChannelIngestion);

        // The lookup fake is a shared fixture, so every test starts from «the channel resolves»; a test that needs
        // NotFound / NotAdmin / Unavailable sets that explicitly and the next test must not inherit it.
        _factory.ChatLookup.ChannelStatus = TelegramChannelLookupStatus.Found;
        _factory.ChatLookup.ChannelInfo = new TelegramChannelInfo(
            ChatIdFor(telegramUserId),
            "demo_channel",
            "Demo Channel",
            manage);
        _factory.MediaFetcher.Reset();
        return merchant;
    }

    private async Task<MerchantTestClient> SetupConnectedAsync(long telegramUserId)
    {
        var merchant = await SetupMerchantAsync(telegramUserId);

        using var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/channel/connect", UriKind.Relative),
            new { chatId = ChatIdFor(telegramUserId) });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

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

    private async Task DrainOutboxAsync()
    {
        var processor = _factory.Services.GetRequiredService<OutboxProcessor>();
        while (await processor.ProcessBatchAsync() > 0)
        {
        }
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

    /// <summary>
    /// Every link row for one chat, across tenants: the audit rows of shops that unlinked included. The system
    /// tenant only satisfies the guard, so <c>IgnoreQueryFilters()</c> is what makes the rows visible here.
    /// </summary>
    private Task<List<ChannelLink>> ReadLinksAsync(Guid tenantId, long chatId) =>
        WithDbAsync(tenantId, db => db.ChannelLinks
            .IgnoreQueryFilters()
            .Where(link => link.ChatId == chatId)
            .OrderBy(link => link.CreatedAt)
            .ToListAsync());

    private Task<ChannelLink?> ReadLinkAsync(Guid tenantId, Guid id) =>
        WithDbAsync(tenantId, db => db.ChannelLinks
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(link => link.Id == id));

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
