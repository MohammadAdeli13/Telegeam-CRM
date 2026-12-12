using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Application.Orders;

/// <summary>
/// The single write the tracking importer is allowed to perform on an order (v0.4.0-contract §2.5).
/// </summary>
/// <remarks>
/// This interface exists for exactly one reason: <see cref="TrackingImport.TrackingImportService"/> must be able to
/// prove that an apply-time failure of one row becomes <c>409 tracking_import_rejected</c> and that the planned row
/// version is threaded into the write. Both are timing-dependent against the real writer, so the importer takes this
/// seam and the tests substitute it. <see cref="OrderService"/> is the only production implementation and keeps the
/// behaviour: no status change, no history row, no stock movement.
/// </remarks>
public interface IOrderTrackingWriter
{
    Task UpdateTrackingAsync(
        Guid orderId,
        string? carrierName,
        string? trackingCode,
        uint? expectedRowVersion,
        IReadOnlyCollection<OrderStatus> editableStatuses,
        string notEditableCode,
        CancellationToken cancellationToken = default);
}
