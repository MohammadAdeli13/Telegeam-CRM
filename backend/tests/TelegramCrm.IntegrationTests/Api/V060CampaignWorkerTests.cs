using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Campaigns;
using TelegramCrm.IntegrationTests.Support;
using static TelegramCrm.IntegrationTests.Support.V060DigitalTestSupport;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// The campaign worker's four obligations from v0.6.0-contract §4.1–§4.4: deliver what was snapshotted, never lose a
/// recipient to a 429, never retry a buyer who blocked the bot, and share the 18 msg/s budget fairly between shops.
/// </summary>
/// <remarks>
/// The hosted timer is disabled in the test host (<c>Campaigns:EnableDispatchWorker=false</c>) and every scenario drives
/// <see cref="CampaignDispatchWorker.DispatchOnceAsync"/> explicitly, so these assertions are deterministic rather than
/// sleep-based.
/// </remarks>
public sealed class V060CampaignWorkerTests
{
    [PostgresFact]
    public async Task Dispatch_DeliversEverySnapshotRecipient_ThenCompletesTheCampaign()
    {
        await using var factory = new CampaignApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 93201);
        await V060CampaignTestSupport.SeedCustomersAsync(
            factory,
            merchant.TenantId,
            (95001, false, false),
            (95002, false, false));

        var campaign = await V060CampaignTestSupport.CreateCampaignAsync(merchant, "worker-93201");
        var worker = ResolveWorker(factory);

        var sent = await V060CampaignTestSupport.DispatchUntilQuietAsync(worker);

        Assert.Equal(2, sent);
        Assert.Equal(2, factory.TelegramSender.MarkupMessages.Count);
        Assert.All(
            factory.TelegramSender.MarkupMessages,
            message => Assert.Contains($"co:{merchant.TenantId:N}", message.ReplyMarkupJson));

        var stored = await WithDbAsync(factory, merchant.TenantId, async db => new
        {
            Recipients = await db.MerchantCampaignRecipients
                .IgnoreQueryFilters()
                .Where(r => r.CampaignId == campaign.Id)
                .ToListAsync(),
            Campaign = await db.MerchantCampaigns.IgnoreQueryFilters().SingleAsync(c => c.Id == campaign.Id),
        });

        Assert.All(stored.Recipients, recipient => Assert.Equal(RecipientStatus.Sent, recipient.Status));
        Assert.All(stored.Recipients, recipient => Assert.NotNull(recipient.SentAtUtc));
        Assert.Equal(2, stored.Campaign.SentCount);

        // A drained queue closes itself: leaving it Queued would make the worker re-claim it forever.
        Assert.Equal(CampaignStatus.Completed, stored.Campaign.Status);
        Assert.NotNull(stored.Campaign.CompletedAtUtc);
        Assert.Equal(0, await worker.DispatchOnceAsync());
    }

    [PostgresFact]
    public async Task RateLimit_PausesTheWholeWorker_AndLeavesTheRecipientPending()
    {
        await using var factory = new CampaignApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 93202);
        await V060CampaignTestSupport.SeedCustomersAsync(factory, merchant.TenantId, (95011, false, false));
        var campaign = await V060CampaignTestSupport.CreateCampaignAsync(merchant, "worker-93202");

        var worker = ResolveWorker(factory);
        var limiter = factory.Services.GetRequiredService<CampaignRateLimiter>();

        factory.TelegramSender.MessageFailure = _ => new TelegramRateLimitException(4, "Too Many Requests");

        Assert.Equal(0, await worker.DispatchOnceAsync());
        Assert.True(limiter.IsPaused(out var pausedFor));
        Assert.InRange(pausedFor, 1, 4);

        // The claimed recipient was released, not burned: it is still Pending with an untouched attempt counter.
        var released = await LoadRecipientAsync(factory, merchant.TenantId, campaign.Id);
        Assert.Equal(RecipientStatus.Pending, released.Status);
        Assert.Equal(0, released.AttemptCount);
        Assert.Null(released.ErrorCode);

        var campaignAfter = await LoadCampaignAsync(factory, merchant.TenantId, campaign.Id);

        // Claiming flips the campaign to Sending; a 429 pauses the worker but must not roll that back or mark anything
        // blocked/failed.
        Assert.Equal(CampaignStatus.Sending, campaignAfter.Status);
        Assert.Equal(0, campaignAfter.BlockedCount);
        Assert.Equal(0, campaignAfter.FailedCount);

        // While the pause holds, no message leaves the process at all.
        Assert.Equal(0, await worker.DispatchOnceAsync());
        Assert.Empty(factory.TelegramSender.MarkupMessages);

        // Once Telegram's retry_after has elapsed the same recipient is picked up by the next tick.
        factory.TelegramSender.MessageFailure = null;
        limiter.Reset();

        Assert.Equal(1, await V060CampaignTestSupport.DispatchUntilQuietAsync(worker));
        Assert.Single(factory.TelegramSender.MarkupMessages);
        Assert.Equal(
            RecipientStatus.Sent,
            (await LoadRecipientAsync(factory, merchant.TenantId, campaign.Id)).Status);
    }

    [PostgresFact]
    public async Task Forbidden_MarksTheRecipientBlocked_FlagsTheCustomer_AndIsNeverRetried()
    {
        await using var factory = new CampaignApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 93203);
        const long unreachable = 95021;
        await V060CampaignTestSupport.SeedCustomersAsync(
            factory,
            merchant.TenantId,
            (unreachable, false, false),
            (95022, false, false));
        var campaign = await V060CampaignTestSupport.CreateCampaignAsync(merchant, "worker-93203");

        var worker = ResolveWorker(factory);
        factory.TelegramSender.MessageFailure = chatId => chatId == unreachable
            ? new DomainException("channel_permission_denied", "Forbidden: bot was blocked by the user")
            : null;

        Assert.Equal(1, await V060CampaignTestSupport.DispatchUntilQuietAsync(worker));

        var blocked = await WithDbAsync(factory, merchant.TenantId, db => db.MerchantCampaignRecipients
            .IgnoreQueryFilters()
            .SingleAsync(r => r.CampaignId == campaign.Id && r.TelegramUserId == unreachable));

        Assert.Equal(RecipientStatus.Blocked, blocked.Status);
        Assert.Equal("channel_permission_denied", blocked.ErrorCode);
        Assert.Equal(0, blocked.AttemptCount);

        var customer = await WithDbAsync(factory, merchant.TenantId, db => db.Customers
            .IgnoreQueryFilters()
            .SingleAsync(c => c.TelegramUserId == unreachable));
        Assert.True(customer.IsBotBlocked);

        // A blocked recipient is terminal: the next tick must not spend a request on it again.
        factory.TelegramSender.MessageFailure = null;
        var before = factory.TelegramSender.MarkupMessages.Count;
        Assert.Equal(0, await worker.DispatchOnceAsync());
        Assert.Equal(before, factory.TelegramSender.MarkupMessages.Count);

        var campaignAfter = await LoadCampaignAsync(factory, merchant.TenantId, campaign.Id);
        Assert.Equal(1, campaignAfter.BlockedCount);
        Assert.Equal(0, campaignAfter.FailedCount);
    }

    [PostgresFact]
    public async Task Dispatch_InterleavesCampaignsAcrossShops_InsteadOfFinishingOneFirst()
    {
        await using var factory = new CampaignApiFactory();
        var first = await MerchantTestClient.CreateAsync(factory, 93204);
        var second = await MerchantTestClient.CreateAsync(factory, 93205);

        await V060CampaignTestSupport.SeedCustomersAsync(
            factory,
            first.TenantId,
            (95031, false, false),
            (95032, false, false),
            (95033, false, false));
        await V060CampaignTestSupport.SeedCustomersAsync(
            factory,
            second.TenantId,
            (95041, false, false),
            (95042, false, false),
            (95043, false, false));

        await V060CampaignTestSupport.CreateCampaignAsync(first, "worker-fairness-93204");
        await V060CampaignTestSupport.CreateCampaignAsync(second, "worker-fairness-93205");

        var worker = ResolveWorker(factory);
        var sent = await worker.DispatchOnceAsync();

        Assert.Equal(6, sent);

        // The order of the send calls is the fairness contract: the two shops alternate, so neither waits behind the
        // other's backlog. Totals alone would pass even if one shop drained completely first.
        var order = factory.TelegramSender.MarkupMessages
            .Select(message => message.ChatId < 95_040 ? first.TenantId : second.TenantId)
            .ToList();

        Assert.Equal(3, order.Count(id => id == first.TenantId));
        Assert.Equal(3, order.Count(id => id == second.TenantId));
        for (var index = 1; index < order.Count; index++)
        {
            Assert.NotEqual(order[index - 1], order[index]);
        }
    }

    [PostgresFact]
    public async Task Cancel_StopsEveryRemainingRecipient_AndTheWorkerMovesOn()
    {
        await using var factory = new CampaignApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 93206);
        await V060CampaignTestSupport.SeedCustomersAsync(
            factory,
            merchant.TenantId,
            (95051, false, false),
            (95052, false, false),
            (95053, false, false));

        var campaign = await V060CampaignTestSupport.CreateCampaignAsync(merchant, "worker-cancel-93206");

        // A campaign caught mid-dispatch: the worker already claimed some rows, three are still waiting, and the shop
        // pulls the plug.
        var worker = ResolveWorker(factory);
        await WithDbAsync(factory, merchant.TenantId, async db =>
        {
            var row = await db.MerchantCampaigns.IgnoreQueryFilters().SingleAsync(c => c.Id == campaign.Id);
            row.Status = CampaignStatus.Sending;
            row.StartedAtUtc = DateTimeOffset.UtcNow;
            return await db.SaveChangesAsync();
        });

        var cancelled = await merchant.Client.PostAsync(
            $"/api/v1/merchant/campaigns/{campaign.Id}/cancel",
            content: null);
        Assert.Equal(System.Net.HttpStatusCode.OK, cancelled.StatusCode);

        var recipients = await WithDbAsync(factory, merchant.TenantId, db => db.MerchantCampaignRecipients
            .IgnoreQueryFilters()
            .Where(r => r.CampaignId == campaign.Id)
            .ToListAsync());

        Assert.DoesNotContain(recipients, r => r.Status == RecipientStatus.Pending);

        // Whatever the first tick left behind is now Cancelled, and the worker claims nothing from a cancelled campaign.
        var before = factory.TelegramSender.MarkupMessages.Count;
        Assert.Equal(0, await worker.DispatchOnceAsync());
        Assert.Equal(before, factory.TelegramSender.MarkupMessages.Count);
        Assert.Equal(CampaignStatus.Cancelled, (await LoadCampaignAsync(factory, merchant.TenantId, campaign.Id)).Status);
    }

    private static CampaignDispatchWorker ResolveWorker(CampaignApiFactory factory)
    {
        // A fresh budget for every scenario: the limiter is process-wide by design, so a previous test must not throttle
        // this one.
        factory.Services.GetRequiredService<CampaignRateLimiter>().Reset();
        return factory.Services.GetRequiredService<CampaignDispatchWorker>();
    }

    private static Task<TelegramCrm.Domain.Entities.MerchantCampaignRecipient> LoadRecipientAsync(
        CampaignApiFactory factory,
        Guid tenantId,
        Guid campaignId) =>
        WithDbAsync(factory, tenantId, db => db.MerchantCampaignRecipients
            .IgnoreQueryFilters()
            .SingleAsync(r => r.CampaignId == campaignId));

    private static Task<TelegramCrm.Domain.Entities.MerchantCampaign> LoadCampaignAsync(
        CampaignApiFactory factory,
        Guid tenantId,
        Guid campaignId) =>
        WithDbAsync(factory, tenantId, db => db.MerchantCampaigns
            .IgnoreQueryFilters()
            .SingleAsync(c => c.Id == campaignId));
}
