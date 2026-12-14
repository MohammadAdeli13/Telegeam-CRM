using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.IntegrationTests.Support;

/// <summary>
/// Shared HTTP plumbing for the v0.6.0 digital-delivery proofs (LANE B2). Everything here drives the real HTTP surface —
/// no service is resolved directly except the <c>CrmDbContext</c> used to read back what the endpoints wrote, because the
/// point of these tests is that the whole chain (auth → tenant filter → EF → PostgreSQL) behaves.
/// </summary>
internal static class V060DigitalTestSupport
{
    /// <summary>A 1×1 PNG: the smallest real image header the receipt uploader accepts.</summary>
    internal static byte[] PngHeader { get; } = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

    internal static JsonSerializerOptions Json { get; } = new(JsonSerializerDefaults.Web);

    internal static async Task<HttpClient> CreateCustomerAsync(CrmApiFactory factory, long telegramUserId)
    {
        var client = factory.CreateClient();
        var login = await client.PostAsJsonAsync(
            new Uri("/api/v1/auth/telegram", UriKind.Relative),
            new { initData = InitDataBuilder.Build(telegramUserId: telegramUserId) }).ConfigureAwait(false);

        login.EnsureSuccessStatusCode();
        var auth = await login.Content.ReadFromJsonAsync<AuthDto>(Json).ConfigureAwait(false);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", auth!.AccessToken);
        return client;
    }

    internal static async Task<Guid> CreateProductAsync(
        MerchantTestClient merchant,
        string name,
        decimal price,
        int stock)
    {
        var catSlug = $"cat-{Guid.NewGuid():N}"[..16];
        var catResp = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = catSlug, slug = catSlug, isActive = true }).ConfigureAwait(false);
        catResp.EnsureSuccessStatusCode();
        var category = await catResp.Content.ReadFromJsonAsync<IdDto>(Json).ConfigureAwait(false);

        var prodResp = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId = category!.Id, name, nameEn = name, price, stock, isActive = true })
            .ConfigureAwait(false);
        prodResp.EnsureSuccessStatusCode();
        var product = await prodResp.Content.ReadFromJsonAsync<IdDto>(Json).ConfigureAwait(false);
        return product!.Id;
    }

    internal static async Task EnableCardToCardAsync(MerchantTestClient merchant)
    {
        var resp = await merchant.Client.PatchAsJsonAsync(
            new Uri("/api/v1/merchant/shop", UriKind.Relative),
            new
            {
                enableCardToCard = true,
                cardNumber = "6037-9911-2233-4455",
                cardHolderName = "گالری نور",
                bankName = "بانک ملی",
                paymentExpiryMinutes = 30,
            }).ConfigureAwait(false);

        resp.EnsureSuccessStatusCode();
    }

    internal static async Task<DigitalConfigDto> ConfigureAsync(
        MerchantTestClient merchant,
        Guid productId,
        string deliveryType = "CodePool",
        bool syncStockWithCodePool = false,
        string? deliveryNote = null)
    {
        var resp = await merchant.Client.PutAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-delivery", UriKind.Relative),
            new
            {
                enabled = true,
                deliveryType,
                staticContentText = (string?)null,
                deliveryNote,
                syncStockWithCodePool,
            }).ConfigureAwait(false);

        resp.EnsureSuccessStatusCode();
        return (await resp.Content.ReadFromJsonAsync<DigitalConfigDto>(Json).ConfigureAwait(false))!;
    }

    internal static async Task<AddCodesDto> AddCodesAsync(
        MerchantTestClient merchant,
        Guid productId,
        params string[] codes)
    {
        var resp = await merchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-codes", UriKind.Relative),
            new { codes }).ConfigureAwait(false);

        resp.EnsureSuccessStatusCode();
        return (await resp.Content.ReadFromJsonAsync<AddCodesDto>(Json).ConfigureAwait(false))!;
    }

    /// <summary>Adds an address and places a card-to-card order, returning the created order.</summary>
    internal static async Task<DigitalOrderDto> PlaceCardToCardOrderAsync(
        HttpClient customer,
        string shopSlug,
        Guid productId,
        int quantity)
    {
        var addressId = await CustomerAddressTestData.CreateAsync(customer, shopSlug).ConfigureAwait(false);

        using var request = new HttpRequestMessage(
            HttpMethod.Post,
            new Uri($"/api/v1/storefront/{shopSlug}/orders", UriKind.Relative))
        {
            Content = JsonContent.Create(new
            {
                items = new[] { new { productId, quantity } },
                paymentMethod = "CardToCard",
                addressId,
                phone = StorefrontOrderTestData.BuyerPhone,
            }),
        };
        request.Headers.Add("Idempotency-Key", $"digital-{Guid.NewGuid():N}");

        var resp = await customer.SendAsync(request).ConfigureAwait(false);
        var body = await resp.Content.ReadFromJsonAsync<DigitalOrderDto>(Json).ConfigureAwait(false);
        if (resp.StatusCode != HttpStatusCode.Created)
        {
            throw new InvalidOperationException($"Order placement failed: {(int)resp.StatusCode} {resp.StatusCode}");
        }

        return body!;
    }

    internal static async Task<DigitalOrderDto> SubmitReceiptAsync(
        HttpClient customer,
        string shopSlug,
        Guid orderId)
    {
        using var form = CreateFileForm(PngHeader, "image/png", "receipt.png");
        var resp = await customer.PostAsync(
            new Uri($"/api/v1/storefront/{shopSlug}/orders/{orderId}/receipt", UriKind.Relative),
            form).ConfigureAwait(false);

        resp.EnsureSuccessStatusCode();
        return (await resp.Content.ReadFromJsonAsync<DigitalOrderDto>(Json).ConfigureAwait(false))!;
    }

    /// <summary>Approves the receipt: the response returns <c>PaymentStatus=Verified</c> and, per §3.3, the delivery pass runs.</summary>
    internal static async Task<DigitalOrderDto> ApproveAsync(MerchantTestClient merchant, Guid orderId)
    {
        var resp = await merchant.Client.PostAsJsonAsync(
            new Uri($"/api/v1/merchant/orders/{orderId}/payment-decision", UriKind.Relative),
            new { approve = true }).ConfigureAwait(false);

        resp.EnsureSuccessStatusCode();
        return (await resp.Content.ReadFromJsonAsync<DigitalOrderDto>(Json).ConfigureAwait(false))!;
    }

    /// <summary>Places a card-to-card order, uploads a receipt and approves it — the order is now paid and delivered to.</summary>
    internal static async Task<DigitalOrderDto> PlacePaidOrderAsync(
        CrmApiFactory factory,
        MerchantTestClient merchant,
        HttpClient customer,
        Guid productId,
        int quantity)
    {
        _ = factory;
        var order = await PlaceCardToCardOrderAsync(customer, merchant.Slug, productId, quantity).ConfigureAwait(false);
        await SubmitReceiptAsync(customer, merchant.Slug, order.Id).ConfigureAwait(false);
        return await ApproveAsync(merchant, order.Id).ConfigureAwait(false);
    }

    internal static async Task<DigitalOrderDto> GetBuyerOrderAsync(
        HttpClient customer,
        string shopSlug,
        Guid orderId)
    {
        var resp = await customer.GetAsync(
            new Uri($"/api/v1/storefront/{shopSlug}/orders/{orderId}", UriKind.Relative)).ConfigureAwait(false);
        resp.EnsureSuccessStatusCode();
        return (await resp.Content.ReadFromJsonAsync<DigitalOrderDto>(Json).ConfigureAwait(false))!;
    }

    internal static async Task<int> GetStockAsync(MerchantTestClient merchant, Guid productId)
    {
        var resp = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative)).ConfigureAwait(false);
        resp.EnsureSuccessStatusCode();
        var product = await resp.Content.ReadFromJsonAsync<ProductDto>(Json).ConfigureAwait(false);
        return product!.Stock;
    }

    internal static MultipartFormDataContent CreateFileForm(byte[] bytes, string contentType, string fileName)
    {
        var form = new MultipartFormDataContent();
        var file = new ByteArrayContent(bytes);
        file.Headers.ContentType = new MediaTypeHeaderValue(contentType);
        form.Add(file, "file", fileName);
        return form;
    }

    internal static StringContent JsonText(string value) => new(value, Encoding.UTF8, "application/json");

    /// <summary>
    /// Reads back what the endpoints wrote. The system tenant is set explicitly because the assertions run outside a
    /// request, and RLS/global filters would otherwise hide every row.
    /// </summary>
    internal static async Task<T> WithDbAsync<T>(
        CrmApiFactory factory,
        Guid tenantId,
        Func<CrmDbContext, Task<T>> action)
    {
        using var scope = factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
        return await action(db).ConfigureAwait(false);
    }

    private sealed record AuthDto(string AccessToken);

    internal sealed record IdDto(Guid Id);

    internal sealed record ProductDto(Guid Id, int Stock);

    internal sealed record DigitalConfigDto(
        bool Enabled,
        string DeliveryType,
        string? StaticContentText,
        string? DeliveryNote,
        bool SyncStockWithCodePool,
        DigitalFileDto? File,
        int FreeCodeCount,
        int ClaimedCodeCount);

    internal sealed record DigitalFileDto(string FileName, long SizeBytes, string ContentType);

    internal sealed record AddCodesDto(int Added, int Duplicates, int Invalid, int FreeCodeCount);

    internal sealed record CodeDto(
        Guid Id,
        string Value,
        bool IsClaimed,
        Guid? ClaimedOrderId,
        DateTimeOffset? ClaimedAtUtc,
        DateTimeOffset CreatedAtUtc);

    internal sealed record CodePageDto(IReadOnlyList<CodeDto> Items, int Total, int FreeCount, int ClaimedCount);

    internal sealed record RetryDto(int Retried, int Delivered, int OutOfStock);

    internal sealed record DownloadTokenDto(
        string Token,
        string FileName,
        string ContentType,
        long SizeBytes,
        DateTimeOffset ExpiresAtUtc);

    internal sealed record BuyerItemDto(int Index, string Value);

    internal sealed record BuyerFileDto(string FileName, long SizeBytes, bool HasDownload);

    internal sealed record BuyerDeliveryDto(
        Guid DeliveryId,
        Guid ProductId,
        string ProductName,
        string DeliveryType,
        string Status,
        IReadOnlyList<BuyerItemDto> Items,
        string? DeliveryNote,
        BuyerFileDto? File);

    internal sealed record DigitalOrderDto(
        Guid Id,
        string Status,
        string PaymentStatus,
        IReadOnlyList<BuyerDeliveryDto>? DigitalDeliveries);
}
