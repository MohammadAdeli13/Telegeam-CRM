using System.IO.Compression;
using System.Text;
using TelegramCrm.Application.Orders.TrackingImport;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.UnitTests.Orders.TrackingImport;

/// <summary>
/// v0.4.0-contract §2.5 — the tracking-file parser: delimiter sniffing, BOM, quoted cells, optional English or
/// Persian header, <c>1001.0</c> order numbers, and XLSX read straight out of the OPC package (shared strings,
/// inline strings, numeric cells) with no spreadsheet dependency.
/// </summary>
public sealed class V040TrackingFileParserTests
{
    [Fact]
    public void Csv_WithoutHeader_UsesThePositionalOrderTrackingCarrierLayout()
    {
        var parsed = TrackingFileParser.Parse(Csv("1001,TRK-1001,Post\n1002,TRK-1002,Mahex\n"));

        Assert.False(parsed.HadHeader);
        Assert.Equal(2, parsed.Rows.Count);
        Assert.Equal(new RawTrackingRow(1, "1001", "TRK-1001", "Post"), parsed.Rows[0]);
        Assert.Equal(new RawTrackingRow(2, "1002", "TRK-1002", "Mahex"), parsed.Rows[1]);
    }

    [Fact]
    public void Csv_WithPersianHeader_IsDetectedAndReordersColumns()
    {
        var parsed = TrackingFileParser.Parse(
            Csv("کد رهگیری;شماره سفارش\nTRK-7;1007\n"));

        Assert.True(parsed.HadHeader);
        var row = Assert.Single(parsed.Rows);
        Assert.Equal(2, row.Line);
        Assert.Equal("1007", row.OrderNumber);
        Assert.Equal("TRK-7", row.TrackingCode);
        Assert.Null(row.Carrier);
    }

    [Fact]
    public void Csv_WithEnglishHeader_HonoursTheDeclaredColumnOrder()
    {
        var parsed = TrackingFileParser.Parse(
            Csv("Tracking Code,Carrier,Order Number\nTRK-9,Post,1009\n"));

        Assert.True(parsed.HadHeader);
        var row = Assert.Single(parsed.Rows);
        Assert.Equal("1009", row.OrderNumber);
        Assert.Equal("TRK-9", row.TrackingCode);
        Assert.Equal("Post", row.Carrier);
    }

    [Fact]
    public void Csv_FirstRowWithoutBothHeaderNames_IsTreatedAsData()
    {
        // «1001,TRK-1» is data even though a header row would also be legal — the heuristic needs both names.
        var parsed = TrackingFileParser.Parse(Csv("1001,TRK-1\n1002,TRK-2\n"));

        Assert.False(parsed.HadHeader);
        Assert.Equal(2, parsed.Rows.Count);
    }

    [Theory]
    [InlineData(';')]
    [InlineData('\t')]
    public void Csv_AutoDetectsSemicolonAndTabDelimiters(char delimiter)
    {
        var parsed = TrackingFileParser.Parse(Csv($"1001{delimiter}TRK-1001\n1002{delimiter}TRK-1002\n"));

        Assert.Equal(2, parsed.Rows.Count);
        Assert.Equal("TRK-1001", parsed.Rows[0].TrackingCode);
        Assert.Equal("1002", parsed.Rows[1].OrderNumber);
    }

    [Fact]
    public void Csv_SkipsTheUtf8Bom_AndUnquotesCommasAndEscapedQuotes()
    {
        var payload = new StringBuilder();
        payload.Append('\uFEFF');
        payload.Append("1001,\"TRK,1001\",\"Post \"\"express\"\"\"\r\n");
        payload.Append("1002,TRK-1002,\r\n");
        payload.Append(",,,\r\n");

        var parsed = TrackingFileParser.Parse(Csv(payload.ToString()));

        Assert.Equal(2, parsed.Rows.Count);
        Assert.Equal(new RawTrackingRow(1, "1001", "TRK,1001", "Post \"express\""), parsed.Rows[0]);
        Assert.Equal(new RawTrackingRow(2, "1002", "TRK-1002", string.Empty), parsed.Rows[1]);
    }

    [Fact]
    public void Csv_KeepsSpreadsheetNumbersRaw_ButTheyParseAsIntegralOrderNumbers()
    {
        var parsed = TrackingFileParser.Parse(Csv("1001.0,TRK-1001\n"));
        Assert.Equal("1001.0", Assert.Single(parsed.Rows).OrderNumber);

        Assert.True(TrackingImportService.TryParseOrderNumber("1001.0", out var fromFloat));
        Assert.Equal(1001, fromFloat);

        Assert.True(TrackingImportService.TryParseOrderNumber(" 1002 ", out var trimmed));
        Assert.Equal(1002, trimmed);

        foreach (var rejected in new[] { "1001.5", "0", "-3", string.Empty, "abc", null })
        {
            Assert.False(TrackingImportService.TryParseOrderNumber(rejected, out _));
        }
    }

    [Fact]
    public void Xlsx_ReadsSharedStringsInlineStringsAndNumericCells()
    {
        var workbook = BuildXlsx(
            shared: ["1001", "TRK-1001", "Post"],
            sheet: """
                <row r="1">
                  <c r="A1" t="s"><v>0</v></c>
                  <c r="B1" t="s"><v>1</v></c>
                  <c r="C1" t="s"><v>2</v></c>
                </row>
                <row r="2">
                  <c r="A2"><v>1002</v></c>
                  <c r="B2" t="inlineStr"><is><t>TRK-1002</t></is></c>
                  <c r="C2" t="inlineStr"><is><t>Mahex</t></is></c>
                </row>
                """);

        var parsed = TrackingFileParser.Parse(workbook);

        Assert.False(parsed.HadHeader);
        Assert.Equal(2, parsed.Rows.Count);
        Assert.Equal(new RawTrackingRow(1, "1001", "TRK-1001", "Post"), parsed.Rows[0]);
        Assert.Equal(new RawTrackingRow(2, "1002", "TRK-1002", "Mahex"), parsed.Rows[1]);
    }

    [Fact]
    public void Xlsx_DetectsTheHeaderRow_AndSkipsBlankLeadingAndTrailingRows()
    {
        var workbook = BuildXlsx(
            shared: ["order_number", "tracking_code"],
            sheet: """
                <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
                <row r="2"><c r="A2"><v>1003</v></c><c r="B2" t="inlineStr"><is><t>TRK-1003</t></is></c></row>
                """,
            leadingBlankRow: true);

        var parsed = TrackingFileParser.Parse(workbook);

        Assert.True(parsed.HadHeader);
        var row = Assert.Single(parsed.Rows);
        Assert.Equal("1003", row.OrderNumber);
        Assert.Equal("TRK-1003", row.TrackingCode);
    }

    [Fact]
    public void Xlsx_WithoutAWorksheet_IsAnInvalidFile()
    {
        using var buffer = new MemoryStream();
        using (var archive = new ZipArchive(buffer, ZipArchiveMode.Create, leaveOpen: true))
        {
            Write(archive, "xl/sharedStrings.xml", $"""<sst xmlns="{_main}"/>""");
        }

        var thrown = Assert.Throws<DomainException>(() => TrackingFileParser.Parse(buffer.ToArray()));
        Assert.Equal("import_invalid_file", thrown.Code);
    }

    [Fact]
    public void ACorruptZip_IsAnInvalidFile_NotACrash()
    {
        var corrupt = new byte[] { (byte)'P', (byte)'K', 3, 4, 9, 9, 9, 9, 9, 9, 9, 9 };

        var thrown = Assert.Throws<DomainException>(() => TrackingFileParser.Parse(corrupt));
        Assert.Equal("import_invalid_file", thrown.Code);
    }

    [Fact]
    public void AnEmptyFile_IsAnInvalidFile()
    {
        var thrown = Assert.Throws<DomainException>(() => TrackingFileParser.Parse([]));
        Assert.Equal("import_invalid_file", thrown.Code);
    }

    [Fact]
    public void GarbageText_ParsesAsOneRow_ThatRowLevelValidationRejectsLater()
    {
        // Not a zip, so it is treated as CSV: one row, no tracking column. The parser stays tolerant and the
        // row-level validators own the rejection — an unreadable cell must not abort the whole upload.
        var parsed = TrackingFileParser.Parse(Csv("this is not a tracking sheet\n"));

        var row = Assert.Single(parsed.Rows);
        Assert.Equal("this is not a tracking sheet", row.OrderNumber);
        Assert.Null(row.TrackingCode);
    }

    [Fact]
    public void MoreThanTheRowCeiling_IsRejectedAsTooLarge()
    {
        var payload = new StringBuilder();
        for (var i = 1; i <= TrackingFileParser.MaxRows + 1; i++)
        {
            payload.Append(i).Append(",TRK-").Append(i).Append('\n');
        }

        var thrown = Assert.Throws<DomainException>(() => TrackingFileParser.Parse(Csv(payload.ToString())));
        Assert.Equal("import_too_large", thrown.Code);
        Assert.Equal(TrackingFileParser.MaxRows + 1, thrown.Details["rows"]);
    }

    [Fact]
    public void ExactlyTheRowCeiling_IsAccepted()
    {
        var payload = new StringBuilder();
        for (var i = 1; i <= TrackingFileParser.MaxRows; i++)
        {
            payload.Append(i).Append(",TRK-").Append(i).Append('\n');
        }

        var parsed = TrackingFileParser.Parse(Csv(payload.ToString()));
        Assert.Equal(TrackingFileParser.MaxRows, parsed.Rows.Count);
    }

    [Fact]
    public void MoreThanOneMiB_IsRejectedBeforeParsing()
    {
        var oversized = new byte[TrackingFileParser.MaxBytes + 1];

        var thrown = Assert.Throws<DomainException>(() => TrackingFileParser.Parse(oversized));
        Assert.Equal("import_too_large", thrown.Code);
    }

    [Fact]
    public void SharedStringsPartAboveTheEntryCeiling_IsRejectedInsteadOfInflated()
    {
        // A zip bomb: < 1 MiB compressed, but the part inflates to 21 MiB. Capping only the compressed upload
        // lets XDocument.Load allocate the whole thing, so the cap now applies to the inflated part as well.
        var bomb = BuildXlsx(
            [new string('A', 21 * 1024 * 1024)],
            """<row r="1"><c r="A1" t="s"><v>0</v></c></row>""");

        var thrown = Assert.Throws<DomainException>(() => TrackingFileParser.Parse(bomb));

        Assert.Equal("import_invalid_file", thrown.Code);
    }

    [Fact]
    public void CellReferenceBeyondTheColumnCeiling_IsRejectedBeforeAllocating()
    {
        // «ZZZZZ1» is column 12,356,630. Allocating new string[cells.Keys.Max() + 1] for it is ~98 MB per row.
        var sheet = """<row r="1"><c r="A1"><v>1001</v></c><c r="ZZZZZ1" t="s"><v>0</v></c></row>""";
        var book = BuildXlsx(["TRK-1001"], sheet);

        var thrown = Assert.Throws<DomainException>(() => TrackingFileParser.Parse(book));

        Assert.Equal("import_invalid_file", thrown.Code);
    }

    [Fact]
    public void PositionalWorkbook_WithTwoRows_StillImports()
    {
        var sheet = """
            <row r="1"><c r="A1"><v>1001</v></c><c r="B1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>
            <row r="2"><c r="A2"><v>1002</v></c><c r="B2" t="s"><v>2</v></c><c r="C2" t="s"><v>1</v></c></row>
            """;

        var book = BuildXlsx(["TRK-1001", "Post", "TRK-1002"], sheet);

        var parsed = TrackingFileParser.Parse(book);

        Assert.Equal(2, parsed.Rows.Count);
    }

    private const string _main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

    private static byte[] Csv(string text) => new UTF8Encoding(false).GetBytes(text);

    private static byte[] BuildXlsx(string[] shared, string sheet, bool leadingBlankRow = false)
    {
        using var buffer = new MemoryStream();
        using (var archive = new ZipArchive(buffer, ZipArchiveMode.Create, leaveOpen: true))
        {
            Write(
                archive,
                "xl/sharedStrings.xml",
                $"""<sst xmlns="{_main}">{string.Concat(shared.Select(s => $"<si><t>{s}</t></si>"))}</sst>""");

            var blank = leadingBlankRow ? """<row r="1"/>""" : string.Empty;
            Write(
                archive,
                "xl/worksheets/sheet1.xml",
                $"""<worksheet xmlns="{_main}"><sheetData>{blank}{sheet}</sheetData></worksheet>""");
        }

        return buffer.ToArray();
    }

    private static void Write(ZipArchive archive, string path, string content)
    {
        var entry = archive.CreateEntry(path);
        using var stream = entry.Open();
        using var writer = new StreamWriter(stream, new UTF8Encoding(false));
        writer.Write(content);
    }
}
