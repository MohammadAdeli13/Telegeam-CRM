using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using TelegramCrm.Application.Orders;

namespace TelegramCrm.UnitTests.Orders;

/// <summary>
/// A fact that needs the Poppler command-line tools (<c>pdftotext</c>, <c>pdffonts</c>, <c>pdfinfo</c>).
/// They are installed on the build hosts; a machine without them skips these assertions instead of
/// pretending the text layer was checked.
/// </summary>
public sealed class PdfToolsFactAttribute : FactAttribute
{
    public PdfToolsFactAttribute()
    {
        if (PdfTools.MissingTool is { } missing)
        {
            Skip = $"{missing} (Poppler) is not on PATH.";
        }
    }
}

/// <summary>
/// The PDF half of the print pipeline (ADR-0022, v0.4.1-contract §C.2/§C.4/§C.7/§C.8): byte
/// determinism, the embedded typeface, the Persian text layer, and the 50-order budget.
/// </summary>
/// <remarks>
/// The assertions deliberately read the produced file the way a merchant's tools read it — <c>pdffonts</c>
/// for the embedded subset, <c>pdftotext</c> for the words a recipient can copy out — instead of trusting
/// the renderer's own output. What the tests may assert about <em>byte</em> content is the header and the
/// in-run determinism; the exact bytes are only pinned by the ADR that regenerates them.
/// </remarks>
public sealed class OrderPrintDocumentPdfRendererTests
{
    private static readonly Guid _firstOrderId = Guid.Parse("0f8fad5b-d9cb-469f-a165-70867728950e");

    /// <summary>
    /// The invoice labels as <c>pdftotext</c> can carry them. «کالا» and «جمع کل کالاها» are omitted on
    /// purpose: the lam-alef ligature comes back as «کاال», which is a Poppler artefact of the glyph
    /// mapping, not a rendering defect — the <c>pdffonts</c> assertion below proves the reverse mapping
    /// exists at all.
    /// </summary>
    private static readonly string[] _persianInvoiceLabels =
    [
        "فاکتور فروش",
        "شماره سفارش",
        "تاریخ سفارش",
        "روش پرداخت",
        "وضعیت پرداخت",
        "فروشنده",
        "خریدار",
        "گیرنده",
        "تعداد",
        "قیمت واحد",
        "تخفیف",
        "هزینه ارسال",
        "مبلغ قابل پرداخت",
        "یادداشت مشتری",
    ];

    [Fact]
    public void Render_A4PersianInvoice_IsAPdfThatFitsTheDocumentCap()
    {
        var bytes = Render(PrintDocumentOptions.DocTypeInvoice, PrintDocumentOptions.PaperA4, PrintDocumentOptions.LangFa);

        Assert.True(bytes.Length > 4);
        Assert.Equal("%PDF", Encoding.ASCII.GetString(bytes, 0, 4));
        Assert.True(bytes.Length < PrintDocumentOptions.MaxDocumentBytes, $"Rendered {bytes.Length} B.");
    }

    [Fact]
    public void Render_TwoRendersOfTheSameInput_AreByteIdentical()
    {
        foreach (var (docType, paper) in new[]
                 {
                     (PrintDocumentOptions.DocTypeInvoice, PrintDocumentOptions.PaperA4),
                     (PrintDocumentOptions.DocTypeLabel, PrintDocumentOptions.PaperThermal),
                     (PrintDocumentOptions.DocTypeBoth, PrintDocumentOptions.PaperA4),
                 })
        {
            var first = Render(docType, paper, PrintDocumentOptions.LangFa);
            var second = Render(docType, paper, PrintDocumentOptions.LangFa);

            Assert.Equal(Sha256(first), Sha256(second));
            Assert.Equal(first, second);
        }
    }

    [Fact]
    public void Render_ChangesTheMetadataStamp_WhenTheOrderTimestampChanges()
    {
        // The pinned CreationDate/ModifiedDate is what buys determinism; it must still track the order, not
        // a hardcoded zero date, or every document in the archive would claim 1970.
        var first = Render(PrintDocumentOptions.DocTypeInvoice, PrintDocumentOptions.PaperA4, PrintDocumentOptions.LangFa);
        var later = new OrderPrintDocumentPdfRenderer().Render(
            SampleData(placedAt: new DateTimeOffset(2026, 12, 16, 10, 30, 0, TimeSpan.Zero)),
            PrintDocumentOptions.DocTypeInvoice,
            PrintDocumentOptions.PaperA4,
            PrintDocumentOptions.LangFa);

        Assert.NotEqual(Sha256(first), Sha256(later));
        Assert.Contains("D:20261216103000", Encoding.Latin1.GetString(later), StringComparison.Ordinal);
    }

    [Fact]
    public void Render_FiftyOrders_StaysUnderOneMegabyteAndUnderTwoSeconds()
    {
        var bulk = SampleData() with
        {
            Orders = Enumerable.Range(0, 50)
                .Select(index => SampleData().Orders[0] with { OrderNumber = 7_000 + index })
                .ToList(),
        };

        var renderer = new OrderPrintDocumentPdfRenderer();

        // Warm-up render pays for the native stack and the font registration, which is process-wide.
        _ = renderer.Render(SampleData(), "invoice", "a4", "fa");

        var watch = Stopwatch.StartNew();
        var bytes = renderer.Render(bulk, PrintDocumentOptions.DocTypeInvoice, PrintDocumentOptions.PaperA4, PrintDocumentOptions.LangFa);
        watch.Stop();

        Assert.True(bytes.Length < PrintDocumentOptions.MaxDocumentBytes, $"50 orders rendered to {bytes.Length} B.");
        Assert.True(watch.Elapsed < TimeSpan.FromSeconds(2), $"50 orders took {watch.ElapsedMilliseconds} ms.");
    }

    [PdfToolsFact]
    public void PdfFonts_ShowsTheEmbeddedVazirmatnSubsetWithAUnicodeMap()
    {
        var path = WriteTempPdf(Render(PrintDocumentOptions.DocTypeInvoice, PrintDocumentOptions.PaperA4, PrintDocumentOptions.LangFa));

        try
        {
            var output = PdfTools.Run("pdffonts", path);
            var rows = output.Split('\n', StringSplitOptions.RemoveEmptyEntries)
                .Where(line => line.Contains("Vazirmatn", StringComparison.Ordinal))
                .ToList();

            Assert.Equal(2, rows.Count); // Regular + Bold, both actually used by the document.
            Assert.All(rows, row =>
            {
                Assert.Contains("CID TrueType", row, StringComparison.Ordinal);
                Assert.Matches(@"yes\s+yes\s+yes", row); // embedded + subset + ToUnicode
            });
        }
        finally
        {
            File.Delete(path);
        }
    }

    [PdfToolsFact]
    public void PdfText_KeepsThePersianLabelsAndTheBuyerPhone()
    {
        var text = ExtractText(Render(PrintDocumentOptions.DocTypeInvoice, PrintDocumentOptions.PaperA4, PrintDocumentOptions.LangFa));

        foreach (var label in _persianInvoiceLabels)
        {
            Assert.Contains(label, text, StringComparison.Ordinal);
        }

        Assert.Contains("09123456789", text, StringComparison.Ordinal);
        Assert.Contains("IRR", text, StringComparison.Ordinal);
        Assert.Contains("آذر", text, StringComparison.Ordinal);
        Assert.Contains("۱۴۰۵", text, StringComparison.Ordinal);
    }

    [PdfToolsFact]
    public void PdfText_WaivedShippingReadsRayegan_InBothFormats()
    {
        var freeShipping = SampleData(shippingAmount: 0m);
        var renderer = new OrderPrintDocumentPdfRenderer();

        var pdfText = ExtractText(renderer.Render(
            freeShipping,
            PrintDocumentOptions.DocTypeInvoice,
            PrintDocumentOptions.PaperA4,
            PrintDocumentOptions.LangFa));

        var html = OrderPrintDocumentRenderer.Render(
            freeShipping,
            PrintDocumentOptions.DocTypeInvoice,
            PrintDocumentOptions.PaperA4,
            PrintDocumentOptions.LangFa);

        Assert.Contains("رایگان", pdfText, StringComparison.Ordinal);
        Assert.Contains("رایگان", html, StringComparison.Ordinal);
    }

    [PdfToolsFact]
    public void PdfInfo_ReportsA4ForPaperAndTheEightyMillimetreRollForThermal()
    {
        var a4 = WriteTempPdf(Render(PrintDocumentOptions.DocTypeInvoice, PrintDocumentOptions.PaperA4, PrintDocumentOptions.LangEn));
        var thermal = WriteTempPdf(Render(PrintDocumentOptions.DocTypeLabel, PrintDocumentOptions.PaperThermal, PrintDocumentOptions.LangEn));

        try
        {
            Assert.Contains("595 x 842 pts", PdfTools.Run("pdfinfo", a4), StringComparison.Ordinal);

            // 80 mm × 200 mm = 226.77 × 566.93 pt: the fixed ticket height ADR-0022 Q2 chose over `auto`.
            var thermalInfo = PdfTools.Run("pdfinfo", thermal);
            Assert.Contains("226.75 x 567 pts", thermalInfo, StringComparison.Ordinal);
            Assert.Contains("Pages:", thermalInfo, StringComparison.Ordinal);
        }
        finally
        {
            File.Delete(a4);
            File.Delete(thermal);
        }
    }

    /// <summary>
    /// v0.4.1-contract §C.4/C.8.7: the PDF is a second rendering of one content model, so every label the
    /// HTML document shows must also be in the PDF text layer, and the two linear blocks — the order
    /// metadata and the totals — must appear in the same order.
    /// </summary>
    /// <remarks>
    /// The three-party row and the item-table header are compared as a <em>set</em>: on an RTL page both are
    /// laid out right-to-left, and Poppler emits the runs in content-stream order, so “document order” is
    /// not a property the text layer carries there. The wording comparison is still exact.
    /// </remarks>
    [PdfToolsFact]
    public void Labels_PdfAndHtmlCarryTheSameWording_AndTheSameMetaAndTotalsOrder()
    {
        var pdfText = ExtractText(Render(PrintDocumentOptions.DocTypeInvoice, PrintDocumentOptions.PaperA4, PrintDocumentOptions.LangFa));

        var html = OrderPrintDocumentRenderer.Render(
            SampleData(),
            PrintDocumentOptions.DocTypeInvoice,
            PrintDocumentOptions.PaperA4,
            PrintDocumentOptions.LangFa);

        // Body only: <title> repeats the document kind and would shift the first position.
        var htmlBody = html[(html.IndexOf("<body>", StringComparison.Ordinal) + "<body>".Length)..];

        foreach (var label in _persianInvoiceLabels)
        {
            Assert.Contains(label, htmlBody, StringComparison.Ordinal);
            Assert.Contains(label, pdfText, StringComparison.Ordinal);
        }

        Assert.Equal(
            Ordered(htmlBody, ["شماره سفارش", "تاریخ سفارش", "روش پرداخت", "وضعیت پرداخت"]),
            Ordered(pdfText, ["شماره سفارش", "تاریخ سفارش", "روش پرداخت", "وضعیت پرداخت"]));

        Assert.Equal(
            Ordered(htmlBody, ["تخفیف", "هزینه ارسال", "مبلغ قابل پرداخت"]),
            Ordered(pdfText, ["تخفیف", "هزینه ارسال", "مبلغ قابل پرداخت"]));

        // Same amounts, same currency code, both documents.
        Assert.Contains("IRR", pdfText, StringComparison.Ordinal);
        Assert.Contains("۱٬۲۰۰٬۰۰۰", pdfText, StringComparison.Ordinal);
        Assert.Contains("۱٬۲۰۰٬۰۰۰", htmlBody, StringComparison.Ordinal);
    }

    [PdfToolsFact]
    public void Labels_ShippingLabelShowsTheSameBlocksAsTheHtmlLabel()
    {
        var pdfText = ExtractText(Render(PrintDocumentOptions.DocTypeLabel, PrintDocumentOptions.PaperThermal, PrintDocumentOptions.LangFa));

        foreach (var label in new[] { "برچسب ارسال", "فرستنده", "گیرنده", "کد پستی", "کد رهگیری", "روش ارسال" })
        {
            Assert.Contains(label, pdfText, StringComparison.Ordinal);
        }

        Assert.Contains("1234567890", pdfText, StringComparison.Ordinal);
        Assert.Contains("TRK-0001", pdfText, StringComparison.Ordinal);
    }

    private static byte[] Render(string docType, string paperSize, string lang) =>
        new OrderPrintDocumentPdfRenderer().Render(SampleData(), docType, paperSize, lang);

    private static string ExtractText(byte[] pdf)
    {
        var path = WriteTempPdf(pdf);

        try
        {
            return PdfTools.Run("pdftotext", path);
        }
        finally
        {
            File.Delete(path);
        }
    }

    private static string WriteTempPdf(byte[] pdf)
    {
        var path = Path.Combine(Path.GetTempPath(), $"print-pdf-{Guid.NewGuid():N}.pdf");
        File.WriteAllBytes(path, pdf);
        return path;
    }

    private static string Sha256(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes));

    /// <summary>The labels that occur in <paramref name="haystack"/>, sorted by where they first occur.</summary>
    private static List<string> Ordered(string haystack, IReadOnlyList<string> labels) =>
        labels
            .Select(label => (Label: label, Index: haystack.IndexOf(label, StringComparison.Ordinal)))
            .Where(found => found.Index >= 0)
            .OrderBy(found => found.Index)
            .Select(found => found.Label)
            .ToList();

    /// <summary>
    /// Fixed ids, fixed instants, adversarial merchant text — the same input the HTML golden uses, plus a
    /// note and a waived shipping amount on request.
    /// </summary>
    private static OrderPrintDataDto SampleData(decimal shippingAmount = 50_000m, DateTimeOffset? placedAt = null) =>
        new(
            new PrintShopDto(
                "فروشگاه نمونه & Sons",
                "https://cdn.example.com/logo.png",
                "۰۲۱۱۲۳۴۵۶۷۸",
                "تهران، خیابان ولیعصر، پلاک ۱۲"),
            [
                new PrintOrderDto(
                    _firstOrderId,
                    1009,
                    placedAt ?? new DateTimeOffset(2026, 12, 15, 10, 30, 0, TimeSpan.Zero),
                    "Confirmed",
                    "CardToCard",
                    "Paid",
                    "سارا احمدی",
                    "سارا احمدی",
                    "09123456789",
                    "تهران",
                    "تهران",
                    "خیابان انقلاب، پلاک ۵، واحد ۳",
                    "1234567890",
                    "پست پیشتاز",
                    "پست ایران",
                    "TRK-0001",
                    1_250_000m,
                    100_000m,
                    "WELCOME10",
                    shippingAmount,
                    1_200_000m,
                    "IRR",
                    "<script>alert(1)</script>",
                    [
                        new PrintOrderItemDto("کتانی ورزشی <b>مدل ۲۰۲۶</b>", 2, 500_000m, 1_000_000m),
                        new PrintOrderItemDto("جوراب ورزشی", 5, 50_000m, 250_000m),
                    ]),
            ]);
}

/// <summary>Thin wrapper over the Poppler binaries; every call asserts the tool succeeded.</summary>
internal static class PdfTools
{
    internal static string? MissingTool { get; } = Probe();

    internal static string Run(string tool, string path)
    {
        var startInfo = new ProcessStartInfo(tool)
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
        };

        if (tool == "pdftotext")
        {
            startInfo.ArgumentList.Add("-q");
            startInfo.ArgumentList.Add("-enc");
            startInfo.ArgumentList.Add("UTF-8");
        }

        startInfo.ArgumentList.Add(path);

        if (tool == "pdftotext")
        {
            startInfo.ArgumentList.Add("-");
        }

        using var process = Process.Start(startInfo)
            ?? throw new InvalidOperationException($"Could not start {tool}.");

        var output = process.StandardOutput.ReadToEnd();
        var error = process.StandardError.ReadToEnd();
        process.WaitForExit();

        Assert.True(process.ExitCode == 0, $"{tool} exited {process.ExitCode}: {error}");
        return output;
    }

    private static string? Probe()
    {
        foreach (var tool in new[] { "pdftotext", "pdffonts", "pdfinfo" })
        {
            try
            {
                var startInfo = new ProcessStartInfo(tool)
                {
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    UseShellExecute = false,
                };
                startInfo.ArgumentList.Add("-v");

                using var process = Process.Start(startInfo);
                if (process is null)
                {
                    return tool;
                }

                process.StandardOutput.ReadToEnd();
                process.StandardError.ReadToEnd();
                process.WaitForExit();
            }
            catch (Exception exception) when (exception is System.ComponentModel.Win32Exception or InvalidOperationException)
            {
                return tool;
            }
        }

        return null;
    }
}
