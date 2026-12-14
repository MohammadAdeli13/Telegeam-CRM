using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Npgsql;
using TelegramCrm.Application.Campaigns;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;
using static TelegramCrm.IntegrationTests.Support.V060DigitalTestSupport;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.6.0-contract §3.1, §3.4, §3.5, §4.5 and §8.3 routes 22–27: the composer's audience preview, the single-transaction
/// create with its snapshot, the Idempotency-Key contract, the two hard quotas, cancellation and cross-tenant isolation.
/// </summary>
/// <remarks>
/// Every assertion here depends on SQL the in-memory provider cannot imitate — the unique index on
/// <c>(CampaignId, CustomerId)</c>, the 24-hour window count and the one-statement cancel — so all of it runs against the
/// real PostgreSQL container.
/// </remarks>
public sealed class V060CampaignTests
{
    [PostgresFact]
    public async Task Preview_SplitsMatchedAudienceIntoEligibleOptOutAndBlocked()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 93101);
        await SeedCustomersAsync(
            factory,
            merchant.TenantId,
            (94001, false, false),
            (94002, false, false),
            (94003, true, false),
            (94004, false, true));

        var preview = await PreviewAsync(merchant, "all");

        Assert.Equal(4, preview.TotalMatched);
        Assert.Equal(2, preview.EligibleCount);
        Assert.Equal(1, preview.SkippedOptOutCount);
        Assert.Equal(1, preview.SkippedBlockedCount);
        Assert.Equal(3, preview.RemainingDailyQuota);

        // Skipped buyers are explained, not hidden: the merchant sees the real reach of the send.
        Assert.Equal(
            preview.TotalMatched,
            preview.EligibleCount + preview.SkippedOptOutCount + preview.SkippedBlockedCount);
    }

    [PostgresFact]
    public async Task Create_SnapshotsEligibleRecipients_AndCountsThem()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 93102);
        await SeedCustomersAsync(
            factory,
            merchant.TenantId,
            (94011, false, false),
            (94012, false, false),
            (94013, true, false));

        var (response, campaign) = await CreateAsync(merchant, "all", key: "campaign-create-93102-a");

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.NotNull(campaign);
        Assert.Equal("Queued", campaign!.Status);
        Assert.Equal(3, campaign.TotalMatched);
        Assert.Equal(2, campaign.EligibleCount);
        Assert.Equal(1, campaign.SkippedOptOutCount);
        Assert.Equal(0, campaign.SentCount);

        var recipients = await WithDbAsync(
            factory,
            merchant.TenantId,
            db => db.MerchantCampaignRecipients
                .IgnoreQueryFilters()
                .Where(r => r.CampaignId == campaign.Id)
                .ToListAsync());

        // Only the eligible half is snapshotted: a campaign never stores a recipient it refuses to message.
        Assert.Equal(2, recipients.Count);
        Assert.All(recipients, r => Assert.Equal(RecipientStatus.Pending, r.Status));
        // Progress describes the snapshot, not the audience: the opted-out buyer was never enqueued.
        Assert.Equal(2, campaign.Progress!.Total);
        Assert.Equal(2, campaign.Progress.Pending);
    }

    [PostgresFact]
    public async Task Create_IsIdempotent_AndRejectsAReusedKeyWithADifferentBody()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 93103);
        await SeedCustomersAsync(factory, merchant.TenantId, (94021, false, false));

        const string key = "campaign-create-93103-a";
        var (first, original) = await CreateAsync(merchant, "all", key);
        Assert.Equal(HttpStatusCode.Created, first.StatusCode);
        Assert.False(first.Headers.Contains("Idempotent-Replay"));

        // Same key, same body: the stored response comes back and nothing new is written.
        var (replay, repeated) = await CreateAsync(merchant, "all", key);
        Assert.Equal(HttpStatusCode.Created, replay.StatusCode);
        Assert.True(replay.Headers.TryGetValues("Idempotent-Replay", out var values) && values.Single() == "true");
        Assert.Equal(original!.Id, repeated!.Id);

        var campaignCount = await WithDbAsync(
            factory,
            merchant.TenantId,
            db => db.MerchantCampaigns.IgnoreQueryFilters().CountAsync());
        Assert.Equal(1, campaignCount);

        // Same key, different body: 409, because the caller is asking for a *different* campaign under an old key.
        var conflict = await PostDraftAsync(merchant, "all", key, title: "Different title");
        Assert.Equal(HttpStatusCode.Conflict, conflict.StatusCode);
        Assert.Equal("idempotency_key_reused", await CodeAsync(conflict));

        // No key at all: 400 before anything is touched.
        var missing = await PostDraftAsync(merchant, "all", key: null);
        Assert.Equal(HttpStatusCode.BadRequest, missing.StatusCode);
        Assert.Equal("idempotency_key_required", await CodeAsync(missing));
    }

    [PostgresFact]
    public async Task Create_RefusesAFourthCampaignWithinTwentyFourHours()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 93104);
        await SeedCustomersAsync(factory, merchant.TenantId, (94031, false, false));

        for (var index = 0; index < 3; index++)
        {
            var (response, _) = await CreateAsync(merchant, "all", $"campaign-quota-93104-{index}");
            Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        }

        var (fourth, _) = await CreateAsync(merchant, "all", "campaign-quota-93104-4");
        Assert.Equal(HttpStatusCode.TooManyRequests, fourth.StatusCode);

        var problem = await fourth.Content.ReadFromJsonAsync<CampaignProblem>(Json);
        Assert.Equal("campaign_rate_limited", problem!.Code);
        Assert.Equal("daily", problem.Limit);
        Assert.True(problem.RetryAfterSeconds is > 0 and <= 86_400);

        // The quota is a promise about what is queued: nothing from the refused attempt may exist.
        var campaigns = await WithDbAsync(
            factory,
            merchant.TenantId,
            db => db.MerchantCampaigns.IgnoreQueryFilters().CountAsync());
        Assert.Equal(3, campaigns);
    }

    [PostgresFact]
    public async Task Create_RefusesAnAudienceLargerThanTheRecipientCap()
    {
        await using var factory = new CrmApiFactory(new Dictionary<string, string?>
        {
            ["Campaigns:MaxRecipientsPerCampaign"] = "2",
        });
        var merchant = await MerchantTestClient.CreateAsync(factory, 93105);
        await SeedCustomersAsync(
            factory,
            merchant.TenantId,
            (94041, false, false),
            (94042, false, false),
            (94043, false, false));

        var (response, _) = await CreateAsync(merchant, "all", "campaign-recipients-93105");

        Assert.Equal(HttpStatusCode.TooManyRequests, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<CampaignProblem>(Json);
        Assert.Equal("campaign_rate_limited", problem!.Code);
        Assert.Equal("recipients", problem.Limit);
        Assert.Equal(0, await WithDbAsync(
            factory,
            merchant.TenantId,
            db => db.MerchantCampaigns.IgnoreQueryFilters().CountAsync()));
    }

    [PostgresFact]
    public async Task Cancel_StopsEveryPendingRecipientInOneStatement_AndThenRefusesASecondCancel()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 93106);
        await SeedCustomersAsync(
            factory,
            merchant.TenantId,
            (94051, false, false),
            (94052, false, false),
            (94053, false, false));

        var (_, campaign) = await CreateAsync(merchant, "all", "campaign-cancel-93106");

        var cancelled = await merchant.Client.PostAsync(
            $"/api/v1/merchant/campaigns/{campaign!.Id}/cancel",
            content: null);

        Assert.Equal(HttpStatusCode.OK, cancelled.StatusCode);
        var body = await cancelled.Content.ReadFromJsonAsync<CampaignDto>(Json);
        Assert.Equal("Cancelled", body!.Status);
        Assert.Equal(0, body.Progress!.Pending);
        Assert.Equal(3, body.Progress.Cancelled);

        var pending = await WithDbAsync(
            factory,
            merchant.TenantId,
            db => db.MerchantCampaignRecipients
                .IgnoreQueryFilters()
                .CountAsync(r => r.CampaignId == campaign.Id && r.Status == RecipientStatus.Pending));
        Assert.Equal(0, pending);

        var again = await merchant.Client.PostAsync(
            $"/api/v1/merchant/campaigns/{campaign.Id}/cancel",
            content: null);
        Assert.Equal(HttpStatusCode.Conflict, again.StatusCode);
        Assert.Equal("campaign_not_cancellable", await CodeAsync(again));
    }

    [PostgresFact]
    public async Task Get_IsScopedToTheOwningShop_AndTheListReportsItOnlyThere()
    {
        await using var factory = new CrmApiFactory();
        var owner = await MerchantTestClient.CreateAsync(factory, 93107);
        var other = await MerchantTestClient.CreateAsync(factory, 93108);
        await SeedCustomersAsync(factory, owner.TenantId, (94061, false, false));

        var (_, campaign) = await CreateAsync(owner, "all", "campaign-tenant-93107");

        var mine = await owner.Client.GetAsync($"/api/v1/merchant/campaigns/{campaign!.Id}");
        Assert.Equal(HttpStatusCode.OK, mine.StatusCode);

        // A campaign id is not a capability: another shop sees the same 404 as a non-existent one.
        var theirs = await other.Client.GetAsync($"/api/v1/merchant/campaigns/{campaign.Id}");
        Assert.Equal(HttpStatusCode.NotFound, theirs.StatusCode);
        Assert.Equal("campaign_not_found", await CodeAsync(theirs));

        var list = await owner.Client.GetFromJsonAsync<CampaignPageDto>("/api/v1/merchant/campaigns?page=1&pageSize=20", Json);
        Assert.Equal(1, list!.Total);
        Assert.Single(list.Items);

        var otherList = await other.Client.GetFromJsonAsync<CampaignPageDto>(
            "/api/v1/merchant/campaigns?page=1&pageSize=20",
            Json);
        Assert.Equal(0, otherList!.Total);
    }

    [PostgresFact]
    public async Task Draft_RejectsEmptyAndOverlongBodies_UnknownTokensAndUntaggedAudiences()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 93109);
        await SeedCustomersAsync(factory, merchant.TenantId, (94071, false, false));

        var emptyTitle = await PostDraftAsync(merchant, "all", "campaign-invalid-93109-a", title: "   ");
        Assert.Equal(HttpStatusCode.UnprocessableEntity, emptyTitle.StatusCode);
        Assert.Equal("campaign_body_invalid", await CodeAsync(emptyTitle));

        var longBody = await PostDraftAsync(
            merchant,
            "all",
            "campaign-invalid-93109-b",
            body: new string('م', MerchantCampaign.MaxBodyLength + 1));
        Assert.Equal(HttpStatusCode.UnprocessableEntity, longBody.StatusCode);
        Assert.Equal("campaign_body_invalid", await CodeAsync(longBody));

        // A placeholder the renderer cannot substitute is refused at authoring time, with the offending tokens named.
        var unknown = await PostDraftAsync(merchant, "all", "campaign-invalid-93109-c", body: "سلام {discount} عزیز");
        Assert.Equal(HttpStatusCode.UnprocessableEntity, unknown.StatusCode);
        Assert.Equal("campaign_body_invalid", await CodeAsync(unknown));
        Assert.Contains("{discount}", await unknown.Content.ReadAsStringAsync());

        var byTag = await PostDraftAsync(merchant, "byTag", "campaign-invalid-93109-d");
        Assert.Equal(HttpStatusCode.UnprocessableEntity, byTag.StatusCode);
        Assert.Equal("campaign_audience_invalid", await CodeAsync(byTag));

        var nonsense = await PostDraftAsync(merchant, "everyone", "campaign-invalid-93109-e");
        Assert.Equal(HttpStatusCode.UnprocessableEntity, nonsense.StatusCode);
        Assert.Equal("campaign_audience_invalid", await CodeAsync(nonsense));
    }

    [PostgresFact]
    public async Task TestSend_RendersTheShopHeader_AnEscapedBody_AndTheMandatoryOptOutButton()
    {
        await using var factory = new CrmApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 93110);
        await SeedCustomersAsync(factory, merchant.TenantId, (94081, false, false));

        var response = await PostDraftAsync(
            merchant,
            "all",
            key: null,
            path: "test-send",
            body: "سلام {customer_name}! <script>alert(1)</script> تخفیف ویژه");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var sent = Assert.Single(factory.TelegramSender.MarkupMessages);
        Assert.Contains("&lt;script&gt;", sent.Text);
        Assert.DoesNotContain("<script>", sent.Text);

        // The shop header is mandatory and the buyer name has nowhere to come from in a test send.
        Assert.Contains("📢", sent.Text);

        // The exit button is part of the message, not an option: without it the send would violate §5.5.
        Assert.Contains($"co:{merchant.TenantId:N}", sent.ReplyMarkupJson);
        Assert.Contains("inline_keyboard", sent.ReplyMarkupJson);

        // No daily quota is consumed by a test send.
        var preview = await PreviewAsync(merchant, "all");
        Assert.Equal(3, preview.RemainingDailyQuota);
    }

    /// <summary>
    /// The migration proof for M3: <c>Up</c> builds the two tables, three customer columns, the unique recipient guard and
    /// the audience check constraint; <c>Down</c> reverses exactly that; and the model snapshot agrees with the code.
    /// </summary>
    [PostgresFact]
    public async Task Migration_UpDownUp_LeavesNoPendingModelChanges()
    {
        var connectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable)!;
        var connection = new NpgsqlConnectionStringBuilder(connectionString);
        var name = $"crm_v060_campaigns_migration_{Guid.NewGuid():N}";
        var adminBuilder = new NpgsqlConnectionStringBuilder(connectionString) { Database = "postgres" };
        await using var admin = new NpgsqlConnection(adminBuilder.ConnectionString);
        await admin.OpenAsync();
        await using (var create = new NpgsqlCommand($"CREATE DATABASE \"{name}\"", admin))
        {
            await create.ExecuteNonQueryAsync();
        }

        try
        {
            var options = new DbContextOptionsBuilder<CrmDbContext>()
                .UseNpgsql(new NpgsqlConnectionStringBuilder(connection.ConnectionString) { Database = name }
                    .ConnectionString)
                .Options;

            await using var db = new CrmDbContext(options, new TenantContext());
            var migrator = db.GetService<IMigrator>();

            await migrator.MigrateAsync("20261214120500_AddV060DigitalDelivery");
            Assert.False(db.Database.HasPendingModelChanges());

            await migrator.MigrateAsync("20261214121000_AddV060Campaigns");
            Assert.Contains("20261214121000_AddV060Campaigns", await db.Database.GetAppliedMigrationsAsync());
            Assert.False(db.Database.HasPendingModelChanges());

            foreach (var column in new[] { "MarketingOptOut", "MarketingOptOutAtUtc", "IsBotBlocked" })
            {
                Assert.Equal(1, await db.Database.SqlQueryRaw<int>(
                    """SELECT count(*)::int AS "Value" FROM information_schema.columns WHERE table_name = 'Customers' AND column_name = {0}""",
                    column).SingleAsync());
            }

            foreach (var index in new[]
                     {
                         "IX_MerchantCampaigns_TenantStatusCreated",
                         "IX_MerchantCampaignRecipients_StatusCampaignId",
                         "UX_MerchantCampaignRecipients_CampaignCustomer",
                         "IX_MerchantCampaignRecipients_TenantCampaign",
                     })
            {
                Assert.Equal(1, await db.Database.SqlQueryRaw<int>(
                    """SELECT count(*)::int AS "Value" FROM pg_indexes WHERE indexname = {0}""",
                    index).SingleAsync());
            }

            Assert.Equal(1, await db.Database.SqlQueryRaw<int>(
                """SELECT count(*)::int AS "Value" FROM pg_constraint WHERE conname = 'CK_MerchantCampaigns_Audience'""")
                .SingleAsync());

            await migrator.MigrateAsync("20261214120500_AddV060DigitalDelivery");
            Assert.DoesNotContain("20261214121000_AddV060Campaigns", await db.Database.GetAppliedMigrationsAsync());
            Assert.Equal(0, await db.Database.SqlQueryRaw<int>(
                """SELECT count(*)::int AS "Value" FROM information_schema.tables WHERE table_name = 'MerchantCampaigns'""")
                .SingleAsync());

            await migrator.MigrateAsync("20261214121000_AddV060Campaigns");
            Assert.False(db.Database.HasPendingModelChanges());
        }
        finally
        {
            await using var drop = new NpgsqlCommand($"DROP DATABASE \"{name}\" WITH (FORCE)", admin);
            await drop.ExecuteNonQueryAsync();
        }
    }

    private static async Task SeedCustomersAsync(
        CrmApiFactory factory,
        Guid tenantId,
        params (long TelegramUserId, bool OptOut, bool Blocked)[] customers)
    {
        await WithDbAsync(factory, tenantId, async db =>
        {
            var now = DateTimeOffset.UtcNow;
            foreach (var (telegramUserId, optOut, blocked) in customers)
            {
                db.Customers.Add(new Customer
                {
                    TenantId = tenantId,
                    TelegramUserId = telegramUserId,
                    DisplayName = $"Buyer {telegramUserId}",
                    MarketingOptOut = optOut,
                    MarketingOptOutAtUtc = optOut ? now : null,
                    IsBotBlocked = blocked,
                    CreatedAt = now,
                    UpdatedAt = now,
                });
            }

            await db.SaveChangesAsync();
            return true;
        });
    }

    private static async Task<CampaignPreviewDto> PreviewAsync(MerchantTestClient merchant, string audienceType)
    {
        var response = await merchant.Client.PostAsJsonAsync(
            "/api/v1/merchant/campaigns/preview",
            new { audience = new { audienceType } },
            Json);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<CampaignPreviewDto>(Json))!;
    }

    private static async Task<(HttpResponseMessage Response, CampaignDto? Campaign)> CreateAsync(
        MerchantTestClient merchant,
        string audienceType,
        string? key)
    {
        var response = await PostDraftAsync(merchant, audienceType, key);
        var campaign = response.IsSuccessStatusCode
            ? await response.Content.ReadFromJsonAsync<CampaignDto>(Json)
            : null;

        return (response, campaign);
    }

    private static async Task<HttpResponseMessage> PostDraftAsync(
        MerchantTestClient merchant,
        string audienceType,
        string? key,
        string title = "پیام فروشگاه",
        string body = "سلام {customer_name} عزیز، از {shop_name} خرید کنید.",
        string path = "campaigns")
    {
        using var request = new HttpRequestMessage(
            HttpMethod.Post,
            $"/api/v1/merchant/campaigns/{(path == "campaigns" ? string.Empty : path)}")
        {
            Content = JsonContent.Create(
                new
                {
                    title,
                    messageBody = body,
                    audience = new { audienceType },
                    ctaType = "none",
                },
                options: Json),
        };

        if (key is not null)
        {
            request.Headers.Add("Idempotency-Key", key);
        }

        return await merchant.Client.SendAsync(request);
    }

    private static async Task<string?> CodeAsync(HttpResponseMessage response)
    {
        var problem = await response.Content.ReadFromJsonAsync<CampaignProblem>(Json);
        return problem!.Code;
    }

    private sealed record CampaignProblem(string? Code, string? Limit, int? RetryAfterSeconds);
}
