using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// The v0.5.0 checkout contract for a buyer's phone and for the card-to-card clock.
/// </summary>
/// <remarks>
/// A reachable phone is mandatory for every payment method (it is the only way the shop can chase a transfer that
/// never arrives), it is stored canonically as <c>+98…</c> whatever the buyer typed, and a card-to-card order
/// carries no <c>PaymentExpiresAt</c> at all — the receipt is what settles it, never a timer.
/// </remarks>
public sealed class V050bPhoneAndDeadlineTests : IClassFixture<CrmApiFactory>
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    /// <summary>A mobile number as a buyer types it on a Persian keyboard (U+06F0..U+06F9 digits).</summary>
    private const string _persianBuyerPhone = "۰۹۱۲۱۲۳۴۵۶۷";

    private readonly CrmApiFactory _factory;

    public V050bPhoneAndDeadlineTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task CheckoutPhone_IsMandatoryAndCanonical_OnEveryPaymentMethod()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 99101);
        await EnableCardToCardAsync(merchant);
        var productId = await CreateProductAsync(merchant, "Phone Contract Tee", price: 100_000m, stock: 500);

        // The four paths a buyer can take: a posted parcel, an instant (address-free) delivery,
        // pay-at-destination, and a card-to-card transfer. Only the shipping/payment pairing differs — every one
        // of them must demand a reachable phone.
        var postId = await CreateShippingMethodAsync(merchant, "پست پیشتاز", price: 50_000m, requiresAddress: true);
        var instantId = await CreateShippingMethodAsync(merchant, "تحویل فوری", price: 0m, requiresAddress: false);
        var payAtDestinationId = await CreateShippingMethodAsync(
            merchant, "پرداخت در محل", price: 0m, requiresAddress: true, isPayAtDestination: true);

        var paths = new (string Label, string? PaymentMethod, Guid? ShippingMethodId)[]
        {
            ("post", null, postId),
            ("instant", null, instantId),
            ("pay-at-destination", "PayOnDelivery", payAtDestinationId),
            ("card-to-card", "CardToCard", null),
        };

        var seed = 99100;
        foreach (var (label, paymentMethod, shippingMethodId) in paths)
        {
            var telegramUserId = ++seed;
            using var customer = await CreateCustomerClientAsync(telegramUserId);
            var addressId = await CustomerAddressTestData.CreateAsync(customer, merchant.Slug);

            using (var missing = await PlaceAsync(
                       merchant.Slug, customer, productId, addressId, phone: null, paymentMethod, shippingMethodId))
            {
                // The service, not the validator, owns these codes: the Mini App renders Persian copy from `code`,
                // so a generic validation_failed here would break the checkout screen.
                Assert.True(HttpStatusCode.BadRequest == missing.StatusCode, $"{label}: missing phone gave {missing.StatusCode}");
                Assert.Equal("phone_required", await ReadCodeAsync(missing));
            }

            using (var malformed = await PlaceAsync(
                       merchant.Slug, customer, productId, addressId, phone: "12345", paymentMethod, shippingMethodId))
            {
                Assert.True(HttpStatusCode.BadRequest == malformed.StatusCode, $"{label}: malformed phone gave {malformed.StatusCode}");
                Assert.Equal("invalid_phone", await ReadCodeAsync(malformed));
            }

            // What the keyboard actually produces: Persian digits, spaces and a local 09… prefix.
            using (var persian = await PlaceAsync(
                       merchant.Slug, customer, productId, addressId, _persianBuyerPhone, paymentMethod, shippingMethodId))
            {
                Assert.True(HttpStatusCode.Created == persian.StatusCode, $"{label}: persian phone gave {persian.StatusCode} {await persian.Content.ReadAsStringAsync()}");
                var placed = await persian.Content.ReadFromJsonAsync<OrderPlacementDto>(_json);
                Assert.Equal("+989121234567", placed!.RecipientPhone);

                // The stored order keeps that canonical form on every later read, not just in the create response.
                using var reread = await customer.GetAsync(
                    new Uri($"/api/v1/storefront/{merchant.Slug}/orders/{placed.Id}", UriKind.Relative));
                Assert.Equal(HttpStatusCode.OK, reread.StatusCode);
                var again = await reread.Content.ReadFromJsonAsync<OrderPlacementDto>(_json);
                Assert.Equal("+989121234567", again!.RecipientPhone);

                // …and so does the customer row the order hangs off: the shop calls buyers back from that column,
                // so a raw or divergent value there would be a second, silently wrong source of truth.
                var storedPhone = await WithDbAsync(
                    merchant.TenantId,
                    db => db.Customers
                        .Where(c => c.TelegramUserId == telegramUserId)
                        .Select(c => c.Phone)
                        .FirstOrDefaultAsync());
                Assert.Equal("+989121234567", storedPhone);
            }

            // A plain E.164 number is already canonical and must survive untouched.
            using (var e164 = await PlaceAsync(
                       merchant.Slug, customer, productId, addressId, "+989121234567", paymentMethod, shippingMethodId))
            {
                Assert.True(HttpStatusCode.Created == e164.StatusCode, $"{label}: e164 phone gave {e164.StatusCode}");
                var placed = await e164.Content.ReadFromJsonAsync<OrderPlacementDto>(_json);
                Assert.Equal("+989121234567", placed!.RecipientPhone);
            }
        }

        // Two accepted orders per path, one unit each: any other figure means a refused attempt leaked stock.
        Assert.Equal(492, await V040TestSupport.StockOfAsync(merchant, productId));
    }

    /// <summary>
    /// A checkout refused for its phone must not leave a half-created buyer behind, nor reserve stock.
    /// </summary>
    /// <remarks>
    /// The phone is validated before the customer upsert and before the stock movement, so the only observable
    /// effect of a refused attempt is the error. Proving it takes the database, not the response: the same buyer
    /// then places a real order, which shows the probe would have seen a row had one been written.
    /// </remarks>
    [PostgresFact]
    public async Task RejectedCheckout_CreatesNoCustomerRow_AndHoldsNoStock()
    {
        const long buyerTelegramUserId = 99120;
        const string canonical = "+989121234567";

        var merchant = await MerchantTestClient.CreateAsync(_factory, 99121);
        var productId = await CreateProductAsync(merchant, "One Last Hoodie", price: 100_000m, stock: 5);

        // Deliberately no address yet: saving one would create the customer row for us and hide the very leak
        // this test is about. The phone gate runs before the customer upsert, so it still answers first.
        using var customer = await CreateCustomerClientAsync(buyerTelegramUserId);

        using (var missing = await PlaceAsync(
                   merchant.Slug, customer, productId, addressId: Guid.Empty, phone: null, paymentMethod: null, shippingMethodId: null))
        {
            Assert.Equal(HttpStatusCode.BadRequest, missing.StatusCode);
            Assert.Equal("phone_required", await ReadCodeAsync(missing));
        }

        using (var malformed = await PlaceAsync(
                   merchant.Slug, customer, productId, addressId: Guid.Empty, phone: "0912-abc", paymentMethod: null, shippingMethodId: null))
        {
            Assert.Equal(HttpStatusCode.BadRequest, malformed.StatusCode);
            Assert.Equal("invalid_phone", await ReadCodeAsync(malformed));
        }

        Assert.False(
            await WithDbAsync(merchant.TenantId, db => db.Customers.AnyAsync(c => c.TelegramUserId == buyerTelegramUserId)),
            "a refused checkout must not create a customer row");
        Assert.Equal(5, await V040TestSupport.StockOfAsync(merchant, productId));

        // The same buyer with a valid phone and a real address: the happy path still works, the customer appears,
        // and this is the only stock movement.
        var addressId = await CustomerAddressTestData.CreateAsync(customer, merchant.Slug);
        using (var accepted = await PlaceAsync(
                   merchant.Slug, customer, productId, addressId, canonical, paymentMethod: null, shippingMethodId: null))
        {
            Assert.Equal(HttpStatusCode.Created, accepted.StatusCode);
        }

        Assert.True(
            await WithDbAsync(merchant.TenantId, db => db.Customers.AnyAsync(c => c.TelegramUserId == buyerTelegramUserId)),
            "the accepted checkout must create the customer row");
        Assert.Equal(4, await V040TestSupport.StockOfAsync(merchant, productId));
    }

    [PostgresFact]
    public async Task CardToCardOrder_HasNoPaymentDeadline_AndStartsAwaitingAReceipt()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 99102);
        // The shop still sets a lead time; v0.5.0 must ignore it for card-to-card instead of arming a clock.
        await EnableCardToCardAsync(merchant, paymentExpiryMinutes: 1);
        var productId = await CreateProductAsync(merchant, "Transfer Only Cup", price: 100_000m, stock: 5);

        using var customer = await CreateCustomerClientAsync(99103);
        var addressId = await CustomerAddressTestData.CreateAsync(customer, merchant.Slug);

        using var response = await PlaceAsync(
            merchant.Slug, customer, productId, addressId, StorefrontOrderTestData.BuyerPhone, "CardToCard");
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var order = await response.Content.ReadFromJsonAsync<OrderPlacementDto>(_json);

        Assert.Equal("Pending", order!.Status);
        Assert.Equal("CardToCard", order.PaymentMethod);
        Assert.Equal("AwaitingReceipt", order.PaymentStatus);
        Assert.Null(order.PaymentExpiresAt);

        // Reading it back through the merchant panel proves the deadline is absent in storage, not just in the DTO
        // the create path happened to build.
        using var asMerchant = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/orders/{order.Id}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, asMerchant.StatusCode);
        var stored = await asMerchant.Content.ReadFromJsonAsync<OrderPlacementDto>(_json);
        Assert.Null(stored!.PaymentExpiresAt);
        Assert.Equal("AwaitingReceipt", stored.PaymentStatus);
    }

    [PostgresFact]
    public async Task AddressPhone_IsOptional_ButMustBeAnIranianMobileWhenGiven()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 99104);
        using var customer = await CreateCustomerClientAsync(99105);

        using (var rejected = await customer.PostAsJsonAsync(
                   new Uri($"/api/v1/storefront/{merchant.Slug}/addresses", UriKind.Relative),
                   AddressBody("not-a-phone")))
        {
            Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
            Assert.Equal("invalid_phone", await ReadCodeAsync(rejected));
        }

        // Omitted entirely: still fine, the address simply has no phone of its own.
        using (var none = await customer.PostAsJsonAsync(
                   new Uri($"/api/v1/storefront/{merchant.Slug}/addresses", UriKind.Relative),
                   AddressBody(null)))
        {
            Assert.Equal(HttpStatusCode.Created, none.StatusCode);
            var created = await none.Content.ReadFromJsonAsync<AddressDto>(_json);
            Assert.Null(created!.Phone);
        }

        using (var normalized = await customer.PostAsJsonAsync(
                   new Uri($"/api/v1/storefront/{merchant.Slug}/addresses", UriKind.Relative),
                   AddressBody("۰۹۳۵ ۹۸۷ ۶۵۴۳")))
        {
            Assert.Equal(HttpStatusCode.Created, normalized.StatusCode);
            var created = await normalized.Content.ReadFromJsonAsync<AddressDto>(_json);
            Assert.Equal("+989359876543", created!.Phone);
        }
    }

    private static Dictionary<string, object?> AddressBody(string? phone)
    {
        var body = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["title"] = "خانه",
            ["recipientName"] = "گیرنده آزمایشی",
            ["province"] = "تهران",
            ["city"] = "تهران",
            ["addressLine"] = "خیابان آزمایشی",
            ["plaque"] = "1",
        };

        if (phone is not null)
        {
            body["phone"] = phone;
        }

        return body;
    }

    private static async Task<HttpResponseMessage> PlaceAsync(
        string shopSlug,
        HttpClient customer,
        Guid productId,
        Guid addressId,
        string? phone,
        string? paymentMethod,
        Guid? shippingMethodId = null)
    {
        var body = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["items"] = new[] { new { productId, quantity = 1 } },
            ["addressId"] = addressId,
        };

        if (phone is not null)
        {
            body["phone"] = phone;
        }

        if (paymentMethod is not null)
        {
            body["paymentMethod"] = paymentMethod;
        }

        if (shippingMethodId is not null)
        {
            body["shippingMethodId"] = shippingMethodId.Value;
        }

        using var request = new HttpRequestMessage(
            HttpMethod.Post,
            new Uri($"/api/v1/storefront/{shopSlug}/orders", UriKind.Relative))
        {
            Content = JsonContent.Create(body),
        };
        request.Headers.Add("Idempotency-Key", $"v050b-{Guid.NewGuid():N}");

        return await customer.SendAsync(request);
    }

    private static async Task<string> ReadCodeAsync(HttpResponseMessage response)
    {
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return body.RootElement.GetProperty("code").GetString()!;
    }

    private async Task<T> WithDbAsync<T>(Guid tenantId, Func<CrmDbContext, Task<T>> query)
    {
        await using var scope = _factory.Services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        return await query(scope.ServiceProvider.GetRequiredService<CrmDbContext>());
    }

    private static async Task<Guid> CreateShippingMethodAsync(
        MerchantTestClient merchant,
        string name,
        decimal price,
        bool requiresAddress,
        bool isPayAtDestination = false)
    {
        using var response = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/shipping-methods", UriKind.Relative),
            new
            {
                name,
                description = (string?)null,
                price,
                freeAboveAmount = (decimal?)null,
                isPayAtDestination,
                requiresAddress,
                estimatedDaysText = (string?)null,
                sortOrder = 0,
                isActive = true,
            });
        Assert.True(
            HttpStatusCode.Created == response.StatusCode,
            $"shipping method '{name}' failed: {await response.Content.ReadAsStringAsync()}");
        var created = await response.Content.ReadFromJsonAsync<IdDto>(_json);
        return created!.Id;
    }

    private static async Task EnableCardToCardAsync(MerchantTestClient merchant, int? paymentExpiryMinutes = null)
    {
        var body = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["enableCardToCard"] = true,
            ["cardNumber"] = "6037-9911-2233-4455",
            ["cardHolderName"] = "گالری نور",
            ["bankName"] = "بانک ملی",
        };

        if (paymentExpiryMinutes is not null)
        {
            // Sent on purpose: a shop that still posts the old field must not have it acted upon for card-to-card.
            body["paymentExpiryMinutes"] = paymentExpiryMinutes;
        }

        using var response = await merchant.Client.PatchAsJsonAsync(
            new Uri("/api/v1/merchant/shop", UriKind.Relative),
            body);
        Assert.True(HttpStatusCode.OK == response.StatusCode, $"shop patch failed: {await response.Content.ReadAsStringAsync()}");
    }

    private async Task<HttpClient> CreateCustomerClientAsync(long telegramUserId)
    {
        var client = _factory.CreateClient();
        var login = await client.PostAsJsonAsync(
            new Uri("/api/v1/auth/telegram", UriKind.Relative),
            new { initData = InitDataBuilder.Build(telegramUserId: telegramUserId) });

        login.EnsureSuccessStatusCode();
        var auth = await login.Content.ReadFromJsonAsync<AuthDto>(_json);
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", auth!.AccessToken);
        return client;
    }

    private static async Task<Guid> CreateProductAsync(
        MerchantTestClient merchant,
        string name,
        decimal price,
        int stock)
    {
        var categorySlug = $"cat-{Guid.NewGuid():N}"[..12];
        var catResp = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/categories", UriKind.Relative),
            new { name = categorySlug, slug = categorySlug, isActive = true });
        catResp.EnsureSuccessStatusCode();
        var cat = await catResp.Content.ReadFromJsonAsync<IdDto>(_json);

        var prodResp = await merchant.Client.PostAsJsonAsync(
            new Uri("/api/v1/merchant/products", UriKind.Relative),
            new { categoryId = cat!.Id, name, nameEn = name, price, stock, isActive = true });
        prodResp.EnsureSuccessStatusCode();
        var prod = await prodResp.Content.ReadFromJsonAsync<IdDto>(_json);
        return prod!.Id;
    }

    private sealed record AuthDto(string AccessToken);

    private sealed record IdDto(Guid Id);

    private sealed record AddressDto(Guid Id, string? Phone);

    private sealed record OrderPlacementDto(
        Guid Id,
        string Status,
        string PaymentMethod,
        string PaymentStatus,
        DateTimeOffset? PaymentExpiresAt,
        string? RecipientPhone);
}
