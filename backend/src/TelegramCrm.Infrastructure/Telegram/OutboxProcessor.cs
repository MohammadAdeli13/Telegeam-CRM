using System.Globalization;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Digital;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Application.Orders;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Application.Telegram.Payloads;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.Infrastructure.Telegram;

/// <summary>
/// Reads undelivered <see cref="OutboxMessage"/> rows and dispatches Telegram notifications
/// asynchronously with retry tracking (contract v1.2 §1.7, §3.5).
/// </summary>
public sealed partial class OutboxProcessor
{
    /// <summary>
    /// Terminal error code recorded on a «موجود شد» reminder whose payload carries no usable chat id (ADR-0020 D4).
    /// </summary>
    private const string _backInStockNoChatError = "back_in_stock_no_chat";

    /// <summary>Upper bound for the direct-message retry backoff (the schedule doubles from the base).</summary>
    private const double _maxDirectRetryDelaySeconds = 900;

    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ITelegramBotSender _sender;
    private readonly IClock _clock;
    private readonly TelegramBotOptions _options;
    private readonly MiniAppLinkBuilder _miniAppLinks;
    private readonly ILogger<OutboxProcessor> _logger;

    public OutboxProcessor(
        IServiceScopeFactory scopeFactory,
        ITelegramBotSender sender,
        IClock clock,
        IOptions<TelegramBotOptions> options,
        MiniAppLinkBuilder miniAppLinks,
        ILogger<OutboxProcessor> logger)
    {
        _scopeFactory = scopeFactory;
        _sender = sender;
        _clock = clock;
        _options = options.Value;
        _miniAppLinks = miniAppLinks;
        _logger = logger;
    }

    /// <summary>Processes one batch of pending outbox messages and returns how many were delivered.</summary>
    public async Task<int> ProcessBatchAsync(CancellationToken cancellationToken = default)
    {
        using var scope = _scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var pending = await db.OutboxMessages
            .Where(m => m.ProcessedAt == null
                && (m.Attempts < _options.OutboxMaxAttempts
                    || ((m.Type == OutboxEventTypes.ChannelPostPublish || m.Type == OutboxEventTypes.ChannelPostUpdate)
                        && m.Attempts < ChannelPublishRules.MaxAttempts))
                && m.OccurredAt <= _clock.UtcNow
                && m.NextAttemptAt <= _clock.UtcNow)
            .OrderBy(m => m.OccurredAt)
            .Take(_options.OutboxBatchSize)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        if (pending.Count == 0)
        {
            return 0;
        }

        var delivered = 0;

        foreach (var message in pending)
        {
            var now = _clock.UtcNow;
            message.Attempts++;
            message.UpdatedAt = now;

            try
            {
                var terminalError = await DispatchAsync(scope.ServiceProvider, message, cancellationToken)
                    .ConfigureAwait(false);

                if (terminalError is not null)
                {
                    // The delivery can never succeed (revoked rights, unusable configuration, exhausted retries):
                    // mark it processed so the poller stops picking it up, and keep the code for the merchant.
                    message.ProcessedAt = _clock.UtcNow;
                    message.LastError = terminalError;
                    LogOutboxDeliveryAbandoned(message.Id, message.Type, terminalError);

                    // ADR-0020 D4: a customer who never got the DM must not stay «notified» forever — the claim the
                    // producer took is handed back so the next restock (or a fresh subscribe) can try again.
                    await ReleaseBackInStockWaiterAsync(db, message, terminalError, cancellationToken)
                        .ConfigureAwait(false);
                    continue;
                }

                message.ProcessedAt = now;
                message.LastError = null;
                delivered++;
            }
#pragma warning disable CA1031
            catch (Exception ex)
#pragma warning restore CA1031
            {
                // A channel or direct-message failure is recorded as its stable code (what the merchant sees through
                // GET posts / the outbox row), never as a raw Bot API message — the upstream exception carries the
                // request URL, which contains the bot token. Anything else keeps recording the exception message.
                var domainError = ex as DomainException;
                message.LastError = domainError?.Code ?? Truncate(ex.Message, 2000);
                LogOutboxDeliveryFailed(ex, message.Id, message.Type, message.Attempts);

                // A permanent Bot API refusal (bot blocked / chat invalid) can never succeed: abandoning on the first
                // one stops the poller from spending the whole retry budget — and five Bot API round trips — on a
                // send Telegram will refuse again, and hands the «موجود شد» claim straight back (ADR-0020 D4).
                if (domainError is not null && TelegramDirectMessageErrors.IsPermanent(domainError.Code))
                {
                    message.ProcessedAt = _clock.UtcNow;
                    LogOutboxDeliveryAbandoned(message.Id, message.Type, domainError.Code);
                    await ReleaseBackInStockWaiterAsync(db, message, domainError.Code, cancellationToken)
                        .ConfigureAwait(false);
                    continue;
                }

                // Only the channel deliveries used to back off; every other event type retried on the very next poll,
                // so its five attempts were gone within one poll window — a brief Telegram outage or a 429 burst
                // burned the whole budget and, with it, the claimed reminder. Direct messages back off too now.
                if (IsChannelDelivery(message.Type) &&
                    ChannelPublishRules.RetryDelayAfter(message.Attempts) is { } channelDelay)
                {
                    message.NextAttemptAt = _clock.UtcNow + channelDelay;
                }
                else if (!IsChannelDelivery(message.Type) &&
                         DirectMessageRetryDelayAfter(message.Attempts) is { } directDelay)
                {
                    message.NextAttemptAt = _clock.UtcNow + directDelay;
                }

                // Telegram's own 429 answer wins over our exponential guess: honouring retry_after is the difference
                // between one lost poll and five attempts spent on a chat that is still rate limited.
                if (ex is TelegramRateLimitedException { RetryAfterSeconds: > 0 } rateLimited)
                {
                    var wait = TimeSpan.FromSeconds(Math.Min(rateLimited.RetryAfterSeconds, (int)_maxDirectRetryDelaySeconds));
                    var earliest = _clock.UtcNow + wait;
                    if (message.NextAttemptAt < earliest)
                    {
                        message.NextAttemptAt = earliest;
                    }
                }

                // The retry budget is gone: the row will never be picked up again, so the waiter it was holding has
                // to be released here — nothing else runs for this message afterwards.
                if (!IsChannelDelivery(message.Type) && message.Attempts >= _options.OutboxMaxAttempts)
                {
                    await ReleaseBackInStockWaiterAsync(db, message, message.LastError!, cancellationToken)
                        .ConfigureAwait(false);
                }
            }
        }

        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        return delivered;
    }

    private Task<string?> DispatchAsync(IServiceProvider services, OutboxMessage message, CancellationToken cancellationToken) =>
        message.Type switch
        {
            OutboxEventTypes.OrderPlaced => AsDelivered(DispatchOrderPlacedAsync(message.Payload, cancellationToken)),
            OutboxEventTypes.OrderStatusChanged => AsDelivered(DispatchOrderStatusChangedAsync(message.Payload, cancellationToken)),
            OutboxEventTypes.OrderReceiptSubmitted => AsDelivered(DispatchReceiptSubmittedAsync(message.Payload, cancellationToken)),
            OutboxEventTypes.OrderPaymentReviewed => AsDelivered(DispatchPaymentReviewedAsync(message.Payload, cancellationToken)),
            OutboxEventTypes.OrderPaymentReminder => AsDelivered(DispatchPaymentReminderAsync(message.Payload, cancellationToken)),
            OutboxEventTypes.BotReply => AsDelivered(DispatchBotReplyAsync(message.Payload, cancellationToken)),
            OutboxEventTypes.ChannelIngest => AsDelivered(DispatchChannelIngestAsync(services, message.Payload, cancellationToken)),
            OutboxEventTypes.ChannelPostPublish => DispatchChannelPostPublishAsync(services, message, cancellationToken),
            OutboxEventTypes.ChannelPostUpdate => DispatchChannelPostUpdateAsync(services, message, cancellationToken),
            OutboxEventTypes.BackInStockAvailable => DispatchBackInStockAvailableAsync(message.Payload, cancellationToken),
            OutboxEventTypes.LowStockAlert => AsDelivered(DispatchStockAlertAsync(message.Payload, isOutOfStock: false, cancellationToken)),
            OutboxEventTypes.OutOfStockAlert => AsDelivered(DispatchStockAlertAsync(message.Payload, isOutOfStock: true, cancellationToken)),
            DigitalOutboxEvents.Ready => AsDelivered(DispatchDigitalReadyAsync(services, message.Payload, cancellationToken)),
            DigitalOutboxEvents.OutOfStock => AsDelivered(DispatchDigitalOutOfStockAsync(message.Payload, cancellationToken)),
            _ => AsDelivered(HandleUnknownType(message)),
        };

    /// <summary>
    /// Adapts a dispatcher that has no give-up condition (every legacy event type) to the terminal-error contract:
    /// they throw to retry and return to succeed, and never ask to stop early.
    /// </summary>
    private static async Task<string?> AsDelivered(Task dispatch)
    {
        await dispatch.ConfigureAwait(false);
        return null;
    }

    /// <summary>
    /// Delivers a queued publish. Returns the terminal error code — and only that — when the delivery can never
    /// succeed (revoked rights, unusable configuration, exhausted attempts), so the processor stops retrying while
    /// keeping the reason for the merchant (v0.4.0-contract §5.2).
    /// </summary>
    private static async Task<string?> DispatchChannelPostPublishAsync(
        IServiceProvider services,
        OutboxMessage message,
        CancellationToken cancellationToken)
    {
        var payload = JsonSerializer.Deserialize<ChannelPostPublishOutboxPayload>(message.Payload, _json)
            ?? throw new InvalidOperationException("Invalid ChannelPostPublishOutboxPayload.");

        var worker = services.GetRequiredService<ChannelPostWorker>();
        var result = await worker
            .PublishAsync(payload.ProductId, payload.Revision, message.Attempts, message.LastError, cancellationToken)
            .ConfigureAwait(false);
        return result.Terminal ? result.TerminalError ?? "channel_send_failed" : null;
    }

    private static async Task<string?> DispatchChannelPostUpdateAsync(
        IServiceProvider services,
        OutboxMessage message,
        CancellationToken cancellationToken)
    {
        var payload = JsonSerializer.Deserialize<ChannelPostUpdateOutboxPayload>(message.Payload, _json)
            ?? throw new InvalidOperationException("Invalid ChannelPostUpdateOutboxPayload.");

        var worker = services.GetRequiredService<ChannelPostWorker>();
        var result = await worker
            .UpdateCaptionAsync(
                payload.ProductId,
                payload.Revision,
                payload.CaptionHash,
                message.Attempts,
                message.LastError,
                cancellationToken)
            .ConfigureAwait(false);
        return result.Terminal ? result.TerminalError ?? "channel_send_failed" : null;
    }

    private static bool IsChannelDelivery(string type) =>
        type is OutboxEventTypes.ChannelPostPublish or OutboxEventTypes.ChannelPostUpdate;

    private static string Truncate(string value, int maxLength) =>
        value.Length > maxLength ? value[..maxLength] : value;

    /// <summary>
    /// Backoff between direct-message retries: base, 2×base, 4×base, 8×base … capped at 15 minutes. Direct messages
    /// used to retry on the very next poll, so the five-attempt budget — and the claimed «موجود شد» reminder riding on
    /// it — was burned inside ~25 s whenever Telegram had a brief outage or a 429 burst. A zero base disables the
    /// backoff (the test host drives the queue by hand).
    /// </summary>
    private TimeSpan? DirectMessageRetryDelayAfter(int attempts)
    {
        var baseSeconds = Math.Max(0, _options.OutboxRetryBaseDelaySeconds);
        if (baseSeconds == 0 || attempts < 1)
        {
            return null;
        }

        var seconds = Math.Min(baseSeconds * Math.Pow(2, attempts - 1), _maxDirectRetryDelaySeconds);
        return TimeSpan.FromSeconds(seconds);
    }

    /// <summary>Finalises a channel draft; the consumer is tenant-blind, so the draft carries its tenant.</summary>
    private static async Task DispatchChannelIngestAsync(
        IServiceProvider services,
        string rawPayload,
        CancellationToken cancellationToken)
    {
        var payload = JsonSerializer.Deserialize<ChannelIngestOutboxPayload>(rawPayload, _json)
            ?? throw new InvalidOperationException("Invalid ChannelIngestOutboxPayload.");

        var finalizer = services.GetRequiredService<ChannelDraftFinalizer>();
        await finalizer.FinalizeAsync(payload.DraftId, cancellationToken).ConfigureAwait(false);
    }

    private async Task DispatchOrderPlacedAsync(string rawPayload, CancellationToken cancellationToken)
    {
        var payload = JsonSerializer.Deserialize<OrderPlacedOutboxPayload>(rawPayload, _json)
            ?? throw new InvalidOperationException("Invalid OrderPlacedOutboxPayload.");

        var isPersian = string.Equals(payload.ShopLanguage, "fa", StringComparison.OrdinalIgnoreCase);
        var orderLabel = FormatOrderLabel(payload.OrderId, payload.OrderNumber);
        var formattedAmount = FormatAmount(payload.TotalAmount, payload.Currency, isPersian);
        var customerLabel = string.IsNullOrWhiteSpace(payload.CustomerDisplayName)
            ? payload.CustomerTelegramUserId.ToString(CultureInfo.InvariantCulture)
            : payload.CustomerDisplayName;

        var text = isPersian
            ? $"سفارش جدید #{orderLabel} در {payload.ShopName}\nمشتری: {customerLabel}\n" +
              $"تعداد اقلام: {payload.ItemCount}\nمبلغ کل: {formattedAmount}"
            : $"New order #{orderLabel} in {payload.ShopName}\nCustomer: {customerLabel}\n" +
              $"Items: {payload.ItemCount}\nTotal: {formattedAmount}";

        if (!string.IsNullOrWhiteSpace(payload.ShippingMethodName))
        {
            text += isPersian
                ? $"\nروش ارسال: {payload.ShippingMethodName}"
                : $"\nShipping: {payload.ShippingMethodName}";
        }

        foreach (var merchantChatId in payload.MerchantTelegramUserIds.Where(id => id > 0))
        {
            await _sender.SendMessageAsync(merchantChatId, text, cancellationToken).ConfigureAwait(false);
        }
    }

    private async Task DispatchOrderStatusChangedAsync(string rawPayload, CancellationToken cancellationToken)
    {
        var payload = JsonSerializer.Deserialize<OrderStatusChangedOutboxPayload>(rawPayload, _json)
            ?? throw new InvalidOperationException("Invalid OrderStatusChangedOutboxPayload.");

        if (payload.CustomerTelegramUserId <= 0)
        {
            return;
        }

        var isPersian = string.Equals(payload.ShopLanguage, "fa", StringComparison.OrdinalIgnoreCase);
        var orderLabel = FormatOrderLabel(payload.OrderId, payload.OrderNumber);
        var statusLabel = FormatOrderStatus(payload.ToStatus, isPersian);
        var text = isPersian
            ? $"وضعیت سفارش #{orderLabel} در فروشگاه {payload.ShopName} به «{statusLabel}» تغییر یافت."
            : $"Your order #{orderLabel} in {payload.ShopName} is now '{statusLabel}'.";

        if (!string.IsNullOrWhiteSpace(payload.CarrierName))
        {
            text += isPersian
                ? $"\nشرکت حمل‌ونقل: {payload.CarrierName}"
                : $"\nCarrier: {payload.CarrierName}";
        }

        if (!string.IsNullOrWhiteSpace(payload.TrackingCode))
        {
            text += isPersian
                ? $"\nکد رهگیری: {payload.TrackingCode}"
                : $"\nTracking code: {payload.TrackingCode}";
        }

        var localizedReason = FormatTransitionReason(payload.Reason, isPersian);
        if (!string.IsNullOrWhiteSpace(localizedReason))
        {
            text += isPersian ? $"\nتوضیح: {localizedReason}" : $"\nNote: {localizedReason}";
        }

        await _sender
            .SendMessageAsync(payload.CustomerTelegramUserId, text, cancellationToken)
            .ConfigureAwait(false);
    }

    private async Task DispatchReceiptSubmittedAsync(string rawPayload, CancellationToken cancellationToken)
    {
        var payload = JsonSerializer.Deserialize<OrderReceiptSubmittedOutboxPayload>(rawPayload, _json)
            ?? throw new InvalidOperationException("Invalid OrderReceiptSubmittedOutboxPayload.");

        var isPersian = string.Equals(payload.ShopLanguage, "fa", StringComparison.OrdinalIgnoreCase);
        var orderLabel = FormatOrderLabel(payload.OrderId, payload.OrderNumber);
        var formattedAmount = FormatAmount(payload.TotalAmount, payload.Currency, isPersian);
        var customerLabel = string.IsNullOrWhiteSpace(payload.CustomerDisplayName)
            ? "-"
            : payload.CustomerDisplayName;

        var text = isPersian
            ? $"فیش واریزی جدید برای سفارش #{orderLabel} در {payload.ShopName} ارسال شد.\n" +
              $"مشتری: {customerLabel}\nمبلغ: {formattedAmount}\n" +
              "لطفاً پس از بررسی واریز در همراه بانک، فیش را در پنل تأیید یا رد کنید."
            : $"New payment receipt submitted for order #{orderLabel} in {payload.ShopName}.\n" +
              $"Customer: {customerLabel}\nAmount: {formattedAmount}\n" +
              "Please verify the transfer in your bank app before approving.";

        foreach (var merchantChatId in payload.MerchantTelegramUserIds.Where(id => id > 0))
        {
            await _sender.SendMessageAsync(merchantChatId, text, cancellationToken).ConfigureAwait(false);
        }
    }

    private async Task DispatchPaymentReviewedAsync(string rawPayload, CancellationToken cancellationToken)
    {
        var payload = JsonSerializer.Deserialize<OrderPaymentReviewedOutboxPayload>(rawPayload, _json)
            ?? throw new InvalidOperationException("Invalid OrderPaymentReviewedOutboxPayload.");

        if (payload.CustomerTelegramUserId <= 0)
        {
            return;
        }

        var isPersian = string.Equals(payload.ShopLanguage, "fa", StringComparison.OrdinalIgnoreCase);
        var orderLabel = FormatOrderLabel(payload.OrderId, payload.OrderNumber);
        var confirmedLabel = FormatOrderStatus("Confirmed", isPersian);

        string text;
        if (payload.Approved)
        {
            text = isPersian
                ? payload.AutoConfirmed
                    ? $"پرداخت سفارش #{orderLabel} در {payload.ShopName} تأیید شد؛ وضعیت سفارش شما اکنون «{confirmedLabel}» است."
                    : $"پرداخت سفارش #{orderLabel} در {payload.ShopName} تأیید شد."
                : payload.AutoConfirmed
                    ? $"Payment for order #{orderLabel} in {payload.ShopName} was verified and your order is now Confirmed."
                    : $"Payment for order #{orderLabel} in {payload.ShopName} was verified.";
        }
        else
        {
            text = isPersian
                ? $"فیش واریزی سفارش #{orderLabel} در {payload.ShopName} تأیید نشد. لطفاً فیش صحیح را مجدداً ارسال کنید."
                : $"The payment receipt for order #{orderLabel} in {payload.ShopName} was rejected. Please upload a valid receipt.";

            if (!string.IsNullOrWhiteSpace(payload.Reason))
            {
                text += isPersian ? $"\nدلیل: {payload.Reason}" : $"\nReason: {payload.Reason}";
            }
        }

        await _sender
            .SendMessageAsync(payload.CustomerTelegramUserId, text, cancellationToken)
            .ConfigureAwait(false);
    }

    private async Task DispatchPaymentReminderAsync(string rawPayload, CancellationToken cancellationToken)
    {
        var payload = JsonSerializer.Deserialize<OrderPaymentReminderOutboxPayload>(rawPayload, _json)
            ?? throw new InvalidOperationException("Invalid OrderPaymentReminderOutboxPayload.");

        // Orders created before a customer was linked (or a deleted chat) carry a non-positive id: nothing to send.
        if (payload.CustomerTelegramUserId <= 0)
        {
            return;
        }

        // A claimed reminder can be dispatched long after the claim (backlog, retry, worker pause), so the
        // state is re-read in the payload's own tenant before any message goes out: a receipt submitted, a
        // merchant decision or an expiry that already ran must not be followed by "upload it in N minutes".
        using (var scope = _scopeFactory.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();
            var stillAwaitingReceipt = await db.Orders
                .IgnoreQueryFilters()
                .AnyAsync(
                    order =>
                        order.Id == payload.OrderId
                        && order.TenantId == payload.TenantId
                        && order.Status == OrderStatus.Pending
                        && order.PaymentExpiresAt > _clock.UtcNow,
                    cancellationToken)
                .ConfigureAwait(false);

            if (!stillAwaitingReceipt)
            {
                LogPaymentReminderSkipped(payload.OrderId);
                return;
            }
        }

        var isPersian = string.Equals(payload.ShopLanguage, "fa", StringComparison.OrdinalIgnoreCase);
        var orderLabel = FormatOrderLabel(payload.OrderId, payload.OrderNumber);
        var formattedAmount = FormatAmount(payload.TotalAmount, payload.Currency, isPersian);
        var remainingMinutes = PaymentReminderWindow
            .RemainingMinutes(payload.PaymentExpiresAt, _clock.UtcNow)
            .ToString(CultureInfo.InvariantCulture);

        // Plain text only (no parse_mode), so shop and product names are interpolated raw, exactly like the other
        // plain-text dispatchers — no HTML escaping is needed and none is sent.
        var text = isPersian
            ? $"مهلت ارسال فیش واریزی سفارش #{orderLabel} در {payload.ShopName} تا {remainingMinutes} دقیقه دیگر به پایان می‌رسد.\n" +
              $"مبلغ: {formattedAmount}\n" +
              "برای جلوگیری از لغو سفارش، فیش واریزی را از دکمه زیر ارسال کنید."
            : $"The receipt window for order #{orderLabel} in {payload.ShopName} closes in {remainingMinutes} minute(s).\n" +
              $"Amount: {formattedAmount}\n" +
              "Upload your receipt from the button below to keep the order from being cancelled.";

        var shopLink = _miniAppLinks.BuildShopLink(payload.ShopSlug);
        if (!string.IsNullOrWhiteSpace(shopLink))
        {
            await _sender
                .SendUrlButtonAsync(
                    payload.CustomerTelegramUserId,
                    text,
                    isPersian ? "ارسال فیش" : "Upload receipt",
                    shopLink,
                    cancellationToken)
                .ConfigureAwait(false);
        }
        else
        {
            // A mis-configured Mini App (no bot username / short name) still gets the reminder as plain text.
            await _sender
                .SendMessageAsync(payload.CustomerTelegramUserId, text, cancellationToken)
                .ConfigureAwait(false);
        }
    }

    private async Task DispatchBotReplyAsync(string rawPayload, CancellationToken cancellationToken)
    {
        var payload = JsonSerializer.Deserialize<BotReplyOutboxPayload>(rawPayload, _json)
            ?? throw new InvalidOperationException("Invalid BotReplyOutboxPayload.");

        if (!string.IsNullOrWhiteSpace(payload.ButtonText) && !string.IsNullOrWhiteSpace(payload.WebAppUrl))
        {
            await _sender
                .SendUrlButtonAsync(
                    payload.ChatId,
                    payload.Text,
                    payload.ButtonText,
                    payload.WebAppUrl,
                    cancellationToken)
                .ConfigureAwait(false);
        }
        else
        {
            await _sender
                .SendMessageAsync(payload.ChatId, payload.Text, cancellationToken)
                .ConfigureAwait(false);
        }
    }

    /// <summary>
    /// «موجود شد» reminder for one waiting customer (v0.6.0 §4, AC-13). The subscription was already claimed in the
    /// producing transaction, so a retry of this message cannot duplicate the DM beyond Telegram's own re-send;
    /// nothing is re-read here and no secret ever reaches the log.
    /// </summary>
    /// <returns>
    /// <c>null</c> once the DM is on its way, or the terminal error code when the payload can never be delivered —
    /// ADR-0020 D4: a non-positive <c>CustomerTelegramUserId</c> is a failure with a reason, never a silent success.
    /// </returns>
    private async Task<string?> DispatchBackInStockAvailableAsync(string rawPayload, CancellationToken cancellationToken)
    {
        var payload = JsonSerializer.Deserialize<BackInStockAvailableOutboxPayload>(rawPayload, _json)
            ?? throw new InvalidOperationException("Invalid BackInStockAvailableOutboxPayload.");

        if (payload.CustomerTelegramUserId <= 0)
        {
            LogBackInStockReminderWithoutChat(payload.ProductId, payload.SubscriptionId);
            return _backInStockNoChatError;
        }

        var isPersian = string.Equals(payload.ShopLanguage, "fa", StringComparison.OrdinalIgnoreCase);
        var formattedPrice = FormatAmount(payload.Price, payload.Currency, isPersian);

        // ADR-0020: the customer asked for this exact product, so the DM addresses them by name and then says the one
        // thing they are waiting for. A missing name (a legacy row, or a buyer with no customer record) drops the
        // greeting instead of shipping «سلام  عزیز».
        var customerName = payload.CustomerDisplayName?.Trim();
        var greeting = string.IsNullOrEmpty(customerName)
            ? string.Empty
            : isPersian
                ? $"سلام {customerName} عزیز،\n"
                : $"Hi {customerName},\n";

        // Plain text only (no parse_mode), exactly like every other DM dispatcher: shop and product names are
        // interpolated raw, so HTML-escaping them would surface `&amp;` to the customer.
        // v0.7.0 §2.8: a variant wait names the variant beside the product («Product — Label»); a product-level
        // wait (VariantLabel null) renders the pre-variant text byte-for-byte.
        var productDisplayName = string.IsNullOrWhiteSpace(payload.VariantLabel)
            ? payload.ProductName
            : $"{payload.ProductName} — {payload.VariantLabel}";
        var text = greeting + (isPersian
            ? $"محصول «{productDisplayName}» در فروشگاه «{payload.ShopName}» که منتظرش بودی دوباره موجود شد!\n" +
              $"قیمت: {formattedPrice}"
            : $"\"{productDisplayName}\" is back in stock at \"{payload.ShopName}\" — the one you were waiting for!\n" +
              $"Price: {formattedPrice}");

        var productLink = _miniAppLinks.BuildProductLink(payload.ShopSlug, payload.ProductId);
        if (!string.IsNullOrWhiteSpace(productLink))
        {
            await _sender
                .SendUrlButtonAsync(
                    payload.CustomerTelegramUserId,
                    text,
                    isPersian ? "مشاهده محصول" : "View product",
                    productLink,
                    cancellationToken)
                .ConfigureAwait(false);
            return null;
        }

        await _sender
            .SendMessageAsync(payload.CustomerTelegramUserId, text, cancellationToken)
            .ConfigureAwait(false);
        return null;
    }

    /// <summary>
    /// Hands a waiter's claim back after the reminder was abandoned (ADR-0020 D4). The customer never received the DM,
    /// so <c>NotifiedAtUtc</c> must return to <c>null</c>: otherwise <c>GetStatusAsync</c>/<c>SubscribeAsync</c> would
    /// report «notified» forever and the customer could not even re-subscribe. Writes with <c>ExecuteUpdate</c> and
    /// <c>IgnoreQueryFilters</c> — the poller has no tenant context, and a tracked entity would be rejected by the
    /// tenant guard.
    /// </summary>
    private async Task ReleaseBackInStockWaiterAsync(
        CrmDbContext db,
        OutboxMessage message,
        string reason,
        CancellationToken cancellationToken)
    {
        if (message.Type != OutboxEventTypes.BackInStockAvailable)
        {
            return;
        }

        BackInStockAvailableOutboxPayload? payload;
        try
        {
            payload = JsonSerializer.Deserialize<BackInStockAvailableOutboxPayload>(message.Payload, _json);
        }
        catch (JsonException)
        {
            // A row written by an older deployment (no SubscriptionId) or a corrupted payload has nothing to release.
            LogBackInStockWaiterNotReleased(message.Id, reason);
            return;
        }

        if (payload is null || payload.SubscriptionId == Guid.Empty)
        {
            LogBackInStockWaiterNotReleased(message.Id, reason);
            return;
        }

        var now = _clock.UtcNow;

        // The producer's claim can only be handed back while the customer is not waiting on something else. A
        // re-subscribe after the reminder was queued inserts a *new* pending row for the same
        // (tenant, product, user); clearing the old claim then would create two pending rows and the partial unique
        // index `UX_BackInStockSubscriptions_Tenant_Product_User_Pending` would reject the UPDATE — inside the
        // processor's catch block, which is exactly how a single poisoned row used to take the whole batch (and its
        // SaveChanges) down. The newer row already carries the customer's wish, so keeping the old claim is correct.
        var claim = await db.BackInStockSubscriptions
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(row => row.Id == payload.SubscriptionId)
            .Select(row => new { row.Id, row.TenantId, row.ProductId, row.UserId })
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        if (claim is null)
        {
            LogBackInStockWaiterNotReleased(message.Id, reason);
            return;
        }

        var alreadyWaiting = await db.BackInStockSubscriptions
            .IgnoreQueryFilters()
            .AnyAsync(
                row => row.Id != claim.Id
                    && row.TenantId == claim.TenantId
                    && row.ProductId == claim.ProductId
                    && row.UserId == claim.UserId
                    && row.NotifiedAtUtc == null,
                cancellationToken)
            .ConfigureAwait(false);

        if (alreadyWaiting)
        {
            LogBackInStockWaiterSuperseded(payload.SubscriptionId, reason);
            return;
        }

        try
        {
            var released = await db.BackInStockSubscriptions
                .IgnoreQueryFilters()
                .Where(row => row.Id == payload.SubscriptionId && row.NotifiedAtUtc != null)
                .ExecuteUpdateAsync(
                    setters => setters
                        .SetProperty(row => row.NotifiedAtUtc, (DateTimeOffset?)null)
                        .SetProperty(row => row.UpdatedAt, now),
                    cancellationToken)
                .ConfigureAwait(false);

            LogBackInStockWaiterReleased(payload.SubscriptionId, released, reason);
        }
#pragma warning disable CA1031
        catch (Exception ex)
#pragma warning restore CA1031
        {
            // Releasing is best-effort recovery; a failure here must never abort the batch before its SaveChanges, or
            // every other queued reminder would re-enter the queue on the next poll.
            LogBackInStockReleaseFailed(ex, payload.SubscriptionId, reason);
        }
    }

    /// <summary>
    /// Low-stock / out-of-stock alert to the shop owner(s) (v0.6.0 §4, AC-14). One message per owner; the
    /// anti-spam work happens in <c>StockLifecycleService</c> before this row is ever queued.
    /// </summary>
    private async Task DispatchStockAlertAsync(
        string rawPayload,
        bool isOutOfStock,
        CancellationToken cancellationToken)
    {
        var payload = JsonSerializer.Deserialize<StockAlertOutboxPayload>(rawPayload, _json)
            ?? throw new InvalidOperationException("Invalid StockAlertOutboxPayload.");

        if (payload.MerchantTelegramUserIds.Count == 0)
        {
            return;
        }

        var isPersian = string.Equals(payload.ShopLanguage, "fa", StringComparison.OrdinalIgnoreCase);
        var waiters = payload.BackInStockWaiterCount.ToString(CultureInfo.InvariantCulture);

        // v0.7.0 §2.8: a variant-level alert names the variant beside the product; a product-level alert
        // (VariantLabel null) renders the pre-variant text byte-for-byte.
        var productDisplayName = string.IsNullOrWhiteSpace(payload.VariantLabel)
            ? payload.ProductName
            : $"{payload.ProductName} — {payload.VariantLabel}";
        var text = (isPersian, isOutOfStock) switch
        {
            (true, true) =>
                $"«{productDisplayName}» در {payload.ShopName} ناموجود شد.\n" +
                $"تعداد مشتریان منتظر موجود شدن: {waiters}",
            (false, true) =>
                $"\"{productDisplayName}\" is out of stock at {payload.ShopName}.\n" +
                $"Customers waiting for it: {waiters}",
            (true, false) =>
                $"موجودی «{productDisplayName}» در {payload.ShopName} به {payload.Stock} رسید (حد هشدار: {payload.Threshold}).",
            (false, false) =>
                $"Stock of \"{productDisplayName}\" at {payload.ShopName} dropped to {payload.Stock} (threshold: {payload.Threshold}).",
        };

        var shopLink = _miniAppLinks.BuildShopLink(payload.ShopSlug);

        foreach (var ownerTelegramUserId in payload.MerchantTelegramUserIds)
        {
            if (ownerTelegramUserId <= 0)
            {
                continue;
            }

            if (!string.IsNullOrWhiteSpace(shopLink))
            {
                await _sender
                    .SendUrlButtonAsync(
                        ownerTelegramUserId,
                        text,
                        isPersian ? "مدیریت محصول" : "Manage product",
                        shopLink,
                        cancellationToken)
                    .ConfigureAwait(false);
                continue;
            }

            await _sender
                .SendMessageAsync(ownerTelegramUserId, text, cancellationToken)
                .ConfigureAwait(false);
        }
    }

    /// <summary>
    /// <c>digital.delivery.ready</c> (v0.6.0 §7.2): the buyer's codes/file have been claimed and committed, so the DM can
    /// be sent. The consumer re-reads the delivery rows in a fresh scope inside the payload's tenant — the code values
    /// never travelled through the outbox table.
    /// </summary>
    private static async Task DispatchDigitalReadyAsync(
        IServiceProvider services,
        string rawPayload,
        CancellationToken cancellationToken)
    {
        var payload = JsonSerializer.Deserialize<DigitalDeliveryReadyOutboxPayload>(rawPayload, _json)
            ?? throw new InvalidOperationException("Invalid DigitalDeliveryReadyOutboxPayload.");

        if (payload.DeliveryIds.Count == 0)
        {
            return;
        }

        using var scope = services.CreateScope();
        var notifier = scope.ServiceProvider.GetRequiredService<DigitalDeliveryNotifier>();

        await notifier
            .SendAsync(payload.TenantId, payload.DeliveryIds, cancellationToken)
            .ConfigureAwait(false);
    }

    /// <summary>
    /// <c>digital.delivery.out_of_stock</c> (v0.6.0 §3.4): an all-or-nothing claim could not be filled, so the shop has to
    /// restock the pool and retry from the order page. Plain text, one message per owner, same shape as the stock alerts.
    /// </summary>
    private async Task DispatchDigitalOutOfStockAsync(string rawPayload, CancellationToken cancellationToken)
    {
        var payload = JsonSerializer.Deserialize<DigitalDeliveryOutOfStockOutboxPayload>(rawPayload, _json)
            ?? throw new InvalidOperationException("Invalid DigitalDeliveryOutOfStockOutboxPayload.");

        if (payload.MerchantTelegramUserIds.Count == 0)
        {
            return;
        }

        var isPersian = string.Equals(payload.ShopLanguage, "fa", StringComparison.OrdinalIgnoreCase);
        var orderLabel = FormatOrderLabel(payload.OrderId, payload.OrderNumber);
        var quantity = payload.Quantity.ToString(CultureInfo.InvariantCulture);
        var free = payload.FreeCodeCount.ToString(CultureInfo.InvariantCulture);

        var text = isPersian
            ? $"تحویل دیجیتال سفارش {orderLabel} انجام نشد: کد کافی برای «{payload.ProductName}» موجود نیست.\n" +
              $"نیاز: {quantity} کد — موجود: {free}\n" +
              "کد جدید اضافه کنید و از صفحه سفارش «تکمیل/ارسال مجدد تحویل» را بزنید."
            : $"Digital delivery for order {orderLabel} is blocked: not enough codes for \"{payload.ProductName}\".\n" +
              $"Needed: {quantity} — free: {free}\n" +
              "Add codes, then use \"Complete / resend delivery\" on the order.";

        var shopLink = _miniAppLinks.BuildShopLink(payload.ShopSlug);

        foreach (var ownerTelegramUserId in payload.MerchantTelegramUserIds)
        {
            if (ownerTelegramUserId <= 0)
            {
                continue;
            }

            if (!string.IsNullOrWhiteSpace(shopLink))
            {
                await _sender
                    .SendUrlButtonAsync(
                        ownerTelegramUserId,
                        text,
                        isPersian ? "مدیریت سفارش" : "Manage order",
                        shopLink,
                        cancellationToken)
                    .ConfigureAwait(false);
                continue;
            }

            await _sender
                .SendMessageAsync(ownerTelegramUserId, text, cancellationToken)
                .ConfigureAwait(false);
        }
    }

    private Task HandleUnknownType(OutboxMessage message)
    {
        LogUnknownOutboxType(message.Id, message.Type);
        return Task.CompletedTask;
    }

    public static string FormatOrderLabel(Guid orderId, int orderNumber) =>
        orderNumber > 0
            ? orderNumber.ToString(CultureInfo.InvariantCulture)
            : orderId.ToString("N")[..8].ToUpperInvariant();

    public static string FormatOrderStatus(string status, bool isPersian)
    {
        if (!isPersian)
        {
            return status;
        }

        return status switch
        {
            "Pending" => "در انتظار تأیید",
            "Confirmed" => "تأیید‌شده",
            "Preparing" => "در حال آماده‌سازی",
            "Shipped" => "ارسال‌شده",
            "Delivered" => "تحویل‌شده",
            "Cancelled" => "لغو‌شده",
            _ => status,
        };
    }

    public static string? FormatTransitionReason(string? reason, bool isPersian)
    {
        if (string.IsNullOrWhiteSpace(reason))
        {
            return null;
        }

        return reason switch
        {
            "payment_expired" => isPersian
                ? "مهلت ارسال فیش واریزی به پایان رسید."
                : "The payment window expired.",
            "auto_confirmed" or "payment_verified" => null,
            _ => reason,
        };
    }

    public static string FormatAmount(decimal amount, string currency, bool isPersian) =>
        CurrencyDisplay.FormatAmount(amount, currency, isPersian);

    [LoggerMessage(
        EventId = 2001,
        Level = LogLevel.Warning,
        Message = "Outbox delivery failed for message {MessageId} ({MessageType}), attempt {Attempts}.")]
    private partial void LogOutboxDeliveryFailed(Exception exception, Guid messageId, string messageType, int attempts);

    [LoggerMessage(
        EventId = 2002,
        Level = LogLevel.Warning,
        Message = "Ignoring unknown outbox message type '{MessageType}' on message {MessageId}.")]
    private partial void LogUnknownOutboxType(Guid messageId, string messageType);

    [LoggerMessage(
        EventId = 2004,
        Level = LogLevel.Information,
        Message = "Skipped the payment reminder for order {OrderId}: it is no longer awaiting a receipt.")]
    private partial void LogPaymentReminderSkipped(Guid orderId);

    [LoggerMessage(
        EventId = 2005,
        Level = LogLevel.Warning,
        Message = "Abandoned outbox message {MessageId} ({MessageType}) after a terminal failure: {ErrorCode}.")]
    private partial void LogOutboxDeliveryAbandoned(Guid messageId, string messageType, string errorCode);

    [LoggerMessage(
        EventId = 2006,
        Level = LogLevel.Warning,
        Message = "Back-in-stock reminder for product {ProductId} (subscription {SubscriptionId}) has no Telegram chat id; treating it as a terminal failure.")]
    private partial void LogBackInStockReminderWithoutChat(Guid productId, Guid subscriptionId);

    [LoggerMessage(
        EventId = 2007,
        Level = LogLevel.Warning,
        Message = "Released back-in-stock subscription {SubscriptionId} (rows: {Rows}, reason: {Reason}).")]
    private partial void LogBackInStockWaiterReleased(Guid subscriptionId, int rows, string reason);

    [LoggerMessage(
        EventId = 2008,
        Level = LogLevel.Warning,
        Message = "Could not release the back-in-stock subscription held by outbox message {MessageId} ({Reason}).")]
    private partial void LogBackInStockWaiterNotReleased(Guid messageId, string reason);

    [LoggerMessage(
        EventId = 2009,
        Level = LogLevel.Information,
        Message = "Kept the claim on back-in-stock subscription {SubscriptionId} ({Reason}): the customer already holds a newer pending subscription for the same product.")]
    private partial void LogBackInStockWaiterSuperseded(Guid subscriptionId, string reason);

    [LoggerMessage(
        EventId = 2010,
        Level = LogLevel.Error,
        Message = "Releasing back-in-stock subscription {SubscriptionId} failed ({Reason}); the batch continues so the other queued reminders are not blocked.")]
    private partial void LogBackInStockReleaseFailed(Exception exception, Guid subscriptionId, string reason);
}

/// <summary>Hosted background worker polling <see cref="OutboxProcessor"/>.</summary>
public sealed partial class OutboxWorker : BackgroundService
{
    private readonly OutboxProcessor _processor;
    private readonly TelegramBotOptions _options;
    private readonly ILogger<OutboxWorker> _logger;

    public OutboxWorker(
        OutboxProcessor processor,
        IOptions<TelegramBotOptions> options,
        ILogger<OutboxWorker> logger)
    {
        _processor = processor;
        _options = options.Value;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // A deployment with the worker off delivers nothing at all — no reminder, no order DM — and until now it said
        // nothing about it, so «the bot is quiet» looked identical to «there is nothing to send». Say it out loud.
        if (!_options.EnableOutboxWorker)
        {
            LogWorkerDisabled();
            return;
        }

        var interval = TimeSpan.FromSeconds(Math.Max(1, _options.OutboxPollingIntervalSeconds));
        LogWorkerStarted(interval.TotalSeconds, _options.OutboxMaxAttempts);
        using var timer = new PeriodicTimer(interval);

        while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false))
        {
            try
            {
                await _processor.ProcessBatchAsync(stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
#pragma warning disable CA1031
            catch (Exception ex)
#pragma warning restore CA1031
            {
                LogWorkerIterationFailed(ex);
            }
        }
    }

    [LoggerMessage(EventId = 2003, Level = LogLevel.Error, Message = "Outbox worker polling iteration failed.")]
    private partial void LogWorkerIterationFailed(Exception exception);

    [LoggerMessage(
        EventId = 2011,
        Level = LogLevel.Information,
        Message = "Outbox worker started (poll every {IntervalSeconds}s, {MaxAttempts} attempts per message).")]
    private partial void LogWorkerStarted(double intervalSeconds, int maxAttempts);

    [LoggerMessage(
        EventId = 2012,
        Level = LogLevel.Warning,
        Message = "Outbox worker is DISABLED (Telegram:EnableOutboxWorker=false): no queued Telegram message — order notifications, «موجود شد» reminders, seller stock alerts — will ever be delivered by this instance.")]
    private partial void LogWorkerDisabled();
}
