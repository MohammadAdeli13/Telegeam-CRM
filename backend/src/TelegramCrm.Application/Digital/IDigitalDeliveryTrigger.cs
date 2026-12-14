namespace TelegramCrm.Application.Digital;

/// <summary>
/// The seam the order pipeline uses to run a delivery pass the moment a payment is verified (v0.6.0 §3.3).
/// </summary>
/// <remarks>
/// <para>
/// Kept separate from <see cref="DigitalDeliveryService"/> so the order code depends on one small contract instead of the
/// whole engine, and so the paid path can be triggered from a place that has already committed its own transaction: a
/// delivery pass opens its own transaction (row locks + claim), and nesting that inside the payment transaction would
/// either fail or hold the code-pool lock for the whole review request.
/// </para>
/// <para>
/// Implementations must be idempotent: the same order can be passed in more than once (retry endpoint, buyer opening the
/// order, a replayed review), and the delivery ledger's unique index is the last line of defence, not the first.
/// </para>
/// </remarks>
public interface IDigitalDeliveryTrigger
{
    /// <summary>
    /// Runs one non-retrying delivery pass for a paid order. Out-of-stock is a normal outcome, not an error.
    /// </summary>
    Task<DigitalDeliveryPassResult> DeliverPaidOrderAsync(
        Guid tenantId,
        Guid orderId,
        CancellationToken cancellationToken = default);
}
