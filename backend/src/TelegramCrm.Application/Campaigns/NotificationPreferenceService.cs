using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Campaigns;

/// <summary>
/// The buyer's own switch for a shop's promotional messages (v0.6.0-contract §8.3 routes 28–29).
/// </summary>
/// <remarks>
/// <para>
/// Only the signed-in buyer's own <c>Customer</c> row is ever readable or writable here — never the merchant's customer
/// list, and never another tenant's row: the tenant comes from the resolved storefront slug and the customer from the
/// Telegram identity inside the validated <c>initData</c>.
/// </para>
/// <para>
/// The preference is the same column the «stop» button writes, so a buyer who opts out in chat sees the switch already
/// off in the Mini App, and flipping the switch makes the next campaign skip them.
/// </para>
/// </remarks>
public sealed partial class NotificationPreferenceService
{
    private readonly IAppDbContext _db;
    private readonly ITenantContext _tenantContext;
    private readonly ICurrentUser _currentUser;
    private readonly IClock _clock;
    private readonly ILogger<NotificationPreferenceService> _logger;

    public NotificationPreferenceService(
        IAppDbContext db,
        ITenantContext tenantContext,
        ICurrentUser currentUser,
        IClock clock,
        ILogger<NotificationPreferenceService> logger)
    {
        _db = db;
        _tenantContext = tenantContext;
        _currentUser = currentUser;
        _clock = clock;
        _logger = logger;
    }

    /// <summary>Route 28: whether this shop may send campaigns to this buyer.</summary>
    public async Task<NotificationPreferenceDto> GetAsync(CancellationToken cancellationToken)
    {
        var customer = await RequireCustomerAsync(cancellationToken).ConfigureAwait(false);
        return new NotificationPreferenceDto(customer.MarketingOptOut);
    }

    /// <summary>Route 29: flips the switch. Idempotent — writing the same value twice is not an error.</summary>
    public async Task<NotificationPreferenceDto> PatchAsync(
        NotificationPreferencePatchRequest request,
        CancellationToken cancellationToken)
    {
        var customer = await RequireCustomerAsync(cancellationToken).ConfigureAwait(false);

        if (customer.MarketingOptOut == request.MarketingOptOut)
        {
            return new NotificationPreferenceDto(customer.MarketingOptOut);
        }

        var now = _clock.UtcNow;
        customer.MarketingOptOut = request.MarketingOptOut;
        customer.MarketingOptOutAtUtc = request.MarketingOptOut ? now : null;
        customer.UpdatedAt = now;

        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        LogOptOutChanged(customer.Id, customer.MarketingOptOut);

        return new NotificationPreferenceDto(customer.MarketingOptOut);
    }

    private async Task<Domain.Entities.Customer> RequireCustomerAsync(CancellationToken cancellationToken)
    {
        _ = _tenantContext.TenantId
            ?? throw new UnauthorizedAccessException("The request has no resolved tenant.");

        var telegramUserId = _currentUser.TelegramUserId
            ?? throw new UnauthorizedAccessException("The caller has no Telegram identity.");

        // The global query filter already restricts this to the resolved shop; the identity comes from validated initData.
        return await _db.Customers
            .FirstOrDefaultAsync(c => c.TelegramUserId == telegramUserId, cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("customer_not_found", "The customer does not exist in this shop.");
    }

    [LoggerMessage(
        EventId = 2210,
        Level = LogLevel.Information,
        Message = "Customer {CustomerId} set marketing opt-out to {OptOut} from the Mini App.")]
    private partial void LogOptOutChanged(Guid customerId, bool optOut);
}
