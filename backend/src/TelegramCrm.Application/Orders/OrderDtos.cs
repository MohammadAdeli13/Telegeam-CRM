using System.Text.Json.Serialization;
using TelegramCrm.Application.Digital;

namespace TelegramCrm.Application.Orders;

/// <summary>Compact order row used by list endpoints.</summary>
public sealed record OrderSummaryDto(
    Guid Id,
    int OrderNumber,
    Guid CustomerId,
    string? CustomerDisplayName,
    string Status,
    decimal SubtotalAmount,
    decimal ShippingAmount,
    decimal TotalAmount,
    string Currency,
    string PaymentMethod,
    string PaymentStatus,
    string? ShippingCity,
    string? CarrierName,
    string? TrackingCode,
    string? Note,
    DateTimeOffset PlacedAt,
    uint RowVersion);

/// <summary>One snapshotted line item of an order.</summary>
public sealed record OrderItemDto(
    Guid Id,
    Guid ProductId,
    string ProductNameSnapshot,
    decimal UnitPrice,
    int Quantity,
    decimal LineTotal,
    Guid? VariantId = null,
    string? VariantLabel = null,
    string? VariantSku = null,
    IReadOnlyList<OrderItemVariantOptionDto>? VariantOptions = null);

/// <summary>One frozen variant option of an order line (v0.7.0 §2.1), deserialized from the immutable
/// <c>OrderItems.VariantOptionsSnapshotJson</c> snapshot written at placement time.</summary>
public sealed record OrderItemVariantOptionDto(
    string Name,
    string Value,
    string? AttributeCode,
    string? OptionValueCode,
    string? UnitCode);

/// <summary>One append-only audit row of an order's status timeline.</summary>
public sealed record OrderStatusHistoryDto(
    Guid Id,
    string? FromStatus,
    string ToStatus,
    Guid? ActorUserId,
    string? ActorRole,
    string? Reason,
    DateTimeOffset OccurredAt);

/// <summary>Full order detail including snapshotted items, shipping, payment, and timeline.</summary>
public sealed record OrderDetailDto(
    Guid Id,
    int OrderNumber,
    Guid CustomerId,
    string? CustomerDisplayName,
    string Status,
    decimal SubtotalAmount,
    decimal ShippingAmount,
    decimal TotalAmount,
    string Currency,
    string? ShippingMethodNameSnapshot,
    bool IsShippingPayAtDestination,
    string? RecipientName,
    string? RecipientPhone,
    string? ShippingProvince,
    string? ShippingCity,
    string? ShippingAddressSnapshot,
    string? ShippingPostalCode,
    string PaymentMethod,
    string PaymentStatus,
    string? ReceiptUrl,
    DateTimeOffset? ReceiptSubmittedAt,
    DateTimeOffset? PaymentVerifiedAt,
    string? PaymentRejectionReason,
    DateTimeOffset? PaymentExpiresAt,
    string? CarrierName,
    string? TrackingCode,
    DateTimeOffset? ShippedAt,
    string? Note,
    DateTimeOffset PlacedAt,
    uint RowVersion,
    IReadOnlyList<OrderItemDto> Items,
    IReadOnlyList<OrderStatusHistoryDto> StatusHistory,
    string? CouponCode,
    decimal CouponDiscountAmount,
    // Buyer-side digital delivery (v0.6.0-contract §8.2 endpoint 21). Populated only on the owning buyer's own order and
    // only with Delivered rows; merchant order responses leave it null, so no code value crosses that boundary (§5.1).
    IReadOnlyList<BuyerDigitalDeliveryDto>? DigitalDeliveries = null);

/// <summary>Request body of <c>PATCH /merchant/orders/{id}/status</c>.</summary>
public sealed record UpdateOrderStatusRequest(
    string Status,
    string? Reason = null,
    uint? RowVersion = null,
    string? CarrierName = null,
    string? TrackingCode = null);

/// <summary>Request body of <c>POST /merchant/orders/{id}/payment-decision</c>.</summary>
public sealed record PaymentDecisionRequest(
    bool Approve,
    string? Reason = null);

/// <summary>Optional request body of <c>POST /storefront/{shopSlug}/orders/{id}/cancel</c>.</summary>
public sealed record CancelOrderRequest(string? Reason);

/// <summary>One province/city pair offered by the order filter drawer (v0.3.0-c §2.2).</summary>
public sealed record OrderFilterCityDto(string Province, string City);

/// <summary>Response of <c>GET /merchant/orders/filter-options</c> (v0.3.0-c §2.2).</summary>
public sealed record OrderFilterOptionsDto(
    IReadOnlyList<string> Provinces,
    IReadOnlyList<OrderFilterCityDto> Cities);

/// <summary>Request body of <c>POST /merchant/orders/bulk-status</c> (v0.3.0-c §2.3, v0.4.0 §2.4).</summary>
/// <param name="OrderIds">1..50 ids before de-duplication; duplicates are applied once, in first-seen order.</param>
/// <param name="TargetStatus">One of the <see cref="TelegramCrm.Domain.Enums.OrderStatus"/> names.</param>
/// <param name="Note">Optional reason recorded on every applied transition.</param>
/// <param name="Mode">
/// <c>atomic</c> or <c>partial</c>. Omitted means the historical behaviour: <c>partial</c> unless the
/// <c>orders.bulkAtomic</c> flag is on, in which case <c>atomic</c> is the default.
/// </param>
/// <param name="ExpectedRowVersions">Optional per-order concurrency tokens; a mismatch rejects that item.</param>
public sealed record BulkOrderStatusRequest(
    IReadOnlyList<Guid> OrderIds,
    string TargetStatus,
    string? Note = null,
    string? Mode = null,
    IReadOnlyDictionary<Guid, uint>? ExpectedRowVersions = null);

/// <summary>One per-order report row of <c>POST /merchant/orders/bulk-status</c>.</summary>
/// <remarks>
/// <c>orderNumber</c> and <c>errorCode</c> are always written (explicit <c>null</c>), because the caller renders
/// «found vs not found» and «succeeded vs rejected» from their presence: the API's global
/// <c>WhenWritingNull</c> default would otherwise drop the members and turn a contract-stable shape into an
/// implicit one.
/// </remarks>
public sealed record BulkOrderStatusItemResultDto(
    Guid OrderId,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] int? OrderNumber,
    bool Succeeded,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? ErrorCode);

/// <summary>Response of <c>POST /merchant/orders/bulk-status</c> (v0.3.0-c §2.3, v0.4.0 §2.4).</summary>
/// <remarks>
/// The historical members keep their names and meaning for <c>partial</c> mode. <c>mode</c>, <c>applied</c> and
/// <c>rejected</c> are additive: old clients deserialise the same shape and simply ignore them.
/// </remarks>
public sealed record BulkOrderStatusResultDto(
    int TotalRequested,
    int SucceededCount,
    int FailedCount,
    IReadOnlyList<BulkOrderStatusItemResultDto> Results,
    string Mode = BulkStatusModes.Partial,
    int Applied = 0,
    int Rejected = 0);

/// <summary>The two bulk-status execution modes.</summary>
public static class BulkStatusModes
{
    /// <summary>Apply every valid row, report the invalid ones.</summary>
    public const string Partial = "partial";

    /// <summary>All-or-nothing: any invalid row rejects the whole batch (409 <c>bulk_atomic_rejected</c>).</summary>
    public const string Atomic = "atomic";
}

/// <summary>Request body of <c>POST /merchant/orders/bulk-status/preview</c> (v0.4.0 §2.4).</summary>
public sealed record BulkOrderStatusPreviewRequest(
    IReadOnlyList<Guid> OrderIds,
    string TargetStatus,
    string? Mode = null);

/// <summary>Stock that a previewed transition would move, per product.</summary>
/// <param name="ProductId">Product id.</param>
/// <param name="ProductName">Snapshotted product title, for the confirmation sheet.</param>
/// <param name="Delta">Signed quantity change applied to <c>Product.Stock</c> when the transition runs.</param>
public sealed record BulkStatusStockEffectDto(Guid ProductId, string ProductName, int Delta);

/// <summary>One per-order row of the bulk-status preview: what would happen, without writing anything.</summary>
public sealed record BulkStatusPreviewItemDto(
    Guid OrderId,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] int? OrderNumber,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? CurrentStatus,
    string TargetStatus,
    bool Valid,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? ErrorCode,
    IReadOnlyList<BulkStatusStockEffectDto> StockEffect);

/// <summary>Response of <c>POST /merchant/orders/bulk-status/preview</c> (v0.4.0 §2.4).</summary>
public sealed record BulkOrderStatusPreviewDto(
    string Mode,
    IReadOnlyList<BulkStatusPreviewItemDto> Items,
    int InvalidCount,
    int TotalCount);

/// <summary>Request body of <c>PATCH /merchant/orders/{id}/tracking</c> (v0.4.0 §2.6).</summary>
/// <param name="CarrierName">New carrier; <c>null</c> leaves it untouched.</param>
/// <param name="TrackingCode">New tracking code; <c>null</c> leaves it untouched.</param>
/// <param name="RowVersion">The <c>rowVersion</c> the caller read; a stale value is a 409.</param>
public sealed record UpdateOrderTrackingRequest(
    string? CarrierName = null,
    string? TrackingCode = null,
    uint? RowVersion = null);


/// <summary>Request body of <c>POST /merchant/orders/print-data</c> (v0.3.0-c §2.4).</summary>
public sealed record OrderPrintDataRequest(IReadOnlyList<Guid> OrderIds);

/// <summary>The seller block printed on every invoice and shipping label (v0.3.0-c §2.4).</summary>
public sealed record PrintShopDto(
    string Name,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? LogoUrl,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Phone,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Address);

/// <summary>One order line as printed. <paramref name="VariantLabel"/> is the OrderItem's frozen variant-label
/// snapshot (v0.7.0 §3.4): null for a variant-less line, and both renderers append it beside the title only
/// when present, so a variant-less document stays byte-identical to its pre-variant output.</summary>
public sealed record PrintOrderItemDto(
    string ProductTitle,
    int Quantity,
    decimal UnitPrice,
    decimal LineTotal,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? VariantLabel = null);

/// <summary>Everything the invoice / shipping-label document needs for one order (v0.3.0-c §2.4).</summary>
public sealed record PrintOrderDto(
    Guid OrderId,
    int OrderNumber,
    DateTimeOffset PlacedAtUtc,
    string Status,
    string PaymentMethod,
    string PaymentStatus,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? CustomerName,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? RecipientName,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? RecipientPhone,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? ShippingProvince,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? ShippingCity,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? ShippingAddress,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? ShippingPostalCode,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? ShippingMethodName,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? CarrierName,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? TrackingCode,
    decimal SubtotalAmount,
    decimal DiscountAmount,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? CouponCode,
    decimal ShippingAmount,
    decimal TotalAmount,
    string Currency,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? CustomerNote,
    IReadOnlyList<PrintOrderItemDto> Items);

/// <summary>Response of <c>POST /merchant/orders/print-data</c> (v0.3.0-c §2.4).</summary>
public sealed record OrderPrintDataDto(
    PrintShopDto Shop,
    IReadOnlyList<PrintOrderDto> Orders);
