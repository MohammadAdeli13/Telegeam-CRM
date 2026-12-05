using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// W6-3 — <c>POST /api/v1/merchant/customers/{id}/refresh-telegram</c>: one on-demand Bot API <c>getChat</c>
/// read per customer per 5-minute window, always <c>200</c> for a customer that exists in the caller's tenant,
/// <c>404</c> for anything else, and never a 5xx because the upstream said no.
/// </summary>
public sealed class Wave6TelegramRefreshTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private static readonly long[] _expectedLookupIds = [9_500_101L];

    private readonly CrmApiFactory _factory;

    public Wave6TelegramRefreshTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task Refresh_WithAFreshHandle_UpdatesTheRowAndReportsSynced()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 95001);
        var customer = await CreateCustomerAsync(merchant, telegramUserId: 9_500_101, telegramUsername: null);

        _factory.ChatLookup.Reset();
        _factory.ChatLookup.Username = "noor_support_new";

        var refreshed = await RefreshAsync(merchant, customer.Id);

        Assert.Equal(HttpStatusCode.OK, refreshed.Status);
        Assert.True(refreshed.Body.Synced);
        Assert.Equal("noor_support_new", refreshed.Body.TelegramUsername);

        // The list the Mini App re-reads must show the new handle, so the write really landed.
        var stored = await GetCustomerAsync(merchant, customer.Id);
        Assert.Equal("noor_support_new", stored.TelegramUsername);
        Assert.Equal(1, _factory.ChatLookup.CallCount);
        Assert.Equal(_expectedLookupIds, _factory.ChatLookup.Calls);
    }

    [PostgresFact]
    public async Task Refresh_WhenTheChatIsNotFound_KeepsTheStoredHandleAndIsNotSynced()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 95002);
        var customer = await CreateCustomerAsync(
            merchant,
            telegramUserId: 9_500_201,
            telegramUsername: "noor_support_old");

        _factory.ChatLookup.Reset();
        _factory.ChatLookup.Username = null;

        var refreshed = await RefreshAsync(merchant, customer.Id);

        Assert.Equal(HttpStatusCode.OK, refreshed.Status);
        Assert.False(refreshed.Body.Synced);
        Assert.Equal("noor_support_old", refreshed.Body.TelegramUsername);

        var stored = await GetCustomerAsync(merchant, customer.Id);
        Assert.Equal("noor_support_old", stored.TelegramUsername);
    }

    [PostgresFact]
    public async Task Refresh_WhenTheBotApiTimesOut_KeepsTheStoredHandleAndIsNotSynced()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 95003);
        var customer = await CreateCustomerAsync(
            merchant,
            telegramUserId: 9_500_301,
            telegramUsername: "noor_support_old");

        _factory.ChatLookup.Reset();
        _factory.ChatLookup.Username = null;

        // Same wall-clock budget as HttpTelegramChatLookup.RequestTimeout: the transport gives up and reports null.
        _factory.ChatLookup.Delay = TimeSpan.FromSeconds(2.5);

        var refreshed = await RefreshAsync(merchant, customer.Id);

        Assert.Equal(HttpStatusCode.OK, refreshed.Status);
        Assert.False(refreshed.Body.Synced);
        Assert.Equal("noor_support_old", refreshed.Body.TelegramUsername);
        Assert.Equal(1, _factory.ChatLookup.CallCount);
    }

    [PostgresFact]
    public async Task Refresh_TwiceInsideTheWindow_TouchesTheBotApiOnce()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 95004);
        var customer = await CreateCustomerAsync(merchant, telegramUserId: 9_500_401, telegramUsername: null);

        _factory.ChatLookup.Reset();
        _factory.ChatLookup.Username = "noor_support_once";

        var first = await RefreshAsync(merchant, customer.Id);
        var second = await RefreshAsync(merchant, customer.Id);

        Assert.Equal(HttpStatusCode.OK, first.Status);
        Assert.True(first.Body.Synced);
        Assert.Equal("noor_support_once", first.Body.TelegramUsername);

        Assert.Equal(HttpStatusCode.OK, second.Status);
        Assert.False(second.Body.Synced);
        Assert.Equal("noor_support_once", second.Body.TelegramUsername);

        Assert.Equal(1, _factory.ChatLookup.CallCount);
    }

    [PostgresFact]
    public async Task Refresh_WithAnotherTenantsCustomerId_Returns404WithoutACall()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, 95005);
        var stranger = await MerchantTestClient.CreateAsync(_factory, 95006);
        var customer = await CreateCustomerAsync(owner, telegramUserId: 9_500_501, telegramUsername: "noor_support_owner");

        _factory.ChatLookup.Reset();
        _factory.ChatLookup.Username = "leaked_handle";

        var refused = await RefreshAsync(stranger, customer.Id);

        Assert.Equal(HttpStatusCode.NotFound, refused.Status);
        Assert.Equal("customer_not_found", ErrorCode(refused.RawBody));
        Assert.Null(refused.Body.TelegramUsername);
        Assert.Equal(0, _factory.ChatLookup.CallCount);

        // The owner's row is untouched by the attempt.
        Assert.Equal("noor_support_owner", (await GetCustomerAsync(owner, customer.Id)).TelegramUsername);
    }

    [PostgresFact]
    public async Task Refresh_WithAnUnknownId_Returns404()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 95007);

        _factory.ChatLookup.Reset();

        var refused = await RefreshAsync(merchant, Guid.NewGuid());

        Assert.Equal(HttpStatusCode.NotFound, refused.Status);
        Assert.Equal("customer_not_found", ErrorCode(refused.RawBody));
        Assert.Equal(0, _factory.ChatLookup.CallCount);
    }

    private static string? ErrorCode(string problemJson)
    {
        using var document = JsonDocument.Parse(problemJson);
        return document.RootElement.GetProperty("code").GetString();
    }

    private static async Task<CustomerDto> CreateCustomerAsync(
        MerchantTestClient merchant,
        long telegramUserId,
        string? telegramUsername)
    {
        var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/customers", UriKind.Relative),
            new { telegramUserId, displayName = $"Customer {telegramUserId}", telegramUsername });

        Assert.True(
            response.StatusCode == HttpStatusCode.Created,
            $"Customer creation failed: {(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");

        return (await response.Content.ReadFromJsonAsync<CustomerDto>(_json))!;
    }

    private static async Task<CustomerDto> GetCustomerAsync(MerchantTestClient merchant, Guid customerId) =>
        (await merchant.Client.GetFromJsonAsync<CustomerDto>(
            new Uri($"/api/v1/merchant/customers/{customerId}", UriKind.Relative), _json))!;

    private static async Task<(HttpStatusCode Status, RefreshDto Body, string RawBody)> RefreshAsync(
        MerchantTestClient merchant,
        Guid customerId)
    {
        using var response = await merchant.Client.PostAsync(
            new Uri($"/api/v1/merchant/customers/{customerId}/refresh-telegram", UriKind.Relative),
            content: null);

        var raw = await response.Content.ReadAsStringAsync();

        if (response.StatusCode != HttpStatusCode.OK)
        {
            return (response.StatusCode, new RefreshDto(null, false), raw);
        }

        return (
            response.StatusCode,
            JsonSerializer.Deserialize<RefreshDto>(raw, _json)!,
            raw);
    }

    private sealed record CustomerDto(Guid Id, long TelegramUserId, string? TelegramUsername);

    private sealed record RefreshDto(string? TelegramUsername, bool Synced);
}
