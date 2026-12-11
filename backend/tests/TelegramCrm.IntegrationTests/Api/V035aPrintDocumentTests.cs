using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Orders;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.Infrastructure.Storage;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>Boots the API with a fixed public origin so the capability URL is absolute and https.</summary>
public sealed class PrintDocumentApiFactory : CrmApiFactory
{
    public PrintDocumentApiFactory()
        : base(new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            ["App:PublicBaseUrl"] = "https://shop.example.test",
        })
    {
    }
}

/// <summary>
/// v0.3.5-a §B3/§B4 (ADR-0015 §2): server-side rendered print documents behind a five-minute
/// capability URL — minting, the byte-for-byte download, the refusal matrix and the eviction policy.
/// </summary>
public sealed class V035aPrintDocumentTests : IClassFixture<PrintDocumentApiFactory>
{
    private const string _printPath = "/api/v1/merchant/orders/print-document";
    private const string _downloadPrefix = "/api/v1/public/print-downloads/";
    private const string _expectedCsp =
        "sandbox; default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly PrintDocumentApiFactory _factory;

    public V035aPrintDocumentTests(PrintDocumentApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task PrintDocument_Returns201WithCapabilityUrl_AndTheDownloadServesTheStoredBytes()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_100_001);
        var (orderId, productName) = await SeedOrderAsync(merchant.TenantId, orderNumber: 5_001, lines: 2);

        var response = await PostPrintAsync(merchant, new
        {
            orderIds = new[] { orderId },
            docType = "invoice",
            paperSize = "a4",
            lang = "fa",
        });

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);

        var body = await ReadJsonAsync(response);
        var downloadUrl = body.GetProperty("downloadUrl").GetString()!;
        var fileName = body.GetProperty("fileName").GetString()!;
        var expiresAt = body.GetProperty("expiresAt").GetDateTimeOffset();

        Assert.True(Uri.TryCreate(downloadUrl, UriKind.Absolute, out var uri));
        Assert.Equal(Uri.UriSchemeHttps, uri!.Scheme);
        Assert.Equal("shop.example.test", uri.Host);
        Assert.StartsWith(_downloadPrefix, uri.AbsolutePath);
        Assert.Matches(new Regex(@"^invoice-\d{8}-\d{6}-[0-9a-f]{8}\.html$"), fileName);
        Assert.Equal(response.Headers.Location!.AbsolutePath, uri.AbsolutePath);

        var delta = expiresAt - DateTimeOffset.UtcNow;
        Assert.InRange(delta, TimeSpan.FromMinutes(4), TimeSpan.FromMinutes(5.5));

        // The capability URL is anonymous: no token, no cookie, and the public prefix is TMA-exempt.
        using var anonymous = _factory.CreateClient();
        var download = await anonymous.GetAsync(new Uri(uri.AbsolutePath, UriKind.Relative));

        Assert.Equal(HttpStatusCode.OK, download.StatusCode);
        Assert.Equal("text/html; charset=utf-8", download.Content.Headers.ContentType?.ToString());
        Assert.Equal(_expectedCsp, download.Headers.GetValues("Content-Security-Policy").Single());
        Assert.Equal("no-store, max-age=0", download.Headers.CacheControl?.ToString());
        Assert.Equal("nosniff", download.Headers.GetValues("X-Content-Type-Options").Single());
        Assert.Equal("no-referrer", download.Headers.GetValues("Referrer-Policy").Single());

        var disposition = download.Content.Headers.ContentDisposition!;
        Assert.Equal("attachment", disposition.DispositionType);
        Assert.Equal(fileName, disposition.FileName?.Trim('"'));
        Assert.Contains($"filename*=UTF-8''{Uri.EscapeDataString(fileName)}", download.Content.Headers.GetValues("Content-Disposition").Single());

        var html = await download.Content.ReadAsStringAsync();
        Assert.Contains(productName, html, StringComparison.Ordinal);
        Assert.Contains("5001", html, StringComparison.Ordinal);
        Assert.Contains("@media print", html, StringComparison.Ordinal);
        Assert.DoesNotContain("{{", html, StringComparison.Ordinal);
    }

    [PostgresFact]
    public async Task Download_MalformedOrUnknownToken_Is404PrintDownloadNotFound()
    {
        using var client = _factory.CreateClient();

        foreach (var token in new[]
                 {
                     "short",
                     new string('A', 42),
                     new string('A', 44),
                     new string('!', 43),
                     new string('A', 43), // well-formed shape, but never minted
                 })
        {
            var response = await client.GetAsync(new Uri(_downloadPrefix + Uri.EscapeDataString(token), UriKind.Relative));

            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            Assert.Equal("print_download_not_found", await ReadCodeAsync(response));
        }
    }

    [PostgresFact]
    public async Task Download_AfterTheEntryIsGone_Is404()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_100_002);
        var (orderId, _) = await SeedOrderAsync(merchant.TenantId, orderNumber: 5_002);

        var downloadUrl = (await ReadJsonAsync(await PostPrintAsync(merchant, new
        {
            orderIds = new[] { orderId },
            docType = "label",
            paperSize = "thermal",
            lang = "en",
        }))).GetProperty("downloadUrl").GetString()!;

        var path = new Uri(downloadUrl).AbsolutePath;
        using var client = _factory.CreateClient();
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync(new Uri(path, UriKind.Relative))).StatusCode);

        // Five minutes of real time is not testable; reaching the same 404 the expiry sweep produces is.
        var cache = _factory.Services.GetRequiredService<IMemoryCache>();
        cache.Remove(path[_downloadPrefix.Length..]);

        var afterExpiry = await client.GetAsync(new Uri(path, UriKind.Relative));
        Assert.Equal(HttpStatusCode.NotFound, afterExpiry.StatusCode);
        Assert.Equal("print_download_not_found", await ReadCodeAsync(afterExpiry));
    }

    [PostgresFact]
    public async Task PrintDocument_ForeignOrderId_Is404OrderNotFound()
    {
        var owner = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_100_003);
        var stranger = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_100_004);
        var (ownerOrderId, _) = await SeedOrderAsync(owner.TenantId, orderNumber: 5_003);

        var response = await PostPrintAsync(stranger, new
        {
            orderIds = new[] { ownerOrderId },
            docType = "invoice",
            paperSize = "a4",
            lang = "fa",
        });

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.Equal("order_not_found", await ReadCodeAsync(response));
    }

    [PostgresFact]
    public async Task PrintDocument_ValidatorCodes_AreExact()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_100_005);
        var (orderId, _) = await SeedOrderAsync(merchant.TenantId, orderNumber: 5_004);

        var tooMany = Enumerable.Range(0, PrintDocumentOptions.MaxOrderIds + 1).Select(_ => Guid.NewGuid()).ToArray();

        var cases = new (object Payload, string Code)[]
        {
            (new { orderIds = Array.Empty<Guid>(), docType = "invoice", paperSize = "a4", lang = "fa" }, "print_document_orders_required"),
            (new { orderIds = (Guid[]?)null, docType = "invoice", paperSize = "a4", lang = "fa" }, "print_document_orders_required"),
            (new { orderIds = tooMany, docType = "invoice", paperSize = "a4", lang = "fa" }, "print_document_too_many_orders"),
            (new { orderIds = new[] { orderId }, docType = "pdf", paperSize = "a4", lang = "fa" }, "print_document_doc_type_invalid"),
            (new { orderIds = new[] { orderId }, docType = "invoice", paperSize = "a5", lang = "fa" }, "print_document_paper_size_invalid"),
            (new { orderIds = new[] { orderId }, docType = "invoice", paperSize = "a4", lang = "ar" }, "print_document_lang_invalid"),
        };

        foreach (var (payload, code) in cases)
        {
            var response = await PostPrintAsync(merchant, payload);
            Assert.Equal(HttpStatusCode.UnprocessableEntity, response.StatusCode);
            Assert.Equal(code, await ReadCodeAsync(response));
        }
    }

    [PostgresFact]
    public async Task PrintDocument_AboveTheOneMegabyteCap_Is422PrintDocumentTooLarge()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_100_006);

        // 50 orders × 80 lines is 4 000 item rows — comfortably past 1 MiB of rendered HTML, so the cap
        // must refuse the request instead of returning a truncated document.
        var orderIds = new List<Guid>();
        for (var i = 0; i < PrintDocumentOptions.MaxOrderIds; i++)
        {
            orderIds.Add((await SeedOrderAsync(
                merchant.TenantId,
                orderNumber: 6_000 + i,
                lines: 80,
                productName: new string('ن', 200))).OrderId);
        }

        var response = await PostPrintAsync(merchant, new
        {
            orderIds = orderIds.ToArray(),
            docType = "invoice",
            paperSize = "a4",
            lang = "fa",
        });

        Assert.Equal(HttpStatusCode.UnprocessableEntity, response.StatusCode);
        Assert.Equal("print_document_too_large", await ReadCodeAsync(response));
    }

    [PostgresFact]
    public async Task PrintDocument_NeverKeepsMoreThanFiveLiveDocumentsPerTenant()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_100_007);
        var (orderId, _) = await SeedOrderAsync(merchant.TenantId, orderNumber: 5_005);

        var paths = new List<string>();
        for (var i = 0; i < PrintDocumentStore.PerTenantLimit + 1; i++)
        {
            var body = await ReadJsonAsync(await PostPrintAsync(merchant, new
            {
                orderIds = new[] { orderId },
                docType = "invoice",
                paperSize = "a4",
                lang = "fa",
            }));
            paths.Add(new Uri(body.GetProperty("downloadUrl").GetString()!).AbsolutePath);
        }

        using var client = _factory.CreateClient();

        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync(new Uri(paths[0], UriKind.Relative))).StatusCode);

        for (var i = 1; i < paths.Count; i++)
        {
            Assert.Equal(HttpStatusCode.OK, (await client.GetAsync(new Uri(paths[i], UriKind.Relative))).StatusCode);
        }
    }

    private static async Task<HttpResponseMessage> PostPrintAsync(MerchantTestClient merchant, object payload) =>
        await merchant.Client.PostAsJsonAsync(new Uri(_printPath, UriKind.Relative), payload, _json);

    private static async Task<JsonElement> ReadJsonAsync(HttpResponseMessage response) =>
        JsonDocument.Parse(await response.Content.ReadAsStringAsync()).RootElement.Clone();

    private static async Task<string> ReadCodeAsync(HttpResponseMessage response)
    {
        var problem = JsonDocument.Parse(await response.Content.ReadAsStringAsync()).RootElement;
        return problem.GetProperty("code").GetString()!;
    }

    private async Task<(Guid OrderId, string ProductName)> SeedOrderAsync(
        Guid tenantId,
        int orderNumber,
        int lines = 1,
        string? productName = null)
    {
        using var scope = _factory.Services.CreateScope();
        scope.ServiceProvider.GetRequiredService<ISystemTenantSetter>().SetSystemTenant(tenantId);
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var now = DateTimeOffset.UtcNow;
        var category = new Category
        {
            TenantId = tenantId,
            Name = "دسته آزمایشی",
            Slug = $"cat-{Guid.NewGuid():N}"[..16],
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.Categories.Add(category);

        var name = productName ?? "کالای آزمایشی";
        var product = new Product
        {
            TenantId = tenantId,
            CategoryId = category.Id,
            Name = "کالای چاپ",
            Price = 250_000m,
            Stock = 1_000,
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.Products.Add(product);

        var customer = new Customer
        {
            TenantId = tenantId,
            TelegramUserId = 9_500_000 + orderNumber,
            DisplayName = "مشتری آزمایشی",
            Phone = "0912****0001",
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.Customers.Add(customer);

        var subtotal = 250_000m * lines;
        var order = new Order
        {
            TenantId = tenantId,
            CustomerId = customer.Id,
            OrderNumber = orderNumber,
            SubtotalAmount = subtotal,
            CouponDiscountAmount = 0m,
            ShippingAmount = 0m,
            TotalAmount = subtotal,
            Currency = "IRR",
            PaymentMethod = PaymentMethod.CardToCard,
            PaymentStatus = PaymentStatus.NotRequired,
            RecipientName = "سارا احمدی",
            RecipientPhone = "09123456789",
            ShippingProvince = "تهران",
            ShippingCity = "تهران",
            ShippingAddressSnapshot = "خیابان انقلاب، پلاک ۵",
            ShippingPostalCode = "1234567890",
            ShippingMethodNameSnapshot = "پست پیشتاز",
            Note = null,
            PlacedAt = now,
            CreatedAt = now,
            UpdatedAt = now,
        };
        order.TransitionTo(OrderStatus.Confirmed);
        db.Orders.Add(order);

        for (var i = 0; i < lines; i++)
        {
            db.OrderItems.Add(new OrderItem
            {
                TenantId = tenantId,
                OrderId = order.Id,
                ProductId = product.Id,
                ProductNameSnapshot = name,
                UnitPrice = 250_000m,
                Quantity = 1,
                CreatedAt = now,
                UpdatedAt = now,
            });
        }

        await db.SaveChangesAsync();
        return (order.Id, name);
    }
}
