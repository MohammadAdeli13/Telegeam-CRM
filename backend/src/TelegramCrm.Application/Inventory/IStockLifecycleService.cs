using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Application.Inventory;

/// <summary>
/// The one place that reacts to a product stock change (v0.6.0 §4). Every writer — merchant stock adjustment,
/// order placement, cancelled-order restore, digital-code delivery — funnels through here so the
/// back-in-stock trigger and the low-stock / out-of-stock seller state machine cannot be bypassed by a new code
/// path.
/// </summary>
public interface IStockLifecycleService
{
    /// <summary>
    /// Applies the v0.6.0 stock transition rules for one product.
    /// </summary>
    /// <param name="productId">Product of the caller's current tenant scope.</param>
    /// <param name="previousStock">Stock before the write, measured by the caller (set-based updates bypass tracking).</param>
    /// <param name="newStock">Stock after the write; equal to <paramref name="previousStock"/> is a no-op.</param>
    /// <param name="movementSource">Ledger source of the write, when the caller records one; purely informational here.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <param name="variantId">Variant whose stock changed (v0.7.0 §2.2), when <paramref name="previousStock"/>/<paramref name="newStock"/>
    /// bracket the <b>variant</b> row. <c>null</c> (the legacy product-level write) keeps the v0.6.0 behaviour
    /// byte-identical; a non-null value evaluates the variant-level transition and re-derives the previous
    /// aggregate (sum of active variant stocks) for the product-level machine.</param>
    /// <param name="skipChannelSync">v0.8.3: when <c>true</c> the caller already bumped <c>Products.ChannelRevision</c>
    /// and queued the caption update for this operation, so this hook must not bump a second time (one bump and one
    /// outbox row per product-affecting write).</param>
    /// <remarks>
    /// Must run **inside the caller's transaction and before the caller's <c>SaveChangesAsync</c>**: the
    /// notification rows it stages are committed atomically with the stock change, so a customer can never be
    /// told «موجود شد» for stock that failed to persist.
    /// </remarks>
    Task TrackChangeAsync(
        Guid productId,
        int previousStock,
        int newStock,
        StockMovementSource? movementSource,
        CancellationToken cancellationToken,
        Guid? variantId = null,
        bool skipChannelSync = false);
}
