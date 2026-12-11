using System.Text;
using TelegramCrm.Application.Orders;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.UnitTests.Orders;

/// <summary>
/// Locks the server-rendered print document (v0.3.5-a §B3, ADR-0015 §2.1).
/// </summary>
/// <remarks>
/// The golden fixture is committed so an accidental layout change — or a silent switch to
/// <c>HtmlEncoder</c>-style entity escaping, or the loss of <c>bdi</c> isolation — fails CI instead of
/// reaching a merchant's printer. Regenerate deliberately with <c>UPDATE_GOLDEN=1</c> and review the diff.
/// </remarks>
public sealed class OrderPrintDocumentRendererTests
{
    private static readonly Guid _firstOrderId = Guid.Parse("0f8fad5b-d9cb-469f-a165-70867728950e");

    [Fact]
    public void Golden_PersianA4Invoice_MatchesCommittedFixture()
    {
        var html = OrderPrintDocumentRenderer.Render(
            SampleData(),
            PrintDocumentOptions.DocTypeInvoice,
            PrintDocumentOptions.PaperA4,
            PrintDocumentOptions.LangFa);

        Assert.Equal(ReadGolden("order-print-document.invoice-a4-fa.html"), html);
    }

    [Fact]
    public void Render_EscapesMerchantAuthoredText()
    {
        var html = OrderPrintDocumentRenderer.Render(
            SampleData(),
            PrintDocumentOptions.DocTypeInvoice,
            PrintDocumentOptions.PaperA4,
            PrintDocumentOptions.LangFa);

        Assert.DoesNotContain("<script>", html, StringComparison.Ordinal);
        Assert.Contains("&lt;script&gt;alert(1)&lt;/script&gt;", html, StringComparison.Ordinal);
        Assert.Contains("&amp; Sons", html, StringComparison.Ordinal);
    }

    [Fact]
    public void Render_ThermalLabel_UsesThermalPageAndNoInvoiceTable()
    {
        var html = OrderPrintDocumentRenderer.Render(
            SampleData(),
            PrintDocumentOptions.DocTypeLabel,
            PrintDocumentOptions.PaperThermal,
            PrintDocumentOptions.LangEn);

        Assert.Contains("@page { size: 80mm auto; margin: 0; }", html, StringComparison.Ordinal);
        Assert.Contains("Shipping label", html, StringComparison.Ordinal);
        Assert.DoesNotContain("class=\"items\"", html, StringComparison.Ordinal);
        Assert.Contains("class=\"print-bar\"", html, StringComparison.Ordinal);
        Assert.Contains("@media print", html, StringComparison.Ordinal);
    }

    [Fact]
    public void Render_EnglishInvoice_IsLtrWithIsolatedMoneyAndLatinDigits()
    {
        var html = OrderPrintDocumentRenderer.Render(
            SampleData(),
            PrintDocumentOptions.DocTypeBoth,
            PrintDocumentOptions.PaperA4,
            PrintDocumentOptions.LangEn);

        Assert.Contains("dir=\"ltr\"", html, StringComparison.Ordinal);
        Assert.Contains("<bdi>1,250,000 IRR</bdi>", html, StringComparison.Ordinal);
        Assert.DoesNotContain("۱٬۲۵۰٬۰۰۰", html, StringComparison.Ordinal);
        Assert.Contains("11 Dec 2026", html, StringComparison.Ordinal);
        Assert.Contains("Sales invoice", html, StringComparison.Ordinal);
        Assert.Contains("Shipping label", html, StringComparison.Ordinal);
    }

    [Fact]
    public void Render_IsDeterministic()
    {
        var first = OrderPrintDocumentRenderer.Render(SampleData(), "invoice", "a4", "fa");
        var second = OrderPrintDocumentRenderer.Render(SampleData(), "invoice", "a4", "fa");

        Assert.Equal(first, second, StringComparer.Ordinal);
    }

    [Fact]
    public void Validate_RejectsEachAxisWithItsOwnCode()
    {
        Assert.Equal(
            "print_document_orders_required",
            CodeOf(() => PrintDocumentValidator.Validate(new PrintDocumentRequest())));

        Assert.Equal(
            "print_document_too_many_orders",
            CodeOf(() => PrintDocumentValidator.Validate(new PrintDocumentRequest(
                Enumerable.Range(0, PrintDocumentOptions.MaxOrderIds + 1).Select(_ => Guid.NewGuid()).ToArray(),
                "invoice",
                "a4",
                "fa"))));

        Assert.Equal(
            "print_document_doc_type_invalid",
            CodeOf(() => PrintDocumentValidator.Validate(new PrintDocumentRequest([_firstOrderId], "pdf", "a4", "fa"))));

        Assert.Equal(
            "print_document_paper_size_invalid",
            CodeOf(() => PrintDocumentValidator.Validate(new PrintDocumentRequest([_firstOrderId], "invoice", "a5", "fa"))));

        Assert.Equal(
            "print_document_lang_invalid",
            CodeOf(() => PrintDocumentValidator.Validate(new PrintDocumentRequest([_firstOrderId], "invoice", "a4", "ar"))));
    }

    [Fact]
    public void Validate_NormalisesCaseAndWhitespace_AndDeduplicatesIds()
    {
        var normalized = PrintDocumentValidator.Validate(new PrintDocumentRequest(
            [_firstOrderId, _firstOrderId],
            " Invoice ",
            " A4",
            "FA"));

        Assert.Single(normalized.OrderIds);
        Assert.Equal("invoice", normalized.DocType);
        Assert.Equal("a4", normalized.PaperSize);
        Assert.Equal("fa", normalized.Lang);
    }

    private static string CodeOf(Action action)
    {
        var exception = Assert.Throws<DomainException>(action);
        return exception.Code;
    }

    private static string ReadGolden(string fileName)
    {
        var html = OrderPrintDocumentRenderer.Render(
            SampleData(),
            PrintDocumentOptions.DocTypeInvoice,
            PrintDocumentOptions.PaperA4,
            PrintDocumentOptions.LangFa);

        if (Environment.GetEnvironmentVariable("UPDATE_GOLDEN") == "1")
        {
            var sourcePath = Path.Combine(SourceFixturesDirectory(), fileName);
            Directory.CreateDirectory(Path.GetDirectoryName(sourcePath)!);
            File.WriteAllText(sourcePath, html, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
            return html;
        }

        var path = Path.Combine(AppContext.BaseDirectory, "Orders", "Fixtures", fileName);
        Assert.True(File.Exists(path), $"Golden fixture missing: {path}");
        return File.ReadAllText(path, Encoding.UTF8);
    }

    /// <summary>Walks up from <c>bin/Release/net10.0</c> to the test project so updates land in git, not in the build output.</summary>
    private static string SourceFixturesDirectory()
    {
        for (var directory = new DirectoryInfo(AppContext.BaseDirectory); directory is not null; directory = directory.Parent)
        {
            if (File.Exists(Path.Combine(directory.FullName, "TelegramCrm.UnitTests.csproj")))
            {
                return Path.Combine(directory.FullName, "Orders", "Fixtures");
            }
        }

        return Path.Combine(AppContext.BaseDirectory, "Orders", "Fixtures");
    }

    /// <summary>Fixed ids, fixed instant, adversarial text — the same input every run.</summary>
    private static OrderPrintDataDto SampleData() =>
        new(
            new PrintShopDto(
                "فروشگاه نمونه & Sons",
                "https://cdn.example.com/logo.png",
                "۰۲۱۱۲۳۴۵۶۷۸",
                "تهران، خیابان ولیعصر، پلاک ۱۲"),
            [
                new PrintOrderDto(
                    _firstOrderId,
                    1001,
                    new DateTimeOffset(2026, 12, 11, 10, 30, 0, TimeSpan.Zero),
                    "Confirmed",
                    "CardToCard",
                    "Paid",
                    "سارا احمدی",
                    "سارا احمدی",
                    "۰۹۱۲۳۴۵۶۷۸۹",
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
                    50_000m,
                    1_200_000m,
                    "IRR",
                    "<script>alert(1)</script>",
                    [
                        new PrintOrderItemDto("کتانی ورزشی <b>مدل ۲۰۲۶</b>", 2, 500_000m, 1_000_000m),
                        new PrintOrderItemDto("جوراب ورزشی", 5, 50_000m, 250_000m),
                    ]),
            ]);
}
