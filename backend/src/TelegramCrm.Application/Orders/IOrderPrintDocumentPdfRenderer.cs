namespace TelegramCrm.Application.Orders;

/// <summary>
/// The PDF half of the print-document pipeline (ADR-0022 §2). It is an interface so that a process whose
/// native PDF stack is unavailable — or a test that injects the failure — can be answered with
/// <c>422 print_pdf_unavailable</c> instead of a 500 (v0.4.1-contract §C.8.8).
/// </summary>
public interface IOrderPrintDocumentPdfRenderer
{
    /// <summary>
    /// Renders <paramref name="data"/> as PDF bytes. Arguments are already validated and normalised by
    /// <see cref="PrintDocumentValidator"/>.
    /// </summary>
    /// <exception cref="Print.PrintFontUnavailableException">The native PDF stack is not loadable.</exception>
    byte[] Render(OrderPrintDataDto data, string docType, string paperSize, string lang);
}
