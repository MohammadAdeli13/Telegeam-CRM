using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Orders;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// Boots the app with a PDF renderer that fails the way a missing native stack fails, so the 422 path and
/// its once-per-process log line are exercised without pretending Skia is absent from this machine.
/// </summary>
public sealed class PdfUnavailableApiFactory : CrmApiFactory
{
    internal static ConcurrentQueue<string> Logs { get; } = new();

    public PdfUnavailableApiFactory()
        : base(new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            ["App:PublicBaseUrl"] = "https://shop.example.test",
        })
    {
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        base.ConfigureWebHost(builder);

        builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<IOrderPrintDocumentPdfRenderer>();
            services.AddSingleton<IOrderPrintDocumentPdfRenderer, UnavailablePdfRenderer>();
            services.AddSingleton<ILoggerProvider>(new QueueLoggerProvider(Logs));
        });
    }

    private sealed class UnavailablePdfRenderer : IOrderPrintDocumentPdfRenderer
    {
        public byte[] Render(OrderPrintDataDto data, string docType, string paperSize, string lang) =>
            throw new DllNotFoundException("libQuestPDF is not present in this test process");
    }

    private sealed class QueueLoggerProvider(ConcurrentQueue<string> sink) : ILoggerProvider
    {
        public ILogger CreateLogger(string categoryName) => new QueueLogger(sink);

        public void Dispose()
        {
        }

        private sealed class QueueLogger(ConcurrentQueue<string> sink) : ILogger
        {
            public IDisposable? BeginScope<TState>(TState state)
                where TState : notnull => null;

            public bool IsEnabled(LogLevel logLevel) => true;

            public void Log<TState>(
                LogLevel logLevel,
                EventId eventId,
                TState state,
                Exception? exception,
                Func<TState, Exception?, string> formatter) =>
                sink.Enqueue(formatter(state, exception));
        }
    }
}

/// <summary>
/// v0.4.1-contract §C.3/§C.5/§C.8: <c>?format=pdf</c> on the merchant print route, the headers the public
/// download serves for a PDF, the deterministic file name and bytes, the single-use capability, the
/// refusal matrix, and the 50-order budget.
/// </summary>
public sealed class V041PrintPdfTests : IClassFixture<PrintDocumentApiFactory>
{
    private const string _printPath = "/api/v1/merchant/orders/print-document";
    private const string _downloadPrefix = "/api/v1/public/print-downloads/";

    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly PrintDocumentApiFactory _factory;

    public V041PrintPdfTests(PrintDocumentApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task DefaultFormat_IsTheExistingHtmlArtefact_ByteForByte()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_200_001);
        var (orderId, productName) = await _factory.SeedPrintableOrderAsync(merchant.TenantId, orderNumber: 7_001, lines: 2);

        var withoutFormat = await PostAsync(merchant, [orderId]);
        var explicitHtml = await PostAsync(merchant, [orderId], "format=html");

        Assert.Equal(HttpStatusCode.Created, withoutFormat.StatusCode);
        Assert.Equal(HttpStatusCode.Created, explicitHtml.StatusCode);

        using var client = _factory.CreateClient();
        var plain = await DownloadAsync(client, withoutFormat);
        var explicitDocument = await DownloadAsync(client, explicitHtml);

        Assert.Equal("text/html; charset=utf-8", plain.ContentType);
        Assert.Equal(plain.ContentType, explicitDocument.ContentType);
        Assert.Equal(plain.Bytes, explicitDocument.Bytes);

        var html = Encoding.UTF8.GetString(plain.Bytes);
        Assert.Contains(productName, html, StringComparison.Ordinal);
        Assert.Contains("@media print", html, StringComparison.Ordinal);
    }

    [PostgresFact]
    public async Task PdfFormat_ServesApplicationPdfWithAttachmentAndNosniff_AndNoCsp()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_200_002);
        var (orderId, _) = await _factory.SeedPrintableOrderAsync(merchant.TenantId, orderNumber: 7_002);

        var response = await PostAsync(merchant, [orderId], "format=pdf");
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);

        var body = await ReadJsonAsync(response);
        Assert.Equal("invoice-7002.pdf", body.GetProperty("fileName").GetString());

        using var client = _factory.CreateClient();
        using var download = await client.GetAsync(new Uri(_downloadPrefix + await TokenAsync(response), UriKind.Relative));

        Assert.Equal(HttpStatusCode.OK, download.StatusCode);
        Assert.Equal("application/pdf", download.Content.Headers.ContentType?.MediaType);

        var disposition = download.Content.Headers.ContentDisposition!;
        Assert.Equal("attachment", disposition.DispositionType);
        Assert.Equal("invoice-7002.pdf", disposition.FileName?.Trim('"'));

        Assert.Equal("nosniff", download.Headers.GetValues("X-Content-Type-Options").Single());
        Assert.Equal("no-store, max-age=0", download.Headers.CacheControl?.ToString());
        Assert.Equal("no-referrer", download.Headers.GetValues("Referrer-Policy").Single());

        // A PDF is not a document the browser renders: the HTML sandbox policy would be meaningless here.
        Assert.False(download.Headers.Contains("Content-Security-Policy"));

        var bytes = await download.Content.ReadAsByteArrayAsync();
        Assert.Equal("%PDF", Encoding.ASCII.GetString(bytes, 0, 4));
        Assert.True(bytes.Length < PrintDocumentOptions.MaxDocumentBytes);
    }

    [PostgresFact]
    public async Task PdfFormat_IsDeterministic_TwoRequestsRenderTheSameBytes()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_200_003);
        var (orderId, _) = await _factory.SeedPrintableOrderAsync(merchant.TenantId, orderNumber: 7_003, lines: 2);

        using var client = _factory.CreateClient();

        var first = await DownloadAsync(client, await PostAsync(merchant, [orderId], "format=pdf"));
        var second = await DownloadAsync(client, await PostAsync(merchant, [orderId], "format=pdf"));

        Assert.Equal(Sha256(first.Bytes), Sha256(second.Bytes));
    }

    [PostgresFact]
    public async Task PdfFormat_NamesTheFileAfterTheDocumentTypeAndTheOrderNumber()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_200_004);
        var (firstOrderId, _) = await _factory.SeedPrintableOrderAsync(merchant.TenantId, orderNumber: 7_004);
        var (secondOrderId, _) = await _factory.SeedPrintableOrderAsync(merchant.TenantId, orderNumber: 7_005);

        Assert.Equal("invoice-7004.pdf", await FileNameAsync(merchant, [firstOrderId], PrintDocumentOptions.DocTypeInvoice));
        Assert.Equal("label-7004.pdf", await FileNameAsync(merchant, [firstOrderId], PrintDocumentOptions.DocTypeLabel));

        // `docType=both` is the request value; §C.2 names the combined artefact «invoice-label».
        Assert.Equal("invoice-label-7004.pdf", await FileNameAsync(merchant, [firstOrderId], PrintDocumentOptions.DocTypeBoth));

        // Contract §C.2: a selection of N orders carries «-plus{N-1}» and the *first selected* order number.
        Assert.Equal(
            "invoice-7004-plus1.pdf",
            await FileNameAsync(merchant, [firstOrderId, secondOrderId], PrintDocumentOptions.DocTypeInvoice));
    }

    [PostgresFact]
    public async Task PdfFormat_IsSingleUse_TheSecondGetOfTheSameCapabilityIs404()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_200_005);
        var (orderId, _) = await _factory.SeedPrintableOrderAsync(merchant.TenantId, orderNumber: 7_006);

        var response = await PostAsync(merchant, [orderId], "format=pdf");
        var path = new Uri(_downloadPrefix + await TokenAsync(response), UriKind.Relative);

        using var client = _factory.CreateClient();
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync(path)).StatusCode);

        var second = await client.GetAsync(path);
        Assert.Equal(HttpStatusCode.NotFound, second.StatusCode);
        Assert.Equal("print_download_not_found", await ReadCodeAsync(second));
    }

    [PostgresFact]
    public async Task InvalidFormat_Is422PrintDocumentInvalidFormat_AndCaseSensitive()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_200_006);
        var (orderId, _) = await _factory.SeedPrintableOrderAsync(merchant.TenantId, orderNumber: 7_007);

        foreach (var format in new[] { "format=HTML", "format=Pdf", "format=txt", "format=%20pdf" })
        {
            var response = await PostAsync(merchant, [orderId], format);

            Assert.Equal(HttpStatusCode.UnprocessableEntity, response.StatusCode);
            Assert.Equal("print_document_invalid_format", await ReadCodeAsync(response));
        }
    }

    [PostgresFact]
    public async Task FiftyOrders_StayUnderOneMegabyte_AndUnderTwoSeconds()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_200_007);

        var orderIds = new List<Guid>();
        for (var i = 0; i < PrintDocumentOptions.MaxOrderIds; i++)
        {
            orderIds.Add((await _factory.SeedPrintableOrderAsync(merchant.TenantId, orderNumber: 7_100 + i, lines: 2)).OrderId);
        }

        using var client = _factory.CreateClient();

        // Warm-up: the first PDF in a process pays for the native stack and the embedded font registration.
        var warmUp = await PostAsync(merchant, [orderIds[0]], "format=pdf");
        Assert.Equal(HttpStatusCode.Created, warmUp.StatusCode);
        _ = await DownloadAsync(client, warmUp);

        var watch = Stopwatch.StartNew();
        var response = await PostAsync(merchant, orderIds, "format=pdf");
        watch.Stop();

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.True(watch.Elapsed < TimeSpan.FromSeconds(2), $"50 orders took {watch.ElapsedMilliseconds} ms.");

        var pdf = await DownloadAsync(client, response);

        Assert.Equal("invoice-7100-plus49.pdf", (await ReadJsonAsync(response)).GetProperty("fileName").GetString());
        Assert.True(pdf.Bytes.Length < PrintDocumentOptions.MaxDocumentBytes, $"50 orders rendered to {pdf.Bytes.Length} B.");
    }

    private static async Task<HttpResponseMessage> PostAsync(
        MerchantTestClient merchant,
        IReadOnlyList<Guid> orderIds,
        string? query = null) =>
        await merchant.Client.PostAsJsonAsync(
            new Uri(query is null ? _printPath : $"{_printPath}?{query}", UriKind.Relative),
            new
            {
                orderIds,
                docType = "invoice",
                paperSize = "a4",
                lang = "fa",
            },
            _json);

    private static async Task<string> FileNameAsync(MerchantTestClient merchant, IReadOnlyList<Guid> orderIds, string docType)
    {
        var response = await merchant.Client.PostAsJsonAsync(
            new Uri($"{_printPath}?format=pdf", UriKind.Relative),
            new { orderIds, docType, paperSize = "a4", lang = "fa" },
            _json);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await ReadJsonAsync(response)).GetProperty("fileName").GetString()!;
    }

    private static async Task<string> TokenAsync(HttpResponseMessage response) =>
        new Uri((await ReadJsonAsync(response)).GetProperty("downloadUrl").GetString()!).AbsolutePath[_downloadPrefix.Length..];

    private static async Task<(byte[] Bytes, string ContentType)> DownloadAsync(
        HttpClient client,
        HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);

        var path = new Uri((await ReadJsonAsync(response)).GetProperty("downloadUrl").GetString()!).AbsolutePath;

        using var download = await client.GetAsync(new Uri(path, UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, download.StatusCode);

        return (await download.Content.ReadAsByteArrayAsync(), download.Content.Headers.ContentType?.ToString()!);
    }

    private static async Task<JsonElement> ReadJsonAsync(HttpResponseMessage response) =>
        JsonDocument.Parse(await response.Content.ReadAsStringAsync()).RootElement.Clone();

    private static async Task<string> ReadCodeAsync(HttpResponseMessage response) =>
        (await ReadJsonAsync(response)).GetProperty("code").GetString()!;

    private static string Sha256(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes));
}

/// <summary>
/// §C.3: a deployment whose image cannot load the native PDF stack must not 500 — it answers the
/// documented 422, says so exactly once in the log, and keeps serving HTML documents.
/// </summary>
public sealed class V041PrintPdfUnavailableTests : IClassFixture<PdfUnavailableApiFactory>
{
    private const string _printPath = "/api/v1/merchant/orders/print-document";

    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly PdfUnavailableApiFactory _factory;

    public V041PrintPdfUnavailableTests(PdfUnavailableApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task PdfFormat_WhenTheNativeStackIsMissing_Is422AndLogsTheReasonOnce()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, telegramUserId: 9_300_001);
        var (orderId, _) = await _factory.SeedPrintableOrderAsync(merchant.TenantId, orderNumber: 8_001);

        PdfUnavailableApiFactory.Logs.Clear();

        for (var attempt = 0; attempt < 3; attempt++)
        {
            var response = await merchant.Client.PostAsJsonAsync(
                new Uri($"{_printPath}?format=pdf", UriKind.Relative),
                new { orderIds = new[] { orderId }, docType = "invoice", paperSize = "a4", lang = "fa" },
                _json);

            Assert.Equal(HttpStatusCode.UnprocessableEntity, response.StatusCode);

            var problem = JsonDocument.Parse(await response.Content.ReadAsStringAsync()).RootElement;
            Assert.Equal("print_pdf_unavailable", problem.GetProperty("code").GetString());

            // The native error text is diagnostics for the operator's log, not for the caller.
            Assert.DoesNotContain("libQuestPDF", problem.GetProperty("detail").GetString()!, StringComparison.Ordinal);
        }

        // HTML keeps working on the same deployment — the merchant can still print the invoice.
        var html = await merchant.Client.PostAsJsonAsync(
            new Uri(_printPath, UriKind.Relative),
            new { orderIds = new[] { orderId }, docType = "invoice", paperSize = "a4", lang = "fa" },
            _json);
        Assert.Equal(HttpStatusCode.Created, html.StatusCode);

        Assert.Equal(
            1,
            PdfUnavailableApiFactory.Logs.Count(line =>
                line.Contains("print_pdf_native_unavailable", StringComparison.Ordinal)));
    }
}
