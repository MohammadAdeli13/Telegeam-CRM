using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using TelegramCrm.Domain.Enums;
using TelegramCrm.IntegrationTests.Support;
using static TelegramCrm.IntegrationTests.Support.V060DigitalTestSupport;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.6.0-contract §3.2: two buyers reach the same code pool at the same instant with exactly one free code left. The claim
/// must be serialised by the database itself (<c>FOR UPDATE SKIP LOCKED</c>), so exactly one delivery row may end up
/// carrying the code. Anything else — two rows, one row half-filled, a 500 — is a money-losing bug.
/// </summary>
public sealed class V060DigitalConcurrencyTests
{
    private CrmApiFactory _factory = null!;

    [PostgresFact]
    public async Task TwoParallelClaims_WithOneFreeCode_ProduceExactlyOneDelivery_AndNoFiveHundreds()
    {
        await using var factory = new CrmApiFactory();
        _factory = factory;

        var merchant = await MerchantTestClient.CreateAsync(_factory, 93006);
        await EnableCardToCardAsync(merchant);

        // Both orders must be paid and waiting *before* any code exists, so the race is created deliberately: the approve
        // pass finds an empty pool, and the only thing that can satisfy a claim afterwards is the retry endpoint.
        var productId = await CreateProductAsync(merchant, "کد فعال‌سازی", 120_000m, stock: 10);
        await ConfigureAsync(merchant, productId, syncStockWithCodePool: false);

        using var buyerA = await CreateCustomerAsync(_factory, 94006);
        using var buyerB = await CreateCustomerAsync(_factory, 94007);

        var orderA = await PlacePaidOrderAsync(_factory, merchant, buyerA, productId, quantity: 1);
        var orderB = await PlacePaidOrderAsync(_factory, merchant, buyerB, productId, quantity: 1);

        var waiting = await WithDbAsync(_factory, merchant.TenantId, db => db.OrderDigitalDeliveries
            .IgnoreQueryFilters()
            .Where(d => d.OrderId == orderA.Id || d.OrderId == orderB.Id)
            .ToListAsync());
        Assert.Equal(2, waiting.Count);
        Assert.All(waiting, row => Assert.Equal(DigitalDeliveryStatus.OutOfStock, row.Status));

        await AddCodesAsync(merchant, productId, "ZETA-7777");

        var retryA = new HttpRequestMessage(
            HttpMethod.Post,
            new Uri($"/api/v1/merchant/orders/{orderA.Id}/digital-delivery/retry", UriKind.Relative));
        var retryB = new HttpRequestMessage(
            HttpMethod.Post,
            new Uri($"/api/v1/merchant/orders/{orderB.Id}/digital-delivery/retry", UriKind.Relative));

        // Both requests are in flight at the same instant against the real PostgreSQL; neither is awaited first.
        var responses = await Task.WhenAll(
            merchant.Client.SendAsync(retryA),
            merchant.Client.SendAsync(retryB));

        Assert.All(responses, r => Assert.Equal(HttpStatusCode.OK, r.StatusCode));

        var results = new List<RetryDto>();
        foreach (var response in responses)
        {
            var body = await response.Content.ReadFromJsonAsync<RetryDto>(Json);
            Assert.NotNull(body);
            results.Add(body!);
        }

        Assert.Equal(1, results.Sum(r => r.Delivered));
        Assert.Equal(1, results.Sum(r => r.OutOfStock));

        var rows = await WithDbAsync(_factory, merchant.TenantId, db => db.OrderDigitalDeliveries
            .IgnoreQueryFilters()
            .Where(d => d.OrderId == orderA.Id || d.OrderId == orderB.Id)
            .ToListAsync());

        var delivered = rows.Where(r => r.Status == DigitalDeliveryStatus.Delivered).ToList();
        var single = Assert.Single(delivered);
        Assert.Contains("ZETA-7777", single.DeliveredItemsJson);
        Assert.Single(rows, r => r.Status == DigitalDeliveryStatus.OutOfStock);

        // The code itself is claimed exactly once, and it is claimed by the order whose ledger row carries it.
        var code = await WithDbAsync(_factory, merchant.TenantId, db => db.ProductDigitalCodes
            .IgnoreQueryFilters()
            .SingleAsync(c => c.ProductId == productId));
        Assert.True(code.IsClaimed);
        Assert.Equal(single.OrderId, code.ClaimedOrderId);
    }
}
