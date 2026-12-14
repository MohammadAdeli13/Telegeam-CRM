using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using TelegramCrm.Domain.Entities;
using TelegramCrm.IntegrationTests.Support;
using static TelegramCrm.IntegrationTests.Support.V060CampaignTestSupport;
using static TelegramCrm.IntegrationTests.Support.V060DigitalTestSupport;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// The buyer's side of the campaign lane: one tap stops the ads (v0.6.0-contract §5.6/§5.7, §8.3 routes 28–30), the
/// storefront switch writes the same column, and a blocked bot is forgotten while the opt-out is not.
/// </summary>
public sealed class V060OptOutTests
{
    [PostgresFact]
    public async Task Callback_OptsTheBuyerOut_AcksAndReplacesTheButtonWithResubscribe()
    {
        await using var factory = new CampaignApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 93301);
        const long buyer = 95301;
        await SeedCustomersAsync(factory, merchant.TenantId, (buyer, false, false));

        var response = await PostCallbackAsync(
            factory,
            CallbackUpdate(buyer, $"co:{merchant.TenantId:N}", chatId: buyer));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var customer = await LoadCustomerAsync(factory, merchant.TenantId, buyer);
        Assert.True(customer.MarketingOptOut);
        Assert.NotNull(customer.MarketingOptOutAtUtc);

        // Instant feedback on the tap, then the same message is re-drawn with the reverse action.
        var answer = Assert.Single(factory.TelegramSender.CallbackAnswers);
        Assert.Equal($"cb-{buyer}-555", answer.CallbackQueryId);

        var edit = Assert.Single(factory.TelegramSender.ReplyMarkupEdits);
        Assert.Equal(buyer, edit.ChatId);
        Assert.Equal(555, edit.MessageId);
        Assert.NotNull(edit.ReplyMarkupJson);
        Assert.Contains($"co1:{merchant.TenantId:N}", edit.ReplyMarkupJson);
    }

    [PostgresFact]
    public async Task Callback_SecondTapResubscribes()
    {
        await using var factory = new CampaignApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 93302);
        const long buyer = 95302;
        await SeedCustomersAsync(factory, merchant.TenantId, (buyer, true, false));

        var response = await PostCallbackAsync(
            factory,
            CallbackUpdate(buyer, $"co1:{merchant.TenantId:N}", chatId: buyer));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var customer = await LoadCustomerAsync(factory, merchant.TenantId, buyer);
        Assert.False(customer.MarketingOptOut);
        Assert.Null(customer.MarketingOptOutAtUtc);
        Assert.Single(factory.TelegramSender.CallbackAnswers);

        var edit = Assert.Single(factory.TelegramSender.ReplyMarkupEdits);
        Assert.Contains($"co:{merchant.TenantId:N}", edit.ReplyMarkupJson);
    }

    [PostgresFact]
    public async Task Callback_MalformedUnknownOrForeignPayload_IsAcked_AndChangesNothing()
    {
        await using var factory = new CampaignApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 93303);
        const long buyer = 95303;
        await SeedCustomersAsync(factory, merchant.TenantId, (buyer, false, false));

        var payloads = new[]
        {
            (string?)"zzz",
            "co:not-a-guid",
            "co1:",
            $"co:{Guid.NewGuid():N}",
            null,
        };

        for (var index = 0; index < payloads.Length; index++)
        {
            var response = await PostCallbackAsync(
                factory,
                CallbackUpdate(buyer, payloads[index], chatId: buyer, messageId: 600 + index));

            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        }

        // Every tap is answered so the buyer's spinner stops, and none of them moved state or rewrote a keyboard.
        Assert.Equal(payloads.Length, factory.TelegramSender.CallbackAnswers.Count);
        Assert.Empty(factory.TelegramSender.ReplyMarkupEdits);

        var customer = await LoadCustomerAsync(factory, merchant.TenantId, buyer);
        Assert.False(customer.MarketingOptOut);
        Assert.Null(customer.MarketingOptOutAtUtc);
    }

    [PostgresFact]
    public async Task Callback_ForAKnownTenantButUnknownBuyer_IsAckedWithoutTouchingAnyone()
    {
        await using var factory = new CampaignApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 93304);
        await SeedCustomersAsync(factory, merchant.TenantId, (95311, true, false));

        var response = await PostCallbackAsync(
            factory,
            CallbackUpdate(95_312, $"co1:{merchant.TenantId:N}", chatId: 95_312));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Single(factory.TelegramSender.CallbackAnswers);
        Assert.Empty(factory.TelegramSender.ReplyMarkupEdits);
        Assert.True((await LoadCustomerAsync(factory, merchant.TenantId, 95311)).MarketingOptOut);
    }

    [PostgresFact]
    public async Task OrderingAgain_ClearsTheBotBlock_ButNotTheOptOut()
    {
        await using var factory = new CampaignApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 93305);
        const long buyer = 95321;
        var buyerClient = await CreateCustomerAsync(factory, buyer);

        await EnableCardToCardAsync(merchant);
        var productId = await CreateProductAsync(merchant, "گلدان سرامیکی", 480_000m, stock: 5);
        await PlaceCardToCardOrderAsync(buyerClient, merchant.Slug, productId, quantity: 1);

        // The buyer tapped «stop» and had also blocked the bot at some earlier point.
        await WithDbAsync(factory, merchant.TenantId, async db =>
        {
            var row = await db.Customers.IgnoreQueryFilters()
                .SingleAsync(c => c.TenantId == merchant.TenantId && c.TelegramUserId == buyer);
            row.MarketingOptOut = true;
            row.MarketingOptOutAtUtc = DateTimeOffset.UtcNow;
            row.IsBotBlocked = true;
            return await db.SaveChangesAsync();
        });

        await PlaceCardToCardOrderAsync(buyerClient, merchant.Slug, productId, quantity: 1);

        // A fresh order proves the bot is reachable again; it says nothing about promotional consent (§2.11).
        var customer = await LoadCustomerAsync(factory, merchant.TenantId, buyer);
        Assert.False(customer.IsBotBlocked);
        Assert.True(customer.MarketingOptOut);
        Assert.NotNull(customer.MarketingOptOutAtUtc);
    }

    [PostgresFact]
    public async Task StorefrontPreferences_RoundTrip_AndStayInsideTheirShop()
    {
        await using var factory = new CampaignApiFactory();
        var shop = await MerchantTestClient.CreateAsync(factory, 93306);
        var otherShop = await MerchantTestClient.CreateAsync(factory, 93307);
        const long buyer = 95331;
        await SeedCustomersAsync(factory, shop.TenantId, (buyer, false, false));

        var buyerClient = await CreateCustomerAsync(factory, buyer);

        var initial = await buyerClient.GetFromJsonAsync<NotificationPreferenceDto>(
            $"/api/v1/storefront/{shop.Slug}/notification-preferences",
            Json);
        Assert.False(initial!.MarketingOptOut);

        var patched = await buyerClient.PatchAsJsonAsync(
            $"/api/v1/storefront/{shop.Slug}/notification-preferences",
            new { marketingOptOut = true },
            Json);
        Assert.Equal(HttpStatusCode.OK, patched.StatusCode);

        var after = await buyerClient.GetFromJsonAsync<NotificationPreferenceDto>(
            $"/api/v1/storefront/{shop.Slug}/notification-preferences",
            Json);
        Assert.True(after!.MarketingOptOut);
        Assert.True((await LoadCustomerAsync(factory, shop.TenantId, buyer)).MarketingOptOut);

        // The same buyer token against another shop: no customer row there, so nothing can be written.
        var foreign = await buyerClient.PatchAsJsonAsync(
            $"/api/v1/storefront/{otherShop.Slug}/notification-preferences",
            new { marketingOptOut = false },
            Json);
        Assert.Equal(HttpStatusCode.NotFound, foreign.StatusCode);

        Assert.True((await LoadCustomerAsync(factory, shop.TenantId, buyer)).MarketingOptOut);
    }

    private static Task<Customer> LoadCustomerAsync(CampaignApiFactory factory, Guid tenantId, long telegramUserId) =>
        WithDbAsync(factory, tenantId, db => db.Customers
            .IgnoreQueryFilters()
            .SingleAsync(c => c.TenantId == tenantId && c.TelegramUserId == telegramUserId));

    private sealed record NotificationPreferenceDto(bool MarketingOptOut);
}
