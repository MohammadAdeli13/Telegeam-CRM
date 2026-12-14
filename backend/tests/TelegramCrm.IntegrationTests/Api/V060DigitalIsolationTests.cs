using System.Net;
using System.Net.Http.Json;
using System.Text;
using Microsoft.EntityFrameworkCore;
using TelegramCrm.Domain.Enums;
using TelegramCrm.IntegrationTests.Support;
using static TelegramCrm.IntegrationTests.Support.V060DigitalTestSupport;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.6.0-contract §5.1 (blocking DTO isolation), §5.3 (short-lived download tokens) and §8.2 cross-tenant behaviour.
/// A leaked activation code is unrecoverable, so these proofs are deliberately paranoid: they serialise whole responses and
/// search the raw bytes for the planted secret rather than trusting field-by-field assertions.
/// </summary>
public sealed class V060DigitalIsolationTests
{
    private static string Secret => "SEKRET-9F2A";

    private static string[] IntruderCodes { get; } = ["STOLEN-1"];

    private CrmApiFactory _factory = null!;

    [PostgresFact]
    public async Task PooledCodes_NeverLeakIntoCatalogCardOrPdp_AndAreMaskedForTheSellerUntilRevealed()
    {
        await using var factory = new CrmApiFactory();
        _factory = factory;

        var merchant = await MerchantTestClient.CreateAsync(_factory, 93010);
        await EnableCardToCardAsync(merchant);

        var productId = await CreateProductAsync(merchant, "کد اشتراک ویژه", 950_000m, stock: 5);
        await ConfigureAsync(merchant, productId, syncStockWithCodePool: false, deliveryNote: "کد را در ربات وارد کنید");
        await AddCodesAsync(merchant, productId, Secret);

        var anonymous = _factory.CreateClient();

        var catalog = await anonymous.GetAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/products", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, catalog.StatusCode);
        Assert.DoesNotContain(Secret, await catalog.Content.ReadAsStringAsync());

        var pdp = await anonymous.GetAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/products/{productId}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, pdp.StatusCode);
        Assert.DoesNotContain(Secret, await pdp.Content.ReadAsStringAsync());

        var merchantProduct = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/products/{productId}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, merchantProduct.StatusCode);
        Assert.DoesNotContain(Secret, await merchantProduct.Content.ReadAsStringAsync());

        // Seller-facing pool: masked to the last four characters unless reveal=true is asked for explicitly.
        var maskedResp = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-codes", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, maskedResp.StatusCode);
        Assert.DoesNotContain(Secret, await maskedResp.Content.ReadAsStringAsync());
        var masked = await maskedResp.Content.ReadFromJsonAsync<CodePageDto>(Json);
        var maskedCode = Assert.Single(masked!.Items);
        Assert.Equal("••••", maskedCode.Value[..4]);
        Assert.Equal(Secret[^4..], maskedCode.Value[^4..]);
        Assert.Equal("••••" + Secret[^4..], maskedCode.Value);

        var revealedResp = await merchant.Client.GetAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-codes?reveal=true", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, revealedResp.StatusCode);
        var revealed = await revealedResp.Content.ReadFromJsonAsync<CodePageDto>(Json);
        Assert.Equal(Secret, Assert.Single(revealed!.Items).Value);

        // The owner sees the code only after the payment gate opens and the claim commits.
        using var owner = await CreateCustomerAsync(_factory, 94010);
        var order = await PlaceCardToCardOrderAsync(owner, merchant.Slug, productId, quantity: 1);

        var beforePayment = await owner.GetAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/orders/{order.Id}", UriKind.Relative));
        Assert.DoesNotContain(Secret, await beforePayment.Content.ReadAsStringAsync());

        await SubmitReceiptAsync(owner, merchant.Slug, order.Id);
        await ApproveAsync(merchant, order.Id);

        var delivered = await GetBuyerOrderAsync(owner, merchant.Slug, order.Id);
        var card = Assert.Single(delivered.DigitalDeliveries!);
        Assert.Equal(Secret, Assert.Single(card.Items).Value);

        // A second buyer asking for that order gets a 404, never a 403 and never the payload.
        using var stranger = await CreateCustomerAsync(_factory, 94011);
        var strangerView = await stranger.GetAsync(
            new Uri($"/api/v1/storefront/{merchant.Slug}/orders/{order.Id}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.NotFound, strangerView.StatusCode);
        Assert.DoesNotContain(Secret, await strangerView.Content.ReadAsStringAsync());
    }

    [PostgresFact]
    public async Task ForeignProductOrOrderId_Is404_OnEveryMerchantDigitalRoute()
    {
        await using var factory = new CrmApiFactory();
        _factory = factory;

        var owner = await MerchantTestClient.CreateAsync(_factory, 93011);
        await EnableCardToCardAsync(owner);
        var productId = await CreateProductAsync(owner, "دوره کامل", 2_500_000m, stock: 3);
        await ConfigureAsync(owner, productId, syncStockWithCodePool: false);
        await AddCodesAsync(owner, productId, "OMEGA-1234");

        using var buyer = await CreateCustomerAsync(_factory, 94012);
        var order = await PlaceCardToCardOrderAsync(buyer, owner.Slug, productId, quantity: 1);
        var codePage = await owner.Client.GetAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-codes", UriKind.Relative));
        var ownedCodes = await codePage.Content.ReadFromJsonAsync<CodePageDto>(Json);
        var codeId = Assert.Single(ownedCodes!.Items).Id;

        var intruder = await MerchantTestClient.CreateAsync(_factory, 93012);

        var configUri = new Uri($"/api/v1/merchant/products/{productId}/digital-delivery", UriKind.Relative);
        var codesUri = new Uri($"/api/v1/merchant/products/{productId}/digital-codes", UriKind.Relative);
        var fileUri = new Uri($"/api/v1/merchant/products/{productId}/digital-delivery/file", UriKind.Relative);
        var retryUri = new Uri($"/api/v1/merchant/orders/{order.Id}/digital-delivery/retry", UriKind.Relative);

        Assert.Equal(HttpStatusCode.NotFound, (await intruder.Client.GetAsync(configUri)).StatusCode);

        var putConfig = await intruder.Client.PutAsJsonAsync(configUri, new
        {
            enabled = true,
            deliveryType = "CodePool",
            staticContentText = (string?)null,
            deliveryNote = (string?)null,
            syncStockWithCodePool = false,
        });
        Assert.Equal(HttpStatusCode.NotFound, putConfig.StatusCode);

        Assert.Equal(
            HttpStatusCode.NotFound,
            (await intruder.Client.PostAsJsonAsync(codesUri, new { codes = IntruderCodes })).StatusCode);

        Assert.Equal(HttpStatusCode.NotFound, (await intruder.Client.GetAsync(codesUri)).StatusCode);

        var delete = await intruder.Client.DeleteAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-codes/{codeId}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.NotFound, delete.StatusCode);

        using (var form = CreateFileForm(Encoding.UTF8.GetBytes("%PDF-1.4\n"), "application/pdf", "guide.pdf"))
        {
            var upload = await intruder.Client.PostAsync(fileUri, form);
            Assert.Equal(HttpStatusCode.NotFound, upload.StatusCode);
        }

        Assert.Equal(HttpStatusCode.NotFound, (await intruder.Client.PostAsync(retryUri, null)).StatusCode);

        // Nothing the intruder attempted may have changed the owner's data.
        var page = await owner.Client.GetAsync(
            new Uri($"/api/v1/merchant/products/{productId}/digital-codes?reveal=true", UriKind.Relative));
        var owned = await page.Content.ReadFromJsonAsync<CodePageDto>(Json);
        var code = Assert.Single(owned!.Items);
        Assert.Equal("OMEGA-1234", code.Value);
        Assert.False(code.IsClaimed);
    }

    [PostgresFact]
    public async Task DownloadToken_ServesTheStoredFileWithSafeHeaders_AndNothingIsGuessable()
    {
        await using var factory = new CrmApiFactory();
        _factory = factory;

        var merchant = await MerchantTestClient.CreateAsync(_factory, 93013);
        await EnableCardToCardAsync(merchant);

        var productId = await CreateProductAsync(merchant, "کتاب الکترونیکی", 400_000m, stock: 3);
        const string pdf = "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n";
        using (var form = CreateFileForm(Encoding.UTF8.GetBytes(pdf), "application/pdf", "kitab.pdf"))
        {
            var upload = await merchant.Client.PostAsync(
                new Uri($"/api/v1/merchant/products/{productId}/digital-delivery/file", UriKind.Relative),
                form);
            Assert.Equal(HttpStatusCode.OK, upload.StatusCode);
        }

        using var buyer = await CreateCustomerAsync(_factory, 94013);
        var order = await PlaceCardToCardOrderAsync(buyer, merchant.Slug, productId, quantity: 1);
        await SubmitReceiptAsync(buyer, merchant.Slug, order.Id);
        await ApproveAsync(merchant, order.Id);

        var buyerView = await GetBuyerOrderAsync(buyer, merchant.Slug, order.Id);
        var card = Assert.Single(buyerView.DigitalDeliveries!);
        Assert.Equal("FileAsset", card.DeliveryType);
        Assert.NotNull(card.File);
        Assert.Equal("kitab.pdf", card.File!.FileName);
        Assert.True(card.File.HasDownload);

        var mintedResp = await buyer.PostAsync(
            new Uri(
                $"/api/v1/storefront/{merchant.Slug}/orders/{order.Id}/digital-delivery/{card.DeliveryId}/download-token",
                UriKind.Relative),
            null);
        Assert.Equal(HttpStatusCode.OK, mintedResp.StatusCode);
        var minted = await mintedResp.Content.ReadFromJsonAsync<DownloadTokenDto>(Json);
        Assert.NotNull(minted);
        Assert.Equal("application/pdf", minted!.ContentType);
        Assert.Equal("kitab.pdf", minted.FileName);
        Assert.True(minted.ExpiresAtUtc > DateTimeOffset.UtcNow);
        Assert.True(minted.ExpiresAtUtc <= DateTimeOffset.UtcNow.AddMinutes(3));

        var anonymous = _factory.CreateClient();
        var download = await anonymous.GetAsync(
            new Uri($"/api/v1/public/digital-downloads/{minted.Token}", UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, download.StatusCode);
        Assert.Equal("application/pdf", download.Content.Headers.ContentType!.MediaType);
        Assert.Equal("attachment", download.Content.Headers.ContentDisposition!.DispositionType);
        Assert.Equal("nosniff", download.Headers.GetValues("X-Content-Type-Options").Single());
        Assert.Contains("sandbox", download.Headers.GetValues("Content-Security-Policy").Single());
        Assert.Contains("no-store", download.Headers.CacheControl!.ToString());
        Assert.Equal(pdf, await download.Content.ReadAsStringAsync());

        // The token is single purpose: it is the only way in, and it cannot be guessed or reused after expiry.
        var unknown = await anonymous.GetAsync(
            new Uri("/api/v1/public/digital-downloads/not-a-real-token", UriKind.Relative));
        Assert.Equal(HttpStatusCode.NotFound, unknown.StatusCode);

        // An undelivered ledger row has no file to hand out, even for the order's own buyer (§8.2 route 19: 409).
        var codePoolId = await CreateProductAsync(merchant, "کد بدون موجودی", 90_000m, stock: 2);
        await ConfigureAsync(merchant, codePoolId, syncStockWithCodePool: false);
        var unpaid = await PlaceCardToCardOrderAsync(buyer, merchant.Slug, codePoolId, quantity: 1);
        await SubmitReceiptAsync(buyer, merchant.Slug, unpaid.Id);
        await ApproveAsync(merchant, unpaid.Id);

        var outOfStock = await WithDbAsync(_factory, merchant.TenantId, db => db.OrderDigitalDeliveries
            .IgnoreQueryFilters()
            .SingleAsync(d => d.OrderId == unpaid.Id));
        Assert.Equal(DigitalDeliveryStatus.OutOfStock, outOfStock.Status);

        var refused = await buyer.PostAsync(
            new Uri(
                $"/api/v1/storefront/{merchant.Slug}/orders/{unpaid.Id}/digital-delivery/{outOfStock.Id}/download-token",
                UriKind.Relative),
            null);
        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        Assert.Contains("digital_delivery_disabled", await refused.Content.ReadAsStringAsync());
    }
}
