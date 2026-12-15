using System.Net;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.IntegrationTests.Support;
using static TelegramCrm.IntegrationTests.Support.V060DigitalTestSupport;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// LANE BE-2 / v0.4.0 QA sweep §1.4: the «ارسال مجدد در تلگرام» endpoint is the source of truth for <em>why</em> a resend
/// failed. Before this lane every condition except the quota collapsed into one generic buyer message, and a Telegram
/// refusal surfaced as a 500. Each test below pins one status + <c>error.code</c> pair and asserts whether the Bot API was
/// actually contacted.
/// </summary>
public sealed class V060DigitalResendErrorTests
{
    private CrmApiFactory _factory = null!;

    [PostgresFact]
    public async Task Resend_OnAnOrderWithoutDigitalDelivery_Returns404DeliveryNotFound()
    {
        await using var factory = new CrmApiFactory();
        _factory = factory;

        var merchant = await MerchantTestClient.CreateAsync(_factory, 93101);
        await EnableCardToCardAsync(merchant);

        // A physical product: the order can be paid, but no digital row can ever exist for it.
        var productId = await CreateProductAsync(merchant, "دفتر یادداشت", 60_000m, stock: 3);
        using var customer = await CreateCustomerAsync(_factory, 94101);
        var placed = await PlaceCardToCardOrderAsync(customer, merchant.Slug, productId, quantity: 1);
        await SubmitReceiptAsync(customer, merchant.Slug, placed.Id);
        await ApproveAsync(merchant, placed.Id);

        using var resend = await ResendAsync(customer, merchant.Slug, placed.Id);

        Assert.Equal(HttpStatusCode.NotFound, resend.StatusCode);
        Assert.Equal("digital_delivery_not_found", await ReadCodeAsync(resend));
        Assert.Empty(factory.TelegramSender.Messages);
        Assert.Empty(factory.TelegramSender.Documents);
    }

    [PostgresFact]
    public async Task Resend_WhenThePoolWasEmpty_Returns409NotRetryable_AndSendsNothing()
    {
        await using var factory = new CrmApiFactory();
        _factory = factory;

        var merchant = await MerchantTestClient.CreateAsync(_factory, 93102);
        await EnableCardToCardAsync(merchant);

        // Digital product with an empty pool: the delivery row exists but is OutOfStock, so there is nothing to resend.
        var productId = await CreateProductAsync(merchant, "اشتراک یک‌ساله", 400_000m, stock: 4);
        await ConfigureAsync(merchant, productId, syncStockWithCodePool: false);

        using var customer = await CreateCustomerAsync(_factory, 94102);
        var placed = await PlaceCardToCardOrderAsync(customer, merchant.Slug, productId, quantity: 1);
        await SubmitReceiptAsync(customer, merchant.Slug, placed.Id);
        await ApproveAsync(merchant, placed.Id);

        using var resend = await ResendAsync(customer, merchant.Slug, placed.Id);

        Assert.Equal(HttpStatusCode.Conflict, resend.StatusCode);
        Assert.Equal("digital_delivery_not_retryable", await ReadCodeAsync(resend));
        Assert.Empty(factory.TelegramSender.Messages);
    }

    [PostgresFact]
    public async Task Resend_WhenTelegramSaysTheBotIsBlocked_Returns403RobotBlocked()
    {
        await using var factory = new CrmApiFactory();
        _factory = factory;

        var (merchant, orderId, customer) = await DeliveredDigitalOrderAsync(93103, 94103);

        // What TelegramBotSender throws when the Bot API answers 403 (blocked bot / chat not found).
        factory.TelegramSender.DirectMessageFailure = _ => new DomainException(
            "channel_permission_denied",
            "Forbidden: bot was blocked by the user");

        using var resend = await ResendAsync(customer, merchant.Slug, orderId);

        Assert.Equal(HttpStatusCode.Forbidden, resend.StatusCode);
        Assert.Equal("robot_blocked", await ReadCodeAsync(resend));
        Assert.Empty(factory.TelegramSender.Messages);

        // Unblocking is the buyer's action: once Telegram accepts the chat, the same endpoint succeeds.
        factory.TelegramSender.DirectMessageFailure = null;
        using var after = await ResendAsync(customer, merchant.Slug, orderId);
        Assert.Equal(HttpStatusCode.OK, after.StatusCode);
        Assert.Single(factory.TelegramSender.Messages);
    }

    [PostgresFact]
    public async Task Resend_WhenTelegramRejectsTheSend_Returns503TelegramUnavailable()
    {
        await using var factory = new CrmApiFactory();
        _factory = factory;

        var (merchant, orderId, customer) = await DeliveredDigitalOrderAsync(93104, 94104);

        factory.TelegramSender.DirectMessageFailure = _ => new DomainException(
            "channel_send_failed",
            "Bad Gateway: upstream timeout");

        using var resend = await ResendAsync(customer, merchant.Slug, orderId);

        Assert.Equal(HttpStatusCode.ServiceUnavailable, resend.StatusCode);
        Assert.Equal("telegram_unavailable", await ReadCodeAsync(resend));
        Assert.Empty(factory.TelegramSender.Messages);
    }

    /// <summary>Seeds a paid order whose single digital code was delivered and DM'd successfully.</summary>
    private async Task<(MerchantTestClient Merchant, Guid OrderId, HttpClient Customer)> DeliveredDigitalOrderAsync(
        long merchantTelegramId,
        long customerTelegramId)
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, merchantTelegramId);
        await EnableCardToCardAsync(merchant);

        var productId = await CreateProductAsync(merchant, "کد لایسنس", 250_000m, stock: 2);
        await ConfigureAsync(merchant, productId, syncStockWithCodePool: false);
        await AddCodesAsync(merchant, productId, $"EPSILON-{merchantTelegramId}");

        var customer = await CreateCustomerAsync(_factory, customerTelegramId);
        var placed = await PlaceCardToCardOrderAsync(customer, merchant.Slug, productId, quantity: 1);
        await SubmitReceiptAsync(customer, merchant.Slug, placed.Id);
        await ApproveAsync(merchant, placed.Id);

        // The automatic DM rides the `digital.delivery.ready` outbox row, which this test never drains: the resend
        // endpoint is what is under test, so the spy starts empty.
        _factory.TelegramSender.Clear();

        return (merchant, placed.Id, customer);
    }

    private static Task<HttpResponseMessage> ResendAsync(HttpClient customer, string shopSlug, Guid orderId) =>
        customer.PostAsync(
            new Uri($"/api/v1/storefront/{shopSlug}/orders/{orderId}/digital-delivery/resend-telegram", UriKind.Relative),
            content: null);

    private static async Task<string?> ReadCodeAsync(HttpResponseMessage response) =>
        (await V040TestSupport.ReadJsonAsync(response)).GetProperty("code").GetString();
}
