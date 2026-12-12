using System.Globalization;
using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Orders.TrackingImport;

/// <summary>
/// Turns a merchant tracking file into per-order updates (v0.4.0-contract §2.5).
/// </summary>
/// <remarks>
/// <para>
/// The plan is built once, read-only, and then either reported (preview) or executed (apply). Resolution of an
/// order number goes through the caller's tenant-filtered <c>Orders</c> set, so two shops that both use order
/// number 1001 each resolve to their own row — a foreign number is simply <c>order_not_found</c>.
/// </para>
/// <para>
/// Every applied row goes through <see cref="OrderService.UpdateTrackingAsync"/>, the same write the single-order
/// <c>PATCH …/tracking</c> endpoint uses: no status change, no <c>OrderStatusHistory</c>, no stock movement.
/// </para>
/// </remarks>
public sealed class TrackingImportService
{
    /// <summary>Row-level error: the order number or tracking cell is unusable.</summary>
    public const string InvalidRow = "invalid_row";

    /// <summary>Row-level error: the same order number appeared earlier in the file.</summary>
    public const string DuplicateInFile = "duplicate_in_file";

    /// <summary>Row-level error: no order with that number exists for this tenant.</summary>
    public const string OrderNotFound = "order_not_found";

    /// <summary>Row-level error: the order number matched more than one order (data corruption guard).</summary>
    public const string AmbiguousOrder = "ambiguous_order";

    /// <summary>Row-level error: only shipped orders accept a tracking code through the importer.</summary>
    public const string OrderNotShipped = "order_not_shipped";

    /// <summary>Row-level error: the tracking code does not match the accepted shape.</summary>
    public const string TrackingInvalid = "tracking_invalid";

    /// <summary>Row-level error: the row changed between the plan and the write.</summary>
    public const string ConcurrencyConflict = "concurrency_conflict";

    private const string _rejected = "tracking_import_rejected";

    private static readonly OrderStatus[] _editableStatuses = { OrderStatus.Shipped };

    private readonly IAppDbContext _db;
    private readonly IOrderTrackingWriter _orders;

    public TrackingImportService(IAppDbContext db, IOrderTrackingWriter orders)
    {
        _db = db;
        _orders = orders;
    }

    /// <summary>Reports what the file would change, writing nothing.</summary>
    public async Task<TrackingImportPreviewDto> PreviewAsync(
        byte[] content,
        string mode,
        CancellationToken cancellationToken = default)
    {
        var plan = await BuildPlanAsync(content, cancellationToken).ConfigureAwait(false);

        return new TrackingImportPreviewDto(
            plan.Rows,
            Count(plan.Rows),
            mode);
    }

    /// <summary>
    /// Applies the file. <c>partial</c> applies every valid row and reports the rest; <c>atomic</c> rejects the
    /// whole file (409 <c>tracking_import_rejected</c>) when one row is invalid.
    /// </summary>
    public async Task<TrackingImportResultDto> ApplyAsync(
        byte[] content,
        string mode,
        CancellationToken cancellationToken = default)
    {
        var plan = await BuildPlanAsync(content, cancellationToken).ConfigureAwait(false);
        var counts = Count(plan.Rows);

        if (string.Equals(mode, BulkStatusModes.Atomic, StringComparison.Ordinal))
        {
            if (plan.Rows.Any(r => r.ErrorCode is not null))
            {
                throw new DomainException(
                    _rejected,
                    $"The import was rejected: {plan.Rows.Count(r => r.ErrorCode is not null)} of {plan.Rows.Count} rows are invalid.",
                    new Dictionary<string, object?>
                    {
                        ["mode"] = BulkStatusModes.Atomic,
                        ["applied"] = 0,
                        ["counts"] = counts,
                        ["rows"] = plan.Rows,
                    });
            }

            var isRelational = !string.Equals(
                _db.Database.ProviderName,
                "Microsoft.EntityFrameworkCore.InMemory",
                StringComparison.Ordinal);

            var ownsTransaction = isRelational && _db.Database.CurrentTransaction is null;
            var transaction = ownsTransaction
                ? await _db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false)
                : null;

            try
            {
                foreach (var entry in plan.Entries)
                {
                    try
                    {
                        await _orders
                            .UpdateTrackingAsync(
                                entry.OrderId,
                                entry.Carrier,
                                entry.TrackingCode,
                                // The plan read this order's version: applying against it turns a concurrent
                                // tracking edit into a rejected row instead of a silent last-write-wins.
                                entry.RowVersion,
                                _editableStatuses,
                                OrderNotShipped,
                                cancellationToken)
                            .ConfigureAwait(false);
                    }
                    catch (NotFoundException)
                    {
                        // The order vanished (or left «shipped») between plan and apply. Without this mapping the
                        // row surfaced as a 422 carrying an unknown code; the contract says the whole file is
                        // rejected as 409 tracking_import_rejected.
                        throw Rejected(plan, counts, entry.Line, OrderNotFound);
                    }
                    catch (DomainException exception)
                    {
                        throw Rejected(plan, counts, entry.Line, exception.Code);
                    }
                }

                if (ownsTransaction && transaction is not null)
                {
                    await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
                }
            }
            catch
            {
                if (ownsTransaction && transaction is not null)
                {
                    await transaction.RollbackAsync(CancellationToken.None).ConfigureAwait(false);
                }

                throw;
            }
            finally
            {
                if (ownsTransaction && transaction is not null)
                {
                    await transaction.DisposeAsync().ConfigureAwait(false);
                }
            }

            return new TrackingImportResultDto(
                plan.Rows,
                counts,
                BulkStatusModes.Atomic,
                Applied: plan.Rows.Count,
                Rejected: 0);
        }

        var rows = plan.Rows.ToList();
        var indexByLine = new Dictionary<int, int>(rows.Count);
        for (var i = 0; i < rows.Count; i++)
        {
            indexByLine[rows[i].Line] = i;
        }

        var applied = 0;

        foreach (var entry in plan.Entries)
        {
            if (!indexByLine.TryGetValue(entry.Line, out var index))
            {
                continue;
            }

            try
            {
                await _orders
                    .UpdateTrackingAsync(
                        entry.OrderId,
                        entry.Carrier,
                        entry.TrackingCode,
                        // Same optimistic check as the atomic path: a tracking edit that landed after the plan was
                        // built must surface as a `concurrency_conflict` row, never as a silent overwrite.
                        expectedRowVersion: entry.RowVersion,
                        _editableStatuses,
                        OrderNotShipped,
                        cancellationToken)
                    .ConfigureAwait(false);

                applied++;
                rows[index] = rows[index] with { ErrorCode = null, ErrorMessage = null };
            }
            catch (NotFoundException ex)
            {
                rows[index] = rows[index] with { ErrorCode = OrderNotFound, ErrorMessage = ex.Message };
            }
            catch (DomainException ex)
            {
                rows[index] = rows[index] with { ErrorCode = ex.Code, ErrorMessage = ex.Message };
            }
        }

        return new TrackingImportResultDto(
            rows,
            Count(rows),
            BulkStatusModes.Partial,
            applied,
            rows.Count - applied);
    }

    private async Task<Plan> BuildPlanAsync(byte[] content, CancellationToken cancellationToken)
    {
        var parsed = TrackingFileParser.Parse(content);
        var rows = new List<TrackingImportRowDto>(parsed.Rows.Count);
        var entries = new List<Entry>(parsed.Rows.Count);
        var numbers = new List<int>(parsed.Rows.Count);
        var seen = new HashSet<int>();
        var duplicates = new HashSet<int>();

        // Duplicates are resolved before anything is matched: every row whose order number appears more than once
        // in the file is flagged, so «first wins» can never half-apply a file the operator thinks is ambiguous.
        foreach (var raw in parsed.Rows)
        {
            if (TryParseOrderNumber(raw.OrderNumber, out var candidate) && !seen.Add(candidate))
            {
                duplicates.Add(candidate);
            }
        }

        seen.Clear();

        foreach (var raw in parsed.Rows)
        {
            if (!TryParseOrderNumber(raw.OrderNumber, out var number))
            {
                rows.Add(Invalid(raw, InvalidRow, "The order-number cell is missing or not a positive integer."));
                continue;
            }

            var trackingOk = OrderTrackingRules.TryNormalizeTrackingCode(raw.TrackingCode, out var code);
            var carrierOk = OrderTrackingRules.TryNormalizeCarrier(raw.Carrier, out var carrier);

            if (seen.Add(number))
            {
                numbers.Add(number);
            }

            if (!duplicates.Contains(number) && !trackingOk)
            {
                rows.Add(new TrackingImportRowDto(
                    raw.Line,
                    number,
                    raw.TrackingCode,
                    carrier,
                    OrderId: null,
                    CurrentStatus: null,
                    Match: false,
                    TrackingInvalid,
                    $"A tracking code must be 2..{OrderTrackingRules.MaxTrackingCodeLength} characters of [A-Za-z0-9._-]."));
                continue;
            }

            if (!duplicates.Contains(number) && !carrierOk)
            {
                rows.Add(new TrackingImportRowDto(
                    raw.Line,
                    number,
                    trackingOk ? code : raw.TrackingCode,
                    raw.Carrier,
                    OrderId: null,
                    CurrentStatus: null,
                    Match: false,
                    InvalidRow,
                    $"A carrier name must be at most {OrderTrackingRules.MaxCarrierLength} characters."));
                continue;
            }

            rows.Add(new TrackingImportRowDto(
                raw.Line,
                number,
                trackingOk ? code : raw.TrackingCode,
                carrier,
                OrderId: null,
                CurrentStatus: null,
                Match: false,
                duplicates.Contains(number) ? DuplicateInFile : null,
                duplicates.Contains(number) ? "This order number appears more than once in the file." : null));
        }

        var orders = await _db.Orders
            .AsNoTracking()
            .Where(o => numbers.Contains(o.OrderNumber))
            .Select(o => new
            {
                o.Id,
                o.OrderNumber,
                o.Status,
                o.TrackingCode,
                o.CarrierName,
                o.RowVersion,
            })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var byNumber = orders
            .GroupBy(o => o.OrderNumber)
            .ToDictionary(g => g.Key, g => g.ToList());

        for (var i = 0; i < rows.Count; i++)
        {
            var row = rows[i];
            if (row.ErrorCode is not null || row.OrderNumber is null)
            {
                continue;
            }

            if (!byNumber.TryGetValue(row.OrderNumber.Value, out var matches) || matches.Count == 0)
            {
                rows[i] = row with
                {
                    ErrorCode = OrderNotFound,
                    ErrorMessage = $"No order with number {row.OrderNumber.Value} exists for this shop.",
                };
                continue;
            }

            if (matches.Count > 1)
            {
                rows[i] = row with
                {
                    ErrorCode = AmbiguousOrder,
                    ErrorMessage = $"More than one order uses number {row.OrderNumber.Value}.",
                };
                continue;
            }

            var order = matches[0];
            if (order.Status != OrderStatus.Shipped)
            {
                rows[i] = row with
                {
                    OrderId = order.Id,
                    CurrentStatus = order.Status.ToString(),
                    Match = true,
                    ErrorCode = OrderNotShipped,
                    ErrorMessage = $"Order {order.OrderNumber} is '{order.Status}'; only shipped orders can receive a tracking code.",
                };
                continue;
            }

            rows[i] = row with
            {
                OrderId = order.Id,
                CurrentStatus = order.Status.ToString(),
                Match = true,
            };

            entries.Add(new Entry(row.Line, order.Id, row.Carrier, row.TrackingCode!, order.RowVersion));
        }

        return new Plan(rows, entries);
    }

    /// <summary>
    /// Parses the order-number cell tolerantly: spreadsheets hand over <c>1001</c> as often as <c>1001.0</c>
    /// (and occasionally <c>1,001</c>), so integral numeric text is accepted and any fractional value is not.
    /// </summary>
    public static bool TryParseOrderNumber(string? raw, out int number)
    {
        number = 0;

        if (string.IsNullOrWhiteSpace(raw))
        {
            return false;
        }

        var trimmed = raw.Trim();
        if (!decimal.TryParse(trimmed, NumberStyles.Float, CultureInfo.InvariantCulture, out var value))
        {
            return false;
        }

        if (value <= 0 || value > int.MaxValue || value != decimal.Truncate(value))
        {
            return false;
        }

        number = (int)value;
        return true;
    }

    private static TrackingImportRowDto Invalid(RawTrackingRow raw, string code, string message) =>
        new(
            raw.Line,
            OrderNumber: null,
            raw.TrackingCode,
            raw.Carrier,
            OrderId: null,
            CurrentStatus: null,
            Match: false,
            code,
            message);

    /// <summary>
    /// Builds the <c>409 tracking_import_rejected</c> the contract requires when an atomic apply cannot commit.
    /// The offending line is named so the operator can fix the file instead of guessing.
    /// </summary>
    private static DomainException Rejected(Plan plan, TrackingImportCountsDto counts, int line, string reason)
    {
        var offending = plan.Rows.FirstOrDefault(r => r.Line == line);

        return new DomainException(
            _rejected,
            $"The import was rejected at line {line}: {reason}.",
            new Dictionary<string, object?>
            {
                ["mode"] = BulkStatusModes.Atomic,
                ["applied"] = 0,
                ["counts"] = counts,
                ["rows"] = plan.Rows,
                ["line"] = line,
                ["reason"] = reason,
                ["orderNumber"] = offending?.OrderNumber,
            });
    }

    private static TrackingImportCountsDto Count(IReadOnlyList<TrackingImportRowDto> rows) =>
        new(
            rows.Count,
            rows.Count(r => r.OrderId is not null),
            rows.Count(r => string.Equals(r.ErrorCode, OrderNotFound, StringComparison.Ordinal)),
            rows.Count(r =>
                r.ErrorCode is not null &&
                !string.Equals(r.ErrorCode, OrderNotFound, StringComparison.Ordinal) &&
                !string.Equals(r.ErrorCode, DuplicateInFile, StringComparison.Ordinal)),
            rows.Count(r => string.Equals(r.ErrorCode, DuplicateInFile, StringComparison.Ordinal)));

    private sealed record Plan(IReadOnlyList<TrackingImportRowDto> Rows, IReadOnlyList<Entry> Entries);

    private sealed record Entry(int Line, Guid OrderId, string? Carrier, string TrackingCode, uint RowVersion);
}
