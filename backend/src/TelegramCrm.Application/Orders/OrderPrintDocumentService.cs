using System.Globalization;
using System.Text;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Print;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Orders;

/// <summary>
/// Builds a printable document for a merchant's order selection (ADR-0015 §2.1, ADR-0022): validate, load
/// the tenant-scoped print payload, render HTML or PDF server-side, mint a capability URL.
/// </summary>
/// <remarks>
/// <para>
/// The client never supplies markup or a file name — it sends ids and three enum values, plus the
/// <c>format</c> selector. Every rejection carries one deterministic 422 <c>print_document_*</c> code
/// (appendix A.3), and a missing or foreign order id stays the existing <c>404 order_not_found</c>,
/// indistinguishable from the live preview.
/// </para>
/// <para>
/// Both formats come from <em>one</em> content model: the same payload, the same wording
/// (<see cref="PrintDocumentText"/>), the same eviction and expiry rules. The format only changes the
/// artefact, the file name (contract §C.2) and the content type. <c>format=html</c> — the default — is the
/// pre-v0.4.1 response, byte for byte.
/// </para>
/// </remarks>
public sealed partial class OrderPrintDocumentService
{
    /// <summary>Public path prefix of the capability URL; the GET handler is the only consumer.</summary>
    public const string DownloadPathPrefix = "/api/v1/public/print-downloads/";

    private static int _pdfUnavailableLogged;

    private readonly OrderPrintDataService _printData;
    private readonly IPrintDocumentStore _store;
    private readonly IOrderPrintDocumentPdfRenderer _pdfRenderer;
    private readonly ITenantContext _tenantContext;
    private readonly IClock _clock;
    private readonly ILogger<OrderPrintDocumentService> _logger;

    public OrderPrintDocumentService(
        OrderPrintDataService printData,
        IPrintDocumentStore store,
        IOrderPrintDocumentPdfRenderer pdfRenderer,
        ITenantContext tenantContext,
        IClock clock,
        ILogger<OrderPrintDocumentService> logger)
    {
        _printData = printData;
        _store = store;
        _pdfRenderer = pdfRenderer;
        _tenantContext = tenantContext;
        _clock = clock;
        _logger = logger;
    }

    /// <summary>
    /// Renders and stores the document, returning the absolute download URL, the server-chosen file name
    /// and the absolute expiry. Defaults to the HTML artefact (pre-v0.4.1 behaviour).
    /// </summary>
    /// <param name="request">Raw request body; validated here, never trusted.</param>
    /// <param name="publicBaseUrl">Absolute public origin (resolved by the API layer), never client-supplied.</param>
    /// <param name="cancellationToken">Request cancellation token.</param>
    /// <exception cref="DomainException">
    /// A <c>print_document_*</c> 422 code, or <c>404 order_not_found</c> for a missing/foreign id.
    /// </exception>
    public Task<PrintDocumentResult> CreateAsync(
        PrintDocumentRequest request,
        string publicBaseUrl,
        CancellationToken cancellationToken = default) =>
        CreateAsync(request, format: null, publicBaseUrl, cancellationToken);

    /// <summary>
    /// Renders and stores the document in <paramref name="format"/> (<c>html</c> or <c>pdf</c>), returning
    /// the absolute download URL, the server-chosen file name and the absolute expiry.
    /// </summary>
    /// <param name="request">Raw request body; validated here, never trusted.</param>
    /// <param name="format">Raw <c>?format=</c> query value; <c>null</c>/empty means <c>html</c>.</param>
    /// <param name="publicBaseUrl">Absolute public origin (resolved by the API layer), never client-supplied.</param>
    /// <param name="cancellationToken">Request cancellation token.</param>
    /// <exception cref="DomainException">
    /// A <c>print_document_*</c> 422 code (including <c>print_document_invalid_format</c> and
    /// <c>print_pdf_unavailable</c>), or <c>404 order_not_found</c> for a missing/foreign id.
    /// </exception>
    public async Task<PrintDocumentResult> CreateAsync(
        PrintDocumentRequest request,
        string? format,
        string publicBaseUrl,
        CancellationToken cancellationToken = default)
    {
        var normalized = PrintDocumentValidator.Validate(request);
        var normalizedFormat = PrintDocumentValidator.ValidateFormat(format);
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

        var payload = data with { Orders = printable };
        var isPdf = normalizedFormat == PrintDocumentOptions.FormatPdf;

        var bytes = isPdf
            ? RenderPdf(payload, normalized)
            : Encoding.UTF8.GetBytes(OrderPrintDocumentRenderer.Render(
                payload,
                normalized.DocType,
                normalized.PaperSize,
                normalized.Lang));

        if (bytes.Length > PrintDocumentOptions.MaxDocumentBytes)
        {
            throw new DomainException(
                "print_document_too_large",
                $"The rendered document is {bytes.Length} B, over the {PrintDocumentOptions.MaxDocumentBytes} B limit.");
        }

        var now = _clock.UtcNow;
        var fileName = isPdf
            ? BuildPdfFileName(normalized.DocType, printable)
            : BuildFileName(normalized.DocType, now, normalized.OrderIds[0]);

        var stored = _store.Add(
            tenantId,
            fileName,
            isPdf ? PrintDocumentOptions.ContentTypePdf : PrintDocumentOptions.ContentTypeHtml,
            bytes,
            now);

        LogRendered(normalizedFormat, normalized.DocType, normalized.PaperSize, normalized.Lang, printable.Count, bytes.Length);

        return new PrintDocumentResult(
            $"{publicBaseUrl}{DownloadPathPrefix}{stored.Token}",
            stored.FileName,
            stored.ExpiresAt);
    }

    /// <summary>
    /// Renders the PDF artefact, translating an unavailable native stack into the deterministic 422 code
    /// instead of a 500 (contract §C.3). The failure is logged once per process — every later request would
    /// repeat the same line and tell nobody anything new.
    /// </summary>
    private byte[] RenderPdf(OrderPrintDataDto payload, NormalizedPrintDocumentRequest normalized)
    {
        try
        {
            return _pdfRenderer.Render(payload, normalized.DocType, normalized.PaperSize, normalized.Lang);
        }
        catch (Exception exception) when (IsPdfStackUnavailable(exception))
        {
            if (Interlocked.Exchange(ref _pdfUnavailableLogged, 1) == 0)
            {
                LogPdfNativeUnavailable(exception);
            }

            throw new DomainException(
                "print_pdf_unavailable",
                "The PDF renderer is not available in this deployment.");
        }
    }

    private static bool IsPdfStackUnavailable(Exception exception) => exception switch
    {
        PrintFontUnavailableException => true,
        DllNotFoundException => true,
        EntryPointNotFoundException => true,
        BadImageFormatException => true,
        TypeInitializationException => true,
        _ => false,
    };

    /// <summary><c>{docType}-{yyyyMMdd-HHmmss}-{first8OfFirstOrderId}.html</c> — ASCII only, 1..120 chars.</summary>
    private static string BuildFileName(string docType, DateTimeOffset nowUtc, Guid firstOrderId)
    {
        var stamp = nowUtc.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture);
        var suffix = firstOrderId.ToString("N", CultureInfo.InvariantCulture)[..8];
        return $"{docType}-{stamp}-{suffix}.html";
    }

    /// <summary>
    /// <c>invoice-1009.pdf</c>, <c>label-1009.pdf</c>, <c>invoice-label-1009.pdf</c>, and
    /// <c>…-plus2.pdf</c> when the selection holds more than one order (contract §C.2). No timestamp and no
    /// id: the name a merchant sees is stable for a given selection, and it is what the file itself is named
    /// on disk.
    /// </summary>
    private static string BuildPdfFileName(string docType, List<PrintOrderDto> printable)
    {
        var prefix = docType switch
        {
            PrintDocumentOptions.DocTypeLabel => "label",
            PrintDocumentOptions.DocTypeBoth => "invoice-label",
            _ => "invoice",
        };

        var first = printable[0].OrderNumber.ToString(CultureInfo.InvariantCulture);
        var more = printable.Count > 1 ? $"-plus{printable.Count - 1}" : string.Empty;

        return $"{prefix}-{first}{more}.pdf";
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
        Message = "Rendered print document {Format} {DocType}/{PaperSize}/{Lang} for {OrderCount} orders ({Bytes} B).")]
    private partial void LogRendered(string format, string docType, string paperSize, string lang, int orderCount, int bytes);

    [LoggerMessage(
        EventId = 2201,
        Level = LogLevel.Warning,
        Message = "print_pdf_native_unavailable — the QuestPDF native stack could not be loaded; format=pdf answers 422 print_pdf_unavailable. Format=html is unaffected.")]
    private partial void LogPdfNativeUnavailable(Exception exception);
}
