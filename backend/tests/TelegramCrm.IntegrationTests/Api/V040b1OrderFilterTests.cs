using System.Net;
using TelegramCrm.Domain.Enums;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.4.0 lane B1 (contract §2.3): the four new merchant order filters (<c>statuses</c>, <c>paymentMethods</c>,
/// <c>hasTracking</c>, <c>carrier</c>), their composition with the existing free-text search, and the boundary
/// rejection when the single- and multi-status filters are mixed.
/// </summary>
/// <remarks>
/// The <c>carrier</c> filter is executed as parameterised SQL (<c>xmin</c> has to travel with the row), which is
/// exactly why it is tested both alone and composed with the EF-composed status/payment filters. Result sets are
/// compared as a sorted comma-separated list of order numbers because the seeds share one creation instant and
/// the list's tie-break is not part of the contract.
/// </remarks>
public sealed class V040b1OrderFilterTests : IClassFixture<CrmApiFactory>
{
    private readonly CrmApiFactory _factory;

    public V040b1OrderFilterTests(CrmApiFactory factory) => _factory = factory;

    [PostgresFact]
    public async Task Statuses_ReturnsTheUnionOfTheListedStates()
    {
        var merchant = await ArrangeAsync();

        Assert.Equal("8203,8204", await NumbersAsync(merchant, "statuses=Shipped,Cancelled"));
        Assert.Equal("8203,8204", await NumbersAsync(merchant, "statuses=%20shipped%20,%20CANCELLED%20"));
        Assert.Equal("8202", await NumbersAsync(merchant, "statuses=Confirmed,Confirmed"));
    }

    [PostgresFact]
    public async Task PaymentMethods_FiltersOnTheCapturedMethod()
    {
        var merchant = await ArrangeAsync();

        Assert.Equal("8201,8203", await NumbersAsync(merchant, "paymentMethods=CardToCard"));
        Assert.Equal("8202,8204", await NumbersAsync(merchant, "paymentMethods=PayOnDelivery"));
    }

    [PostgresFact]
    public async Task HasTracking_SplitsOrdersWithAndWithoutACode()
    {
        var merchant = await ArrangeAsync();

        Assert.Equal("8202,8203", await NumbersAsync(merchant, "hasTracking=true"));
        Assert.Equal("8201,8204", await NumbersAsync(merchant, "hasTracking=false"));
    }

    [PostgresFact]
    public async Task Carrier_IsCaseInsensitive_AndComposesWithStatuses()
    {
        var merchant = await ArrangeAsync();

        Assert.Equal("8202", await NumbersAsync(merchant, "carrier=post"));
        Assert.Equal("8203", await NumbersAsync(merchant, "carrier=%20Mahex%20"));
        Assert.Equal("8203", await NumbersAsync(merchant, "carrier=Mahex&statuses=Shipped"));
        Assert.Equal(string.Empty, await NumbersAsync(merchant, "carrier=Mahex&statuses=Confirmed"));
    }

    [PostgresFact]
    public async Task FreeTextSearch_MatchesTheTrackingCode()
    {
        var merchant = await ArrangeAsync();

        Assert.Equal("8203", await NumbersAsync(merchant, "q=TRK-8203"));
        Assert.Equal("8203", await NumbersAsync(merchant, "q=trk-8203"));
    }

    [PostgresFact]
    public async Task Filters_ComposeAcrossAllFourDimensions()
    {
        var merchant = await ArrangeAsync();

        Assert.Equal(
            "8203",
            await NumbersAsync(
                merchant,
                "statuses=Confirmed,Shipped&paymentMethods=CardToCard&hasTracking=true&carrier=Mahex"));
    }

    [PostgresFact]
    public async Task SingleStatusTogetherWithStatuses_Is400InvalidFilter()
    {
        var merchant = await ArrangeAsync();

        using var response = await merchant.Client.GetAsync(
            "/api/v1/merchant/orders?status=Pending&statuses=Confirmed");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(
            "invalid_filter",
            (await V040TestSupport.ReadJsonAsync(response)).GetProperty("code").GetString());
    }

    [PostgresFact]
    public async Task UnknownStatusOrPaymentToken_Is400InvalidFilter()
    {
        var merchant = await ArrangeAsync();

        using var badStatus = await merchant.Client.GetAsync(
            "/api/v1/merchant/orders?statuses=Pending,Teleported");
        Assert.Equal(HttpStatusCode.BadRequest, badStatus.StatusCode);
        Assert.Equal(
            "invalid_filter",
            (await V040TestSupport.ReadJsonAsync(badStatus)).GetProperty("code").GetString());

        using var badPayment = await merchant.Client.GetAsync(
            "/api/v1/merchant/orders?paymentMethods=CardToCard,Barter");
        Assert.Equal(HttpStatusCode.BadRequest, badPayment.StatusCode);
        Assert.Equal(
            "invalid_filter",
            (await V040TestSupport.ReadJsonAsync(badPayment)).GetProperty("code").GetString());
    }

    private async Task<MerchantTestClient> ArrangeAsync()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, NextUser());

        await V040TestSupport.SeedOrderAsync(
            _factory, merchant.TenantId, 8201, OrderStatus.Pending, PaymentMethod.CardToCard);
        await V040TestSupport.SeedOrderAsync(
            _factory,
            merchant.TenantId,
            8202,
            OrderStatus.Confirmed,
            PaymentMethod.PayOnDelivery,
            carrier: "Post",
            trackingCode: "TRK-8202");
        await V040TestSupport.SeedOrderAsync(
            _factory,
            merchant.TenantId,
            8203,
            OrderStatus.Shipped,
            PaymentMethod.CardToCard,
            carrier: "Mahex",
            trackingCode: "TRK-8203");
        await V040TestSupport.SeedOrderAsync(
            _factory, merchant.TenantId, 8204, OrderStatus.Cancelled, PaymentMethod.PayOnDelivery);

        return merchant;
    }

    private static async Task<string> NumbersAsync(MerchantTestClient merchant, string query)
    {
        using var response = await merchant.Client.GetAsync($"/api/v1/merchant/orders?{query}&pageSize=50");
        Assert.True(
            response.StatusCode == HttpStatusCode.OK,
            $"query '{query}' failed: {await V040TestSupport.DescribeAsync(response)}");

        var page = await V040TestSupport.ReadJsonAsync(response);
        return string.Join(",", V040TestSupport.OrderNumbers(page).Order());
    }

    private static long NextUser() => 9_250_000 + Interlocked.Increment(ref _userSeed);

    private static long _userSeed;
}
