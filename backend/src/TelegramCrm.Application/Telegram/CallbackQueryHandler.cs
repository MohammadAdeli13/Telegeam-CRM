using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram.Payloads;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Telegram;

/// <summary>
/// Handles the one inline-keyboard interaction the product has: a buyer pressing «stop sending me ads» (or «start
/// again») under a campaign message (v0.6.0-contract §5.5, §5.6).
/// </summary>
/// <remarks>
/// <para>
/// <b>The payload is the tenant.</b> A <c>callback_query</c> arrives with no tenant context — no Host, no JWT, no
/// <c>/s/{slug}</c> path — so the button carries its own <c>co:{tenantId:N}</c> and the handler resolves the shop from
/// it, then the buyer from <c>(TenantId, From.Id)</c>. Trusting <c>From.Id</c> alone would let a buyer in one shop change
/// another shop's customer.
/// </para>
/// <para>
/// <b>The buyer always gets an answer.</b> Telegram shows a spinner on the button until <c>answerCallbackQuery</c>
/// arrives, and leaves a stale spinner forever if it never does. Every path — success, unknown customer, malformed
/// payload — answers; only malformed or unknown payloads skip the keyboard edit, because there is no keyboard to rewrite.
/// </para>
/// <para>
/// <b>Never log <c>callback_data</c>.</b> It is per-buyer state, and an exit button that ends up in a log is the kind of
/// detail that makes a privacy review fail.
/// </para>
/// </remarks>
public sealed partial class CallbackQueryHandler
{
    private readonly IAppDbContext _db;
    private readonly IClock _clock;
    private readonly ITelegramBotSender _sender;
    private readonly ILogger<CallbackQueryHandler> _logger;

    public CallbackQueryHandler(
        IAppDbContext db,
        IClock clock,
        ITelegramBotSender sender,
        ILogger<CallbackQueryHandler> logger)
    {
        _db = db;
        _clock = clock;
        _sender = sender;
        _logger = logger;
    }

    /// <summary>Processes one <c>callback_query</c>; never throws for buyer-supplied data.</summary>
    public async Task HandleAsync(TelegramWebhookCallbackQuery callback, CancellationToken cancellationToken = default)
    {
        var telegramUserId = callback.From?.Id;
        var chatId = callback.Message?.Chat?.Id ?? telegramUserId;
        var messageId = callback.Message?.MessageId;

        if (!CampaignPayloads.TryParse(callback.Data, out var tenantId, out var resubscribe))
        {
            // Unknown buttons (old messages, other bots' payloads, a fuzzer) are acknowledged and dropped. Editing the
            // keyboard here would confirm to the sender which payloads exist.
            LogUnknownCallback();
            await AnswerAsync(callback.Id, text: null, cancellationToken).ConfigureAwait(false);
            return;
        }

        if (telegramUserId is not { } fromId)
        {
            await AnswerAsync(callback.Id, text: null, cancellationToken).ConfigureAwait(false);
            return;
        }

        // The webhook runs with no resolved tenant, so the global filter would hide every row: both lookups are made
        // filterless and constrained explicitly instead.
        var tenant = await _db.Tenants
            .IgnoreQueryFilters()
            .AsNoTracking()
            .FirstOrDefaultAsync(t => t.Id == tenantId && t.IsActive, cancellationToken)
            .ConfigureAwait(false);

        if (tenant is null)
        {
            LogInactiveShop();
            await AnswerAsync(callback.Id, text: null, cancellationToken).ConfigureAwait(false);
            return;
        }

        var customer = await _db.Customers
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(
                c => c.TenantId == tenant.Id && c.TelegramUserId == fromId,
                cancellationToken)
            .ConfigureAwait(false);

        if (customer is null)
        {
            // A button pressed by someone the shop has never seen. Nothing to record; still ack so the spinner stops.
            LogUnknownCustomer(tenant.Id);
            await AnswerAsync(callback.Id, text: null, cancellationToken).ConfigureAwait(false);
            return;
        }

        var persian = !string.Equals(tenant.DefaultLanguage, "en", StringComparison.OrdinalIgnoreCase);
        var now = _clock.UtcNow;
        var nowOptedOut = !resubscribe;

        if (customer.MarketingOptOut != nowOptedOut)
        {
            customer.MarketingOptOut = nowOptedOut;
            customer.MarketingOptOutAtUtc = nowOptedOut ? now : null;
            customer.UpdatedAt = now;

            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

            LogOptOutFromButton(customer.Id, tenant.Id, nowOptedOut);
        }

        var confirmation = nowOptedOut
            ? (persian ? "✅ دیگر پیام تبلیغاتی دریافت نمی‌کنید." : "✅ You will no longer receive promotional messages.")
            : (persian ? "✅ پیام‌های تبلیغاتی از سر گرفته شد." : "✅ Promotional messages are back on.");

        await AnswerAsync(callback.Id, confirmation, cancellationToken).ConfigureAwait(false);

        if (chatId is not { } targetChat || messageId is not { } targetMessage)
        {
            return;
        }

        var markup = CampaignPayloads.BuildActionOnlyKeyboard(tenant.Id, nowOptedOut, persian);

        try
        {
            await _sender
                .EditMessageReplyMarkupAsync(targetChat, targetMessage, markup, cancellationToken)
                .ConfigureAwait(false);
        }
        catch (DomainException exception)
        {
            // The message may be older than the Bot API's edit window or already deleted. The opt-out itself is saved:
            // failing the webhook here would retry the whole update for no benefit.
            LogKeyboardEditFailed(exception.Code);
        }
    }

    private async Task AnswerAsync(string callbackQueryId, string? text, CancellationToken cancellationToken)
    {
        try
        {
            await _sender
                .AnswerCallbackQueryAsync(callbackQueryId, text, showAlert: false, cancellationToken)
                .ConfigureAwait(false);
        }
        catch (DomainException exception)
        {
            // An expired callback id answers 400. Nothing in the state change depends on this call.
            LogAnswerFailed(exception.Code);
        }
    }

    [LoggerMessage(
        EventId = 2305,
        Level = LogLevel.Information,
        Message = "Customer {CustomerId} of tenant {TenantId} set marketing opt-out to {OptOut} from a campaign button.")]
    private partial void LogOptOutFromButton(Guid customerId, Guid tenantId, bool optOut);

    [LoggerMessage(
        EventId = 2300,
        Level = LogLevel.Debug,
        Message = "Ignoring a callback_query whose payload is not a campaign opt-out.")]
    private partial void LogUnknownCallback();

    [LoggerMessage(
        EventId = 2301,
        Level = LogLevel.Debug,
        Message = "Ignoring a campaign opt-out for an inactive or unknown shop.")]
    private partial void LogInactiveShop();

    [LoggerMessage(
        EventId = 2302,
        Level = LogLevel.Information,
        Message = "Ignoring a campaign opt-out from a Telegram user with no customer row in tenant {TenantId}.")]
    private partial void LogUnknownCustomer(Guid tenantId);

    [LoggerMessage(
        EventId = 2303,
        Level = LogLevel.Warning,
        Message = "Could not rewrite the campaign keyboard after an opt-out ({Code}); the preference itself is saved.")]
    private partial void LogKeyboardEditFailed(string code);

    [LoggerMessage(
        EventId = 2304,
        Level = LogLevel.Warning,
        Message = "Could not answer a callback_query ({Code}).")]
    private partial void LogAnswerFailed(string code);
}
