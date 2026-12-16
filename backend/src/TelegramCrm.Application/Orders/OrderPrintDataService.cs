using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Storefront;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Orders;

/// <summary>
/// Builds the document payload the merchant panel prints as an invoice / shipping label (v0.3.0-c §2.4).
/// </summary>
/// <remarks>
/// <para>
/// Read-only and all-or-nothing: a single unknown id fails the whole request with <c>404 order_not_found</c>,
/// because a half-printed batch of invoices is worse than none — the merchant cannot tell which one is
/// missing. The id set is tenant-filtered, so a foreign id is indistinguishable from an unknown one.
/// </para>
/// <para>
/// The seller block is not invented here: the name is <c>Tenant.Name</c>, the phone and street address are
/// the same <c>support_phone</c> / <c>shop_address</c> settings rows the public «About &amp; Support» block
/// projects (<see cref="StorefrontAboutProjection"/>), and the logo goes through
/// <see cref="IPublicMediaUrlBuilder"/> so an unusable key degrades to <c>null</c> instead of a broken image.
/// </para>
/// </remarks>
public sealed class OrderPrintDataService
{
    /// <summary>Upper bound of order ids accepted per request (v0.3.0-c §2.4).</summary>
    public const int MaxOrderIds = 50;

    private readonly IAppDbContext _db;
    private readonly ITenantContext _tenantContext;
    private readonly IPublicMediaUrlBuilder _media;

    public OrderPrintDataService(
        IAppDbContext db,
        ITenantContext tenantContext,
        IPublicMediaUrlBuilder media)
    {
        _db = db;
        _tenantContext = tenantContext;
        _media = media;
    }

    /// <summary>
    /// Returns the shop header plus one printable document per requested order, in request order.
    /// </summary>
    /// <param name="request">1..<see cref="MaxOrderIds"/> order ids; duplicates are printed once.</param>
    /// <param name="publicBaseUrl">Absolute public origin used to resolve the shop logo.</param>
    /// <param name="cancellationToken">Request cancellation token.</param>
    /// <exception cref="NotFoundException">
    /// <c>404 order_not_found</c> when any id is unknown or belongs to another tenant (identical response).
    /// </exception>
    public async Task<OrderPrintDataDto> BuildAsync(
        OrderPrintDataRequest request,
        string publicBaseUrl,
        CancellationToken cancellationToken = default)
    {
        var tenantId = RequireTenantId();
        var orderIds = Deduplicate(request.OrderIds);

        var orders = await _db.Orders
            .AsNoTracking()
            .Include(o => o.Customer)
            .Include(o => o.Items)
            .Where(o => orderIds.Contains(o.Id))
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        // Fail closed: one missing (or foreign) id means the caller's selection cannot be printed as asked.
        if (orders.Count != orderIds.Count)
        {
            var found = orders.Select(o => o.Id).ToHashSet();
            var missing = orderIds.First(id => !found.Contains(id));
            throw new NotFoundException("order_not_found", $"Order '{missing}' was not found.");
        }

        var tenant = await _db.Tenants
            .AsNoTracking()
            .FirstAsync(t => t.Id == tenantId, cancellationToken)
            .ConfigureAwait(false);

        var settings = await _db.ShopSettings
            .AsNoTracking()
            .Select(s => new { s.Key, s.Value })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var about = StorefrontAboutProjection.Project(
            settings.Select(s => new KeyValuePair<string, string>(s.Key, s.Value)));

        var logoUrl = await _media
            .BuildAbsoluteAsync(tenantId, tenant.LogoStoragePath, publicBaseUrl, cancellationToken)
            .ConfigureAwait(false);

        var byId = orders.ToDictionary(o => o.Id);
        var documents = orderIds
            .Select(id => Map(byId[id]))
            .ToList();

        return new OrderPrintDataDto(
            new PrintShopDto(tenant.Name, logoUrl, about.SupportPhone, about.ShopAddress),
            documents);
    }

    private static PrintOrderDto Map(Order order) =>
        new(
            order.Id,
            order.OrderNumber,
            order.PlacedAt.ToUniversalTime(),
            order.Status.ToString(),
            order.PaymentMethod.ToString(),
            order.PaymentStatus.ToString(),
            order.Customer?.DisplayName,
            order.RecipientName,
            order.RecipientPhone,
            order.ShippingProvince,
            order.ShippingCity,
            order.ShippingAddressSnapshot,
            order.ShippingPostalCode,
            order.ShippingMethodNameSnapshot,
            order.CarrierName,
            order.TrackingCode,
            order.SubtotalAmount,
            order.CouponDiscountAmount,
            order.CouponCode,
            order.ShippingAmount,
            order.TotalAmount,
            order.Currency,
            order.Note,
            order.Items
                .OrderBy(i => i.ProductNameSnapshot, StringComparer.Ordinal)
                .Select(i => new PrintOrderItemDto(
                    i.ProductNameSnapshot,
                    i.Quantity,
                    i.UnitPrice,
                    i.UnitPrice * i.Quantity,
                    i.VariantLabelSnapshot))
                .ToList());

    private Guid RequireTenantId() =>
        _tenantContext.TenantId is { } id && id != Guid.Empty
            ? id
            : throw new InvalidOperationException("OrderPrintDataService ran without a resolved tenant.");

    /// <summary>De-duplicates while preserving first-seen request order, so the printed stack matches the selection.</summary>
    private static List<Guid> Deduplicate(IReadOnlyList<Guid>? orderIds)
    {
        var unique = new List<Guid>(orderIds?.Count ?? 0);

        if (orderIds is null)
        {
            return unique;
        }

        var seen = new HashSet<Guid>();

        foreach (var id in orderIds)
        {
            if (seen.Add(id))
            {
                unique.Add(id);
            }
        }

        return unique;
    }
}
