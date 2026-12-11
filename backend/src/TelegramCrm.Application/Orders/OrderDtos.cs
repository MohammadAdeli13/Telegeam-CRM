using System.Text.Json.Serialization;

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
    decimal LineTotal);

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
    decimal CouponDiscountAmount);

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

/// <summary>Request body of <c>POST /merchant/orders/bulk-status</c> (v0.3.0-c §2.3).</summary>
/// <param name="OrderIds">1..50 ids before de-duplication; duplicates are applied once, in first-seen order.</param>
/// <param name="TargetStatus">One of the <see cref="TelegramCrm.Domain.Enums.OrderStatus"/> names.</param>
/// <param name="Note">Optional reason recorded on every applied transition.</param>
public sealed record BulkOrderStatusRequest(
    IReadOnlyList<Guid> OrderIds,
    string TargetStatus,
    string? Note = null);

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

/// <summary>Response of <c>POST /merchant/orders/bulk-status</c> (v0.3.0-c §2.3).</summary>
public sealed record BulkOrderStatusResultDto(
    int TotalRequested,
    int SucceededCount,
    int FailedCount,
    IReadOnlyList<BulkOrderStatusItemResultDto> Results);

/// <summary>Request body of <c>POST /merchant/orders/print-data</c> (v0.3.0-c §2.4).</summary>
public sealed record OrderPrintDataRequest(IReadOnlyList<Guid> OrderIds);

/// <summary>The seller block printed on every invoice and shipping label (v0.3.0-c §2.4).</summary>
public sealed record PrintShopDto(
    string Name,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? LogoUrl,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Phone,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? Address);

/// <summary>One printed line of an order (snapshotted title and price, v0.3.0-c §2.4).</summary>
public sealed record PrintOrderItemDto(
    string ProductTitle,
    int Quantity,
    decimal UnitPrice,
    decimal LineTotal);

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
