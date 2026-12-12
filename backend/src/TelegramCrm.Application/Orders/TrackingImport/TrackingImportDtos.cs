using System.Text.Json.Serialization;

namespace TelegramCrm.Application.Orders.TrackingImport;

/// <summary>One parsed data row, before any tenant lookup (v0.4.0-contract §2.5).</summary>
/// <param name="Line">1-based line number in the CSV (or sheet row number in XLSX), for the error report.</param>
/// <param name="OrderNumber">Raw order-number cell; may arrive as <c>1001</c> or <c>1001.0</c>.</param>
/// <param name="TrackingCode">Raw tracking-code cell.</param>
/// <param name="Carrier">Raw carrier cell, when the file has that column.</param>
public sealed record RawTrackingRow(int Line, string? OrderNumber, string? TrackingCode, string? Carrier);

/// <summary>The parsed file: data rows plus whether a header was recognised.</summary>
/// <param name="Rows">Data rows, in file order, header excluded.</param>
/// <param name="HadHeader">True when the first row named the columns.</param>
public sealed record ParsedTrackingFile(IReadOnlyList<RawTrackingRow> Rows, bool HadHeader);

/// <summary>One per-file row of the tracking-import report (preview and apply share this shape).</summary>
public sealed record TrackingImportRowDto(
    int Line,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] int? OrderNumber,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? TrackingCode,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Carrier,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] Guid? OrderId,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? CurrentStatus,
    bool Match,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? ErrorCode,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? ErrorMessage);

/// <summary>Aggregate counters of a tracking-import file.</summary>
/// <param name="Total">Data rows in the file.</param>
/// <param name="Matched">Rows that resolved to one of the caller's orders, whatever their validity.</param>
/// <param name="NotFound">Rows whose order number does not exist for this tenant.</param>
/// <param name="Invalid">Rows rejected for any other reason (bad row, bad code, wrong status, duplicate …).</param>
/// <param name="Duplicate">Rows repeating an order number already seen earlier in the same file.</param>
public sealed record TrackingImportCountsDto(int Total, int Matched, int NotFound, int Invalid, int Duplicate);

/// <summary>Response of <c>POST /merchant/orders/tracking-import/preview</c> (v0.4.0-contract §2.5).</summary>
/// <remarks>Preview never writes: no tracking update, no history, no stock, no idempotency reservation.</remarks>
public sealed record TrackingImportPreviewDto(
    IReadOnlyList<TrackingImportRowDto> Rows,
    TrackingImportCountsDto Counts,
    string Mode);

/// <summary>Response of <c>POST /merchant/orders/tracking-import</c> (v0.4.0-contract §2.5).</summary>
public sealed record TrackingImportResultDto(
    IReadOnlyList<TrackingImportRowDto> Rows,
    TrackingImportCountsDto Counts,
    string Mode,
    int Applied,
    int Rejected);
