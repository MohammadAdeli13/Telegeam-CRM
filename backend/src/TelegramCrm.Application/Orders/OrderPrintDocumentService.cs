using System.Globalization;
using System.Text;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Orders;

/// <summary>
/// Builds a printable document for a merchant's order selection (ADR-0015 §2.1): validate, load the
/// tenant-scoped print payload, render HTML server-side, mint a capability URL.
/// </summary>
/// <remarks>
/// The client never supplies markup or a file name — it sends ids and three enum values. Every rejection
/// carries one deterministic 422 <c>print_document_*</c> code (appendix A.3), and a missing or foreign
/// order id stays the existing <c>404 order_not_found</c>, indistinguishable from the live preview.
/// </remarks>
public sealed partial class OrderPrintDocumentService
{
    /// <summary>Public path prefix of the capability URL; the GET handler is the only consumer.</summary>
    public const string DownloadPathPrefix = "/api/v1/public/print-downloads/";

    private readonly OrderPrintDataService _printData;
    private readonly IPrintDocumentStore _store;
    private readonly ITenantContext _tenantContext;
    private readonly IClock _clock;
    private readonly ILogger<OrderPrintDocumentService> _logger;

    public OrderPrintDocumentService(
        OrderPrintDataService printData,
        IPrintDocumentStore store,
        ITenantContext tenantContext,
        IClock clock,
        ILogger<OrderPrintDocumentService> logger)
    {
        _printData = printData;
        _store = store;
        _tenantContext = tenantContext;
        _clock = clock;
        _logger = logger;
    }

    /// <summary>
    /// Renders and stores the document, returning the absolute download URL, the server-chosen file name
    /// and the absolute expiry.
    /// </summary>
    /// <param name="request">Raw request body; validated here, never trusted.</param>
    /// <param name="publicBaseUrl">Absolute public origin (resolved by the API layer), never client-supplied.</param>
    /// <param name="cancellationToken">Request cancellation token.</param>
    /// <exception cref="DomainException">
    /// A <c>print_document_*</c> 422 code, or <c>404 order_not_found</c> for a missing/foreign id.
    /// </exception>
    public async Task<PrintDocumentResult> CreateAsync(
        PrintDocumentRequest request,
        string publicBaseUrl,
        CancellationToken cancellationToken = default)
    {
        var normalized = PrintDocumentValidator.Validate(request);
        var tenantId = RequireTenantId();

        var data = await _printData
            .BuildAsync(new OrderPrintDataRequest(normalized.OrderIds), publicBaseUrl, cancellationToken)
            .ConfigureAwait(false);

        var printable = data.Orders.Where(order => IsRenderable(order, normalized.DocType)).ToList();
        if (printable.Count == 0)
        {
            throw new DomainException(
                "print_document_nothing_to_render",
                "The selected document type has nothing to print for these orders.");
        }

        var html = OrderPrintDocumentRenderer.Render(
            data with { Orders = printable },
            normalized.DocType,
            normalized.PaperSize,
            normalized.Lang);

        var bytes = Encoding.UTF8.GetBytes(html);
        if (bytes.Length > PrintDocumentOptions.MaxDocumentBytes)
        {
            throw new DomainException(
                "print_document_too_large",
                $"The rendered document is {bytes.Length} B, over the {PrintDocumentOptions.MaxDocumentBytes} B limit.");
        }

        var now = _clock.UtcNow;
        var fileName = BuildFileName(normalized.DocType, now, normalized.OrderIds[0]);
        var stored = _store.Add(tenantId, fileName, bytes, now);

        LogRendered(normalized.DocType, normalized.PaperSize, normalized.Lang, printable.Count, bytes.Length);

        return new PrintDocumentResult(
            $"{publicBaseUrl}{DownloadPathPrefix}{stored.Token}",
            stored.FileName,
            stored.ExpiresAt);
    }

    /// <summary><c>{docType}-{yyyyMMdd-HHmmss}-{first8OfFirstOrderId}.html</c> — ASCII only, 1..120 chars.</summary>
    private static string BuildFileName(string docType, DateTimeOffset nowUtc, Guid firstOrderId)
    {
        var stamp = nowUtc.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture);
        var suffix = firstOrderId.ToString("N", CultureInfo.InvariantCulture)[..8];
        return $"{docType}-{stamp}-{suffix}.html";
    }

    /// <summary>
    /// True when the order contributes at least one row to the selected document type: an invoice needs
    /// line items, a shipping label needs somebody to deliver to.
    /// </summary>
    private static bool IsRenderable(PrintOrderDto order, string docType)
    {
        var hasInvoiceRows = order.Items.Count > 0;
        var hasLabelRows = !string.IsNullOrWhiteSpace(order.RecipientName)
            || !string.IsNullOrWhiteSpace(order.CustomerName)
            || !string.IsNullOrWhiteSpace(order.RecipientPhone)
            || !string.IsNullOrWhiteSpace(order.ShippingAddress)
            || !string.IsNullOrWhiteSpace(order.TrackingCode);

        return docType switch
        {
            PrintDocumentOptions.DocTypeLabel => hasLabelRows,
            PrintDocumentOptions.DocTypeBoth => hasInvoiceRows || hasLabelRows,
            _ => hasInvoiceRows,
        };
    }

    private Guid RequireTenantId() =>
        _tenantContext.TenantId is { } id && id != Guid.Empty
            ? id
            : throw new InvalidOperationException("OrderPrintDocumentService ran without a resolved tenant.");

    [LoggerMessage(
        EventId = 2200,
        Level = LogLevel.Information,
        Message = "Rendered print document {DocType}/{PaperSize}/{Lang} for {OrderCount} orders ({Bytes} B).")]
    private partial void LogRendered(string docType, string paperSize, string lang, int orderCount, int bytes);
}
