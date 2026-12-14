namespace TelegramCrm.Application.Digital;

/// <summary>
/// Digital delivery contracts (v0.6.0 §8.2, endpoints 11–21). Every type here is enum-as-name on the wire, matching the
/// rest of the API (order status, payment status).
/// </summary>
/// <remarks>
/// DTO isolation (§5.1, blocking): <see cref="DigitalCodeDto.Value"/> is the only field that may carry a raw code, and
/// only when the caller asked for <c>reveal=true</c>. It is masked otherwise. <c>FileStoragePath</c> is never exposed by
/// any DTO — the buyer gets a short-lived download token instead.
/// </remarks>
public sealed record DigitalDeliveryFileDto(string FileName, long SizeBytes, string ContentType);

/// <summary>Body of <c>PUT /merchant/products/{productId}/digital-delivery</c>.</summary>
public sealed record UpdateDigitalDeliveryRequest(
    bool Enabled,
    string? DeliveryType,
    string? StaticContentText,
    string? DeliveryNote,
    bool SyncStockWithCodePool);

/// <summary>Response of the config GET/PUT and of the file upload.</summary>
public sealed record DigitalDeliveryConfigDto(
    bool Enabled,
    string DeliveryType,
    string? StaticContentText,
    string? DeliveryNote,
    bool SyncStockWithCodePool,
    DigitalDeliveryFileDto? File,
    int FreeCodeCount,
    int ClaimedCodeCount);

/// <summary>Body of <c>POST /merchant/products/{productId}/digital-codes</c> (≤5000 lines).</summary>
public sealed record AddDigitalCodesRequest(IReadOnlyList<string>? Codes);

/// <summary>Bulk-import report: what landed, what was already there and what was skipped as invalid.</summary>
public sealed record AddDigitalCodesResult(int Added, int Duplicates, int Invalid, int FreeCodeCount);

/// <summary>One pool entry. <see cref="Value"/> is masked (<c>••••1234</c>) unless the caller passed <c>reveal=true</c>.</summary>
public sealed record DigitalCodeDto(
    Guid Id,
    string Value,
    bool IsClaimed,
    Guid? ClaimedOrderId,
    DateTimeOffset? ClaimedAtUtc,
    DateTimeOffset CreatedAtUtc);

public sealed record DigitalCodePageDto(
    IReadOnlyList<DigitalCodeDto> Items,
    int Total,
    int FreeCount,
    int ClaimedCount);

/// <summary>Result of <c>POST /merchant/orders/{orderId}/digital-delivery/retry</c>.</summary>
public sealed record RetryDigitalDeliveryResult(int Retried, int Delivered, int OutOfStock);

/// <summary>Result of the buyer's «ارسال مجدد در تلگرام».</summary>
public sealed record ResendDigitalDeliveryResult(bool Sent);

/// <summary>
/// A minted download token. The token is opaque, single-purpose and valid for two minutes; it is the only way to reach a
/// delivered file (§5.3).
/// </summary>
public sealed record DigitalDownloadTokenDto(
    string Token,
    string FileName,
    string ContentType,
    long SizeBytes,
    DateTimeOffset ExpiresAtUtc);

/// <summary>One delivered secret as the buyer sees it (code pool item index starts at 1).</summary>
public sealed record BuyerDigitalDeliveryItemDto(int Index, string Value);

/// <summary>File metadata offered to the buyer: enough to label the button, never the storage path.</summary>
public sealed record BuyerDigitalDeliveryFileDto(string FileName, long SizeBytes, bool HasDownload);

/// <summary>Buyer-facing delivery card (DTO extension 21) — only ever populated for <c>Delivered</c> rows of the caller's own order.</summary>
public sealed record BuyerDigitalDeliveryDto(
    Guid DeliveryId,
    Guid ProductId,
    string ProductName,
    string DeliveryType,
    string Status,
    IReadOnlyList<BuyerDigitalDeliveryItemDto> Items,
    string? DeliveryNote,
    BuyerDigitalDeliveryFileDto? File);

/// <summary>Outcome of one delivery pass over an order.</summary>
public sealed record DigitalDeliveryPassResult(int Delivered, int OutOfStock, int Skipped)
{
    public bool AnyProgress => Delivered > 0 || OutOfStock > 0;
}
