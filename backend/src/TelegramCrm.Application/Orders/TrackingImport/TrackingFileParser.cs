using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Xml.Linq;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Orders.TrackingImport;

/// <summary>
/// Reads a merchant tracking file — CSV (comma/semicolon/tab, quoted fields, optional BOM) or XLSX — into
/// <see cref="RawTrackingRow"/>s (v0.4.0-contract §2.5).
/// </summary>
/// <remarks>
/// <para>
/// XLSX is read straight from the OPC package with <see cref="ZipArchive"/> and <see cref="XDocument"/>: the
/// importer needs the first worksheet's cell text and nothing else, which is far less code and far less supply
/// chain than taking a spreadsheet dependency for it.
/// </para>
/// <para>
/// Only file-level problems throw (<c>import_invalid_file</c>, <c>import_too_large</c>). Everything that can be
/// attributed to a single row — a missing cell, a malformed order number — is reported through
/// <see cref="RawTrackingRow"/> and classified by <see cref="TrackingImportService"/>.
/// </para>
/// </remarks>
public static class TrackingFileParser
{
    /// <summary>Maximum data rows accepted per file.</summary>
    public const int MaxRows = 1000;

    /// <summary>Maximum accepted file size (1 MiB).</summary>
    public const int MaxBytes = 1024 * 1024;

    /// <summary>
    /// Largest unpacked size of one workbook part. The upload cap above only bounds the *compressed* bytes, so a
    /// few kilobytes of deflate can still explode into gigabytes of XML (zip bomb); every part is therefore read
    /// through a hard length limit as well.
    /// </summary>
    public const long MaxEntryBytes = 20L * 1024 * 1024;

    /// <summary>
    /// Widest cell reference accepted from a worksheet. Excel writes <c>r="A1"</c>; a crafted
    /// <c>r="ZZZZZ1"</c> would otherwise allocate a ~3.5 M element array per row before the row count is checked.
    /// </summary>
    public const int MaxColumns = 64;

    private static readonly string[] _orderHeaders =
    {
        "order_number", "ordernumber", "order", "شماره سفارش", "شمارهسفارش", "شماره",
    };

    private static readonly string[] _trackingHeaders =
    {
        "tracking_code", "trackingcode", "tracking", "کد رهگیری", "کدرهگیری", "رهگیری",
    };

    private static readonly string[] _carrierHeaders =
    {
        "carrier", "carrier_name", "شرکت حمل", "حامل", "پست",
    };

    private static readonly char[] _delimiters = { ',', ';', '\t' };

    private static readonly XNamespace _main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

    /// <summary>Parses <paramref name="content"/> as XLSX when it starts with the ZIP magic, otherwise as CSV.</summary>
    /// <exception cref="DomainException">
    /// <c>400 import_too_large</c> above <see cref="MaxBytes"/> or <see cref="MaxRows"/>;
    /// <c>400 import_invalid_file</c> for unreadable or empty content.
    /// </exception>
    public static ParsedTrackingFile Parse(byte[] content)
    {
        ArgumentNullException.ThrowIfNull(content);

        if (content.Length == 0)
        {
            throw InvalidFile("The uploaded file is empty.");
        }

        if (content.Length > MaxBytes)
        {
            throw new DomainException(
                "import_too_large",
                $"The file must be at most {MaxBytes / 1024} KiB.",
                new Dictionary<string, object?> { ["maxBytes"] = MaxBytes });
        }

        var rows = LooksLikeZip(content)
            ? ReadXlsx(content)
            : ReadCsv(content);

        if (rows.Rows.Count > MaxRows)
        {
            throw new DomainException(
                "import_too_large",
                $"The file must contain at most {MaxRows} data rows.",
                new Dictionary<string, object?> { ["maxRows"] = MaxRows, ["rows"] = rows.Rows.Count });
        }

        return rows;
    }

    private static bool LooksLikeZip(byte[] content) =>
        content.Length >= 4 && content[0] == 'P' && content[1] == 'K' && content[2] == 3 && content[3] == 4;

    private static ParsedTrackingFile ReadCsv(byte[] content)
    {
        var text = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: false)
            .GetString(content);

        if (text.Length > 0 && text[0] == '\uFEFF')
        {
            text = text[1..];
        }

        var delimiter = DetectDelimiter(text);
        var rows = TokenizeCsv(text, delimiter);

        if (rows.Count == 0)
        {
            throw InvalidFile("The file contains no rows.");
        }

        return MapRows(rows, static r => r.Cells, static r => r.Line);
    }

    private static char DetectDelimiter(string text)
    {
        var counts = new int[_delimiters.Length];
        var inQuotes = false;

        foreach (var ch in text)
        {
            if (ch == '"')
            {
                inQuotes = !inQuotes;
                continue;
            }

            if (!inQuotes && ch is '\n' or '\r')
            {
                break;
            }

            if (inQuotes)
            {
                continue;
            }

            for (var i = 0; i < _delimiters.Length; i++)
            {
                if (ch == _delimiters[i])
                {
                    counts[i]++;
                }
            }
        }

        var best = 0;
        for (var i = 1; i < counts.Length; i++)
        {
            if (counts[i] > counts[best])
            {
                best = i;
            }
        }

        return counts[best] == 0 ? ',' : _delimiters[best];
    }

    private static List<CsvRow> TokenizeCsv(string text, char delimiter)
    {
        var rows = new List<CsvRow>();
        var cells = new List<string>();
        var field = new StringBuilder();
        var inQuotes = false;
        var line = 1;
        var rowLine = 1;
        var rowHasContent = false;

        for (var i = 0; i < text.Length; i++)
        {
            var ch = text[i];

            if (inQuotes)
            {
                if (ch == '"')
                {
                    if (i + 1 < text.Length && text[i + 1] == '"')
                    {
                        field.Append('"');
                        i++;
                    }
                    else
                    {
                        inQuotes = false;
                    }

                    continue;
                }

                if (ch == '\n')
                {
                    line++;
                }

                field.Append(ch);
                continue;
            }

            if (ch == '"' && field.Length == 0)
            {
                inQuotes = true;
                rowHasContent = true;
                continue;
            }

            if (ch == delimiter)
            {
                cells.Add(field.ToString());
                field.Clear();
                rowHasContent = true;
                continue;
            }

            if (ch == '\r')
            {
                continue;
            }

            if (ch == '\n')
            {
                cells.Add(field.ToString());
                field.Clear();

                if (rowHasContent || cells.Any(c => !string.IsNullOrWhiteSpace(c)))
                {
                    rows.Add(new CsvRow(rowLine, cells.ToArray()));
                }

                cells.Clear();
                rowHasContent = false;
                line++;
                rowLine = line;
                continue;
            }

            field.Append(ch);
            rowHasContent = true;
        }

        if (field.Length > 0 || cells.Count > 0)
        {
            cells.Add(field.ToString());

            if (rowHasContent || cells.Any(c => !string.IsNullOrWhiteSpace(c)))
            {
                rows.Add(new CsvRow(rowLine, cells.ToArray()));
            }
        }

        return rows;
    }

    private static ParsedTrackingFile ReadXlsx(byte[] content)
    {
        try
        {
            using var archive = new ZipArchive(new MemoryStream(content, writable: false), ZipArchiveMode.Read);
            var shared = ReadSharedStrings(archive);
            var sheet = archive.GetEntry("xl/worksheets/sheet1.xml")
                ?? throw InvalidFile("The workbook has no first worksheet.");

            var matrix = ReadSheet(sheet, shared);
            if (matrix.Count == 0)
            {
                throw InvalidFile("The first worksheet is empty.");
            }

            var rows = matrix
                .Select((cells, index) => new CsvRow(index + 1, cells))
                .ToList();

            return MapRows(rows, static r => r.Cells, static r => r.Line);
        }
        catch (InvalidDataException)
        {
            throw InvalidFile("The file is not a readable .xlsx workbook.");
        }
        catch (System.Xml.XmlException)
        {
            throw InvalidFile("The workbook XML could not be read.");
        }
    }

    private static List<string> ReadSharedStrings(ZipArchive archive)
    {
        var entry = archive.GetEntry("xl/sharedStrings.xml");
        if (entry is null)
        {
            return new List<string>();
        }

        using var stream = CappedStream.Open(entry);
        var document = XDocument.Load(stream, LoadOptions.None);

        return document.Root?
            .Elements(_main + "si")
            .Select(si => string.Concat(si.Descendants(_main + "t").Select(t => t.Value)))
            .ToList() ?? new List<string>();
    }

    private static List<string[]> ReadSheet(ZipArchiveEntry sheet, List<string> shared)
    {
        using var stream = CappedStream.Open(sheet);
        var document = XDocument.Load(stream, LoadOptions.None);
        var matrix = new List<string[]>();

        foreach (var row in document.Descendants(_main + "row"))
        {
            var cells = new Dictionary<int, string>();

            foreach (var cell in row.Elements(_main + "c"))
            {
                var reference = (string?)cell.Attribute("r");
                var column = ColumnIndex(reference);
                if (column < 0)
                {
                    continue;
                }

                var type = (string?)cell.Attribute("t");
                var value = type switch
                {
                    "s" => SharedValue(cell, shared),
                    "inlineStr" => cell.Element(_main + "is")?.Value ?? string.Empty,
                    _ => cell.Element(_main + "v")?.Value ?? string.Empty,
                };

                cells[column] = value;
            }

            if (cells.Count == 0)
            {
                matrix.Add(Array.Empty<string>());
                continue;
            }

            var width = cells.Keys.Max() + 1;
            var values = new string[width];
            for (var i = 0; i < width; i++)
            {
                values[i] = cells.TryGetValue(i, out var value) ? value : string.Empty;
            }

            matrix.Add(values);

            // Bound the matrix while it is built: the row limit is otherwise only applied after the whole sheet
            // has been parsed, which is exactly the memory the crafted workbook is trying to exhaust.
            if (matrix.Count > MaxRows + 1)
            {
                throw new DomainException(
                    "import_too_large",
                    $"The file must contain at most {MaxRows} data rows.",
                    new Dictionary<string, object?> { ["maxRows"] = MaxRows });
            }
        }

        // Strip leading/trailing all-blank rows: an exporter often leaves a blank row at the top or bottom.
        while (matrix.Count > 0 && matrix[0].All(string.IsNullOrWhiteSpace))
        {
            matrix.RemoveAt(0);
        }

        while (matrix.Count > 0 && matrix[^1].All(string.IsNullOrWhiteSpace))
        {
            matrix.RemoveAt(matrix.Count - 1);
        }

        return matrix;
    }

    private static string SharedValue(XElement cell, List<string> shared)
    {
        var raw = cell.Element(_main + "v")?.Value;
        if (raw is null ||
            !int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var index) ||
            index < 0 ||
            index >= shared.Count)
        {
            return string.Empty;
        }

        return shared[index];
    }

    private static int ColumnIndex(string? reference)
    {
        if (string.IsNullOrEmpty(reference))
        {
            return -1;
        }

        var index = 0;
        foreach (var ch in reference)
        {
            if (ch is < 'A' or > 'Z')
            {
                break;
            }

            index = (index * 26) + (ch - 'A' + 1);

            // Reject wide references before they can size an array: «ZZZZZ1» is 475 254, and the previous code
            // allocated a string[] of that width for every row it appeared on.
            if (index > MaxColumns)
            {
                throw InvalidFile(
                    $"The worksheet references column '{reference}', beyond the {MaxColumns}-column limit.");
            }
        }

        return index - 1;
    }

    /// <summary>
    /// Deflate entries lie: <see cref="ZipArchiveEntry.Length"/> is attacker-controlled and may be absent, so the
    /// only reliable cap is enforced on the bytes actually handed to the XML reader.
    /// </summary>
    private sealed class CappedStream : Stream
    {
        private readonly Stream _inner;
        private readonly long _limit;
        private long _read;

        private CappedStream(Stream inner, long limit)
        {
            _inner = inner;
            _limit = limit;
        }

        public override bool CanRead => true;

        public override bool CanSeek => false;

        public override bool CanWrite => false;

        public override long Length => throw new NotSupportedException();

        public override long Position
        {
            get => _read;
            set => throw new NotSupportedException();
        }

        public static CappedStream Open(ZipArchiveEntry entry)
        {
            if (entry.Length > MaxEntryBytes)
            {
                throw InvalidFile($"A workbook part is larger than {MaxEntryBytes / (1024 * 1024)} MiB.");
            }

            return new CappedStream(entry.Open(), MaxEntryBytes);
        }

        public override int Read(byte[] buffer, int offset, int count) =>
            Track(_inner.Read(buffer, offset, count));

        public override int Read(Span<byte> buffer) => Track(_inner.Read(buffer));

        public override async ValueTask<int> ReadAsync(
            Memory<byte> buffer,
            CancellationToken cancellationToken = default) =>
            Track(await _inner.ReadAsync(buffer, cancellationToken).ConfigureAwait(false));

        public override Task<int> ReadAsync(
            byte[] buffer,
            int offset,
            int count,
            CancellationToken cancellationToken) =>
            ReadAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

        public override void Flush() => throw new NotSupportedException();

        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _inner.Dispose();
            }

            base.Dispose(disposing);
        }

        private int Track(int read)
        {
            if (read <= 0)
            {
                return read;
            }

            _read += read;
            if (_read > _limit)
            {
                throw InvalidFile($"A workbook part is larger than {_limit / (1024 * 1024)} MiB when unpacked.");
            }

            return read;
        }
    }

    /// <summary>
    /// Applies the header heuristic once, for both file kinds: a first row that names an order column and a
    /// tracking column is the header; otherwise the historical positional layout (order, tracking, carrier) wins.
    /// </summary>
    private static ParsedTrackingFile MapRows(
        IReadOnlyList<CsvRow> rows,
        Func<CsvRow, string[]> cells,
        Func<CsvRow, int> line)
    {
        var orderIndex = 0;
        var trackingIndex = 1;
        var carrierIndex = 2;
        var hadHeader = false;
        var start = 0;

        if (rows.Count > 0)
        {
            var headerCells = cells(rows[0])
                .Select(c => NormalizeHeader(c))
                .ToList();

            var order = headerCells.FindIndex(c => _orderHeaders.Contains(c, StringComparer.Ordinal));
            var tracking = headerCells.FindIndex(c => _trackingHeaders.Contains(c, StringComparer.Ordinal));

            if (order >= 0 && tracking >= 0)
            {
                orderIndex = order;
                trackingIndex = tracking;
                var carrier = headerCells.FindIndex(c => _carrierHeaders.Contains(c, StringComparer.Ordinal));
                carrierIndex = carrier;
                hadHeader = true;
                start = 1;
            }
        }

        var data = new List<RawTrackingRow>(rows.Count);
        for (var i = start; i < rows.Count; i++)
        {
            var row = rows[i];
            var values = cells(row);

            if (values.All(string.IsNullOrWhiteSpace))
            {
                continue;
            }

            data.Add(new RawTrackingRow(
                line(row),
                Cell(values, orderIndex),
                Cell(values, trackingIndex),
                carrierIndex >= 0 ? Cell(values, carrierIndex) : null));
        }

        return new ParsedTrackingFile(data, hadHeader);
    }

    private static string? Cell(string[] values, int index) =>
        index >= 0 && index < values.Length ? values[index] : null;

    private static string NormalizeHeader(string value) =>
        value.Trim().ToLowerInvariant().Replace(" ", string.Empty, StringComparison.Ordinal);

    private static DomainException InvalidFile(string message) =>
        new("import_invalid_file", message);

    /// <summary>One tokenized CSV row together with the physical line it started on.</summary>
    private sealed record CsvRow(int Line, string[] Cells);
}
