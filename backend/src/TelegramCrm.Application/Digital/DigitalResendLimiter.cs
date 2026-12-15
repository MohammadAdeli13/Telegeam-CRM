using Microsoft.Extensions.Caching.Memory;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Digital;

/// <summary>
/// «ارسال مجدد در تلگرام» throttle (v0.6.0 §8.2 endpoint 18): at most three resends per order per customer per hour.
/// </summary>
/// <remarks>
/// Process-local on purpose — same pattern as <c>PublicCatalogGate</c>. The limit protects the shop's Telegram DM
/// reputation, not money, so a restart resetting the counters is acceptable; the number of mouth presses in an hour is
/// small enough that this never becomes a memory problem.
/// </remarks>
public sealed class DigitalResendLimiter
{
    /// <summary>Resends allowed inside <see cref="Window"/>.</summary>
    public const int MaxPerWindow = 3;

    public static readonly TimeSpan Window = TimeSpan.FromHours(1);

    private readonly IMemoryCache _cache;
    private readonly IClock _clock;

    public DigitalResendLimiter(IMemoryCache cache, IClock clock)
    {
        _cache = cache;
        _clock = clock;
    }

    /// <summary>
    /// Records one resend and returns normally, or throws <c>digital_resend_rate_limited</c> with <c>retryAfterSeconds</c>
    /// when the caller has already used its three. The key always includes the tenant and the order, so a limit can never
    /// spill across shops or orders.
    /// </summary>
    public void Record(Guid tenantId, Guid orderId, long telegramUserId)
    {
        var key = $"digital-resend:{tenantId:N}:{orderId:N}:{telegramUserId}";
        var now = _clock.UtcNow;

        var stamps = _cache.TryGetValue(key, out List<DateTimeOffset>? stored) && stored is not null
            ? stored
            : [];

        stamps.RemoveAll(stamp => now - stamp >= Window);

        if (stamps.Count >= MaxPerWindow)
        {
            var retryAfter = (int)Math.Ceiling((Window - (now - stamps[0])).TotalSeconds);
            throw new DomainException(
                "digital_resend_rate_limited",
                $"At most {MaxPerWindow} resends are allowed per hour for this order.",
                new Dictionary<string, object?> { ["retryAfterSeconds"] = Math.Max(1, retryAfter) });
        }

        stamps.Add(now);
        _cache.Set(key, stamps, new MemoryCacheEntryOptions
        {
            AbsoluteExpirationRelativeToNow = Window,
            Size = Math.Max(1, stamps.Count),
        });
    }
}
