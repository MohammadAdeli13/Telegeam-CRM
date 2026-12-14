using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Campaigns;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Infrastructure.Campaigns;

namespace TelegramCrm.IntegrationTests.Support;

/// <summary>
/// Seeds and drives the v0.6.0 campaign lane from tests: shop customers with a chosen opt-out/blocked state, the dispatch
/// worker's single tick, and a webhook <c>callback_query</c> payload.
/// </summary>
internal static class V060CampaignTestSupport
{
    /// <summary>
    /// Adds one <c>Customer</c> per tuple in the shop, bypassing the order flow: a campaign audience is a property of the
    /// customer rows, not of how they got there.
    /// </summary>
    internal static async Task SeedCustomersAsync(
        CrmApiFactory factory,
        Guid tenantId,
        params (long TelegramUserId, bool OptOut, bool Blocked)[] customers)
    {
        await V060DigitalTestSupport.WithDbAsync(factory, tenantId, async db =>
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

    /// <summary>
    /// Runs dispatch ticks until the worker stops making progress. The production loop ticks on a timer and the global
    /// budget deliberately refuses a burst inside one millisecond, so a single tick is not guaranteed to drain a batch.
    /// </summary>
    internal static async Task<int> DispatchUntilQuietAsync(CampaignDispatchWorker worker, int maxTicks = 12)
    {
        var total = 0;
        for (var tick = 0; tick < maxTicks; tick++)
        {
            var sent = await worker.DispatchOnceAsync();
            total += sent;
            if (sent == 0)
            {
                break;
            }
        }

        return total;
    }

    /// <summary>Creates a campaign through the merchant API and returns the stored row.</summary>
    internal static async Task<CampaignDto> CreateCampaignAsync(
        MerchantTestClient merchant,
        string key,
        string audienceType = "all",
        string? body = null,
        string title = "پیام فروشگاه")
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/merchant/campaigns")
        {
            Content = JsonContent.Create(
                new
                {
                    title,
                    messageBody = body ?? "سلام {customer_name} عزیز، از {shop_name} دیدن کنید.",
                    audience = new { audienceType },
                    ctaType = "none",
                },
                options: V060DigitalTestSupport.Json),
        };

        request.Headers.Add("Idempotency-Key", key);

        var response = await merchant.Client.SendAsync(request);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);

        return (await response.Content.ReadFromJsonAsync<CampaignDto>(V060DigitalTestSupport.Json))!;
    }

    /// <summary>Builds the Bot API <c>callback_query</c> update a buyer's tap produces.</summary>
    internal static object CallbackUpdate(long telegramUserId, string? data, long chatId, int messageId = 555) => new
    {
        update_id = 7001L,
        callback_query = new
        {
            id = $"cb-{telegramUserId}-{messageId}",
            from = new { id = telegramUserId, is_bot = false, first_name = "Buyer" },
            message = new
            {
                message_id = messageId,
                chat = new { id = chatId, type = "private" },
                date = 1_766_000_000L,
                text = "campaign",
            },
            data,
        },
    };

    internal static async Task<HttpResponseMessage> PostCallbackAsync(
        CrmApiFactory factory,
        object update,
        string? secret = CrmApiFactory.WebhookSecret)
    {
        using var client = factory.CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/telegram/webhook")
        {
            Content = JsonContent.Create(update, options: V060DigitalTestSupport.Json),
        };

        if (secret is not null)
        {
            request.Headers.Add("X-Telegram-Bot-Api-Secret-Token", secret);
        }

        return await client.SendAsync(request);
    }
}

/// <summary>
/// Host that also wires the campaign lane, so the worker, the opt-out handler and the endpoints exist even before the
/// composition root carries the single <c>AddV060Campaigns</c> call. Idempotent: when the lane is already registered the
/// block is skipped, so the tests behave identically before and after that wiring lands.
/// </summary>
internal sealed class CampaignApiFactory : CrmApiFactory
{
    public CampaignApiFactory()
        : this(extraConfiguration: null)
    {
    }

    public CampaignApiFactory(IReadOnlyDictionary<string, string?>? extraConfiguration)
        : base(Merge(extraConfiguration))
    {
    }

    private static Dictionary<string, string?> Merge(IReadOnlyDictionary<string, string?>? extra)
    {
        var settings = new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            // The timer must never run in a test: every tick is driven explicitly.
            ["Campaigns:EnableDispatchWorker"] = "false",
        };

        if (extra is not null)
        {
            foreach (var (key, value) in extra)
            {
                settings[key] = value;
            }
        }

        return settings;
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);

        builder.ConfigureTestServices(services =>
        {
            // Registered before the lane below so that its TryAddSingleton(TimeProvider.System) keeps this one: the
            // dispatch budget must be paced by a clock the test controls, not by the speed of the CI runner.
            services.AddSingleton<TimeProvider>(new SteppingTimeProvider());

            if (services.Any(d => d.ServiceType == typeof(CampaignDispatchWorker)))
            {
                return;
            }

            var configuration = new ConfigurationBuilder()
                .AddInMemoryCollection(new Dictionary<string, string?>
                {
                    ["Campaigns:EnableDispatchWorker"] = "false",
                })
                .Build();

            services.AddV060Campaigns(configuration);
        });
    }
}
