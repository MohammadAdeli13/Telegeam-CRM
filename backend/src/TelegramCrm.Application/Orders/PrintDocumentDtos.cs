namespace TelegramCrm.Application.Orders;

/// <summary>
/// Request body of <c>POST /api/v1/merchant/orders/print-document</c> (ADR-0015 §2.1, appendix A.1).
/// </summary>
/// <remarks>
/// The client sends ids and options only — never markup. The document is rendered server-side from
/// <see cref="OrderPrintDataService"/> output, so the capability URL never hosts caller-supplied HTML.
/// Every member is nullable so that a missing field produces the deterministic
/// <c>print_document_*</c> 422 code instead of a framework model-binding 400.
/// </remarks>
/// <param name="OrderIds">1..50 order ids; duplicates are printed once, in first-seen order.</param>
/// <param name="DocType">One of <see cref="PrintDocumentOptions.DocTypeInvoice"/>, <see cref="PrintDocumentOptions.DocTypeLabel"/>, <see cref="PrintDocumentOptions.DocTypeBoth"/>.</param>
/// <param name="PaperSize">One of <see cref="PrintDocumentOptions.PaperA4"/>, <see cref="PrintDocumentOptions.PaperThermal"/>.</param>
/// <param name="Lang">One of <see cref="PrintDocumentOptions.LangFa"/>, <see cref="PrintDocumentOptions.LangEn"/>.</param>
public sealed record PrintDocumentRequest(
    IReadOnlyList<Guid>? OrderIds = null,
    string? DocType = null,
    string? PaperSize = null,
    string? Lang = null);

/// <summary>
/// Response body of <c>POST /api/v1/merchant/orders/print-document</c> (<c>201 Created</c>).
/// </summary>
/// <param name="DownloadUrl">Absolute capability URL, built server-side; unguessable and short-lived.</param>
/// <param name="FileName">Server-generated file name, ASCII only, 1..120 chars.</param>
/// <param name="ExpiresAt">Absolute expiry of <paramref name="DownloadUrl"/> (five minutes after creation).</param>
public sealed record PrintDocumentResult(
    string DownloadUrl,
    string FileName,
    DateTimeOffset ExpiresAt);

/// <summary>Wire values accepted by <see cref="PrintDocumentRequest"/> (appendix A.1) and the v0.4.1 additions.</summary>
public static class PrintDocumentOptions
{
    public const string DocTypeInvoice = "invoice";
    public const string DocTypeLabel = "label";
    public const string DocTypeBoth = "both";

    public const string PaperA4 = "a4";
    public const string PaperThermal = "thermal";

    public const string LangFa = "fa";
    public const string LangEn = "en";

    /// <summary>
    /// <c>?format=</c> selectors (v0.4.1-contract §C.3). <c>html</c> is the pre-v0.4.1 behaviour and stays
    /// byte-for-byte identical; any value outside this pair — including the wrong case — is
    /// <c>422 print_document_invalid_format</c>, deliberately <em>not</em> coerced: the format picks how a
    /// legally meaningful document is delivered, so the client has to say what it means.
    /// </summary>
    public const string FormatHtml = "html";

    /// <summary>Second artefact of the same document (ADR-0022): same content, PDF rendering.</summary>
    public const string FormatPdf = "pdf";

    /// <summary>The one content type an HTML document is served with (ADR-0015 appendix A.2).</summary>
    public const string ContentTypeHtml = "text/html; charset=utf-8";

    /// <summary>The one content type a PDF document is served with.</summary>
    public const string ContentTypePdf = "application/pdf";

    /// <summary>Upper bound of distinct order ids per request (appendix A.1).</summary>
    public const int MaxOrderIds = 50;

    /// <summary>Hard cap of one rendered document: 1,048,576 B → <c>422 print_document_too_large</c>.</summary>
    public const int MaxDocumentBytes = 1_048_576;
}
