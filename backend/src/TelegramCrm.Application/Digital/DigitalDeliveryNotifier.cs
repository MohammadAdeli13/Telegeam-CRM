using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;

namespace TelegramCrm.Application.Digital;

/// <summary>
/// Sends the buyer's delivery DM(s) for a set of <c>OrderDigitalDeliveries</c> rows (v0.6.0 §3.6). Shared by the
/// <c>digital.delivery.ready</c> outbox consumer and the «ارسال مجدد در تلگرام» endpoint so both render the same message.
/// </summary>
/// <remarks>
/// The rows are re-read from the database in the payload's own tenant instead of trusting whatever produced the outbox
/// row: a resend that runs minutes later must reflect the row as it is now, and a tenant id is always part of the
/// predicate. Code values are read here and only ever leave through the Telegram message — never through a log.
/// </remarks>
public sealed class DigitalDeliveryNotifier
{
    private readonly IAppDbContext _db;
    private readonly ITelegramBotSender _sender;
    private readonly MiniAppLinkBuilder _miniAppLinks;
    private readonly IFileStorageService _storage;

    public DigitalDeliveryNotifier(
        IAppDbContext db,
        ITelegramBotSender sender,
        MiniAppLinkBuilder miniAppLinks,
        IFileStorageService storage)
    {
        _db = db;
        _sender = sender;
        _miniAppLinks = miniAppLinks;
        _storage = storage;
    }

    /// <summary>
    /// Sends one DM per delivered row and returns how many messages went out. Rows that are no longer
    /// <see cref="DigitalDeliveryStatus.Delivered"/>, or whose order has no positive Telegram user id, are skipped.
    /// </summary>
    public async Task<int> SendAsync(Guid tenantId, IReadOnlyList<Guid> deliveryIds, CancellationToken cancellationToken = default)
    {
        if (deliveryIds.Count == 0)
        {
            return 0;
        }

        var deliveries = await _db.OrderDigitalDeliveries
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(d => d.TenantId == tenantId && deliveryIds.Contains(d.Id) && d.Status == DigitalDeliveryStatus.Delivered)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        if (deliveries.Count == 0)
        {
            return 0;
        }

        var orderIds = deliveries.Select(d => d.OrderId).Distinct().ToArray();
        var orders = await _db.Orders
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(o => o.TenantId == tenantId && orderIds.Contains(o.Id))
            .Select(o => new { o.Id, o.OrderNumber, o.CustomerId })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var customerIds = orders.Select(o => o.CustomerId).Distinct().ToArray();
        var telegramUserIds = await _db.Customers
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(c => c.TenantId == tenantId && customerIds.Contains(c.Id))
            .Select(c => new { c.Id, c.TelegramUserId })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var itemIds = deliveries.Select(d => d.OrderItemId).Distinct().ToArray();
        var itemNames = await _db.OrderItems
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(i => i.TenantId == tenantId && itemIds.Contains(i.Id))
            .Select(i => new { i.Id, i.ProductNameSnapshot })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var tenant = await _db.Tenants
            .AsNoTracking()
            .Where(t => t.Id == tenantId)
            .Select(t => new { t.Name, t.Slug, t.DefaultLanguage })
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        var shopName = tenant?.Name ?? "Shop";
        var shopLink = _miniAppLinks.BuildShopLink(tenant?.Slug);
        var language = tenant?.DefaultLanguage;
        var sent = 0;

        foreach (var delivery in deliveries)
        {
            var order = orders.FirstOrDefault(o => o.Id == delivery.OrderId);
            if (order is null)
            {
                continue;
            }

            var telegramUserId = telegramUserIds.FirstOrDefault(c => c.Id == order.CustomerId)?.TelegramUserId ?? 0;
            if (telegramUserId <= 0)
            {
                continue;
            }

            var items = ParseItems(delivery.DeliveredItemsJson).Select(item => item.Value).ToArray();
            var isFileAsset = delivery.DeliveryType == DigitalDeliveryType.FileAsset;
            var message = DigitalDeliveryMessageAssembler.Build(
                language,
                shopName,
                order.OrderNumber,
                itemNames.FirstOrDefault(i => i.Id == delivery.OrderItemId)?.ProductNameSnapshot ?? string.Empty,
                items,
                delivery.DeliveryNoteSnapshot,
                isFileAsset,
                shopLink);

            await SendAsync(telegramUserId, delivery, isFileAsset, message, cancellationToken).ConfigureAwait(false);
            sent++;
        }

        return sent;
    }

    /// <summary>Delivered items of one row, tolerant of legacy/partial JSON (a broken row must not stop the DM).</summary>
    public static IReadOnlyList<DeliveredItem> ParseItems(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return [];
        }

        try
        {
            return JsonSerializer.Deserialize<List<DeliveredItem>>(json, DigitalDeliveryService.Json) ?? [];
        }
        catch (JsonException)
        {
            return [];
        }
    }

    /// <summary>
    /// File assets are delivered as the document itself (<c>sendDocument</c>, v0.6.0 §5.7) with the assembled text as
    /// caption; codes and static text go out as a plain message with one Mini App <em>url</em> button. A file that
    /// cannot be read from storage falls back to the text message, so the buyer still gets the shop link instead of
    /// nothing.
    /// </summary>
    private async Task SendAsync(
        long telegramUserId,
        OrderDigitalDelivery delivery,
        bool isFileAsset,
        DigitalDeliveryMessage message,
        CancellationToken cancellationToken)
    {
        if (isFileAsset
            && !string.IsNullOrWhiteSpace(delivery.FileName)
            && !string.IsNullOrWhiteSpace(delivery.FileStoragePath))
        {
            try
            {
                var stream = await _storage
                    .OpenReadAsync(delivery.TenantId, delivery.FileStoragePath, cancellationToken)
                    .ConfigureAwait(false);

                if (stream is not null)
                {
                    await using (stream.ConfigureAwait(false))
                    {
                        await _sender.SendDocumentAsync(
                                telegramUserId,
                                delivery.FileName,
                                delivery.FileContentType ?? "application/octet-stream",
                                stream,
                                message.Text,
                                cancellationToken)
                            .ConfigureAwait(false);
                    }

                    return;
                }
            }
            catch (IOException)
            {
                // Missing/rotated file: degrade to the link message rather than failing the whole delivery.
            }
        }

        if (string.IsNullOrWhiteSpace(message.ButtonUrl) || string.IsNullOrWhiteSpace(message.ButtonText))
        {
            await _sender.SendMessageAsync(telegramUserId, message.Text, cancellationToken).ConfigureAwait(false);
            return;
        }

        await _sender
            .SendUrlButtonAsync(telegramUserId, message.Text, message.ButtonText, message.ButtonUrl, cancellationToken)
            .ConfigureAwait(false);
    }
}
