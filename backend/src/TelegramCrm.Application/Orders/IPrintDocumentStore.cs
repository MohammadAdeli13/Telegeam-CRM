namespace TelegramCrm.Application.Orders;

/// <summary>
/// A rendered print document that lives only as long as its capability URL (ADR-0015 §2.2).
/// </summary>
/// <param name="Token">Minted capability token (43 base64url chars) — the caller's only handle.</param>
/// <param name="FileName">Server-generated ASCII file name used for <c>Content-Disposition</c>.</param>
/// <param name="ContentType">Either <see cref="PrintDocumentOptions.ContentTypeHtml"/> or <see cref="PrintDocumentOptions.ContentTypePdf"/>; it decides the response headers, never the request.</param>
/// <param name="Content">Standalone document bytes, capped at <see cref="PrintDocumentOptions.MaxDocumentBytes"/>.</param>
/// <param name="ExpiresAt">Absolute expiry of the capability (never sliding).</param>
public sealed record StoredPrintDocument(
    string Token,
    string FileName,
    string ContentType,
    byte[] Content,
    DateTimeOffset ExpiresAt)
{
    /// <summary>True when the stored artefact is the HTML document (it — and only it — carries a CSP).</summary>
    public bool IsHtml => string.Equals(ContentType, PrintDocumentOptions.ContentTypeHtml, StringComparison.Ordinal);
}

/// <summary>
/// The capability-URL store for server-rendered print documents (ADR-0015 §2.2). The endpoint never
/// reasons about cache keys: it hands over bytes and receives a token, or hands over a token and
/// receives bytes until they expire.
/// </summary>
/// <remarks>
/// Implementations must be safe for concurrent use (a singleton) and must cap memory per tenant and
/// globally, evicting the oldest entry instead of failing — the merchant already has the newest link.
/// </remarks>
public interface IPrintDocumentStore
{
    /// <summary>
    /// Stores an immutable copy of <paramref name="content"/> for the calling tenant and returns the
    /// minted capability. A sixth live document for the same tenant evicts that tenant's oldest.
    /// </summary>
    StoredPrintDocument Add(
        Guid tenantId,
        string fileName,
        string contentType,
        ReadOnlySpan<byte> content,
        DateTimeOffset nowUtc);

    /// <summary>
    /// Consumes the live document for <paramref name="token"/> and returns it, or <c>null</c> when the
    /// token is missing, expired or already spent. A capability URL is single-use (v0.4.1-contract §C.5):
    /// the first successful download removes the entry, so a leaked URL cannot be replayed.
    /// </summary>
    StoredPrintDocument? Take(string token);
}

/// <summary>
/// Shape rules of a capability token (appendix A.2): exactly 43 base64url characters. The check is
/// allocation-free and runs <em>before</em> any cache probe, so a malformed token is a 404 that never
/// touches the store (no oracle, no work).
/// </summary>
public static class PrintDocumentToken
{
    public const int Length = 43;

    public static bool IsWellFormed(string? token)
    {
        if (token is null || token.Length != Length)
        {
            return false;
        }

        foreach (var c in token)
        {
            var allowed = (c >= 'A' && c <= 'Z')
                || (c >= 'a' && c <= 'z')
                || (c >= '0' && c <= '9')
                || c == '-'
                || c == '_';

            if (!allowed)
            {
                return false;
            }
        }

        return true;
    }
}
