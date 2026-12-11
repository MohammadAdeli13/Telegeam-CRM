using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using TelegramCrm.Application.Common;

namespace TelegramCrm.Api.Infrastructure;

/// <summary>
/// Answers the single question the Mini App gate needs for a storefront read: may this slug be served
/// to a plain browser (ADR-0015 §3.3)?
/// </summary>
/// <remarks>
/// <para>
/// The answer is cached for 60 s per slug, so a crawler burst costs at most one projection. A miss is a
/// single column read of one row: <c>Slug + IsActive</c> filtered, <c>AllowPublicWebCatalog</c> projected.
/// </para>
/// <para>
/// Fail-closed by construction: an unknown slug, an inactive shop, a disabled flag, or any resolver
/// exception all return <c>false</c>, and <c>false</c> is what makes the caller answer
/// <c>401 telegram_auth_required</c>. Failures are never cached, so a transient DB blip cannot pin a shop
/// closed for a minute.
/// </para>
/// </remarks>
public sealed partial class PublicCatalogGate
{
    /// <summary>How long a positive or negative answer is trusted.</summary>
    private static readonly TimeSpan _cacheLifetime = TimeSpan.FromSeconds(60);

    private const string _keyPrefix = "public-catalog:";

    private readonly IMemoryCache _cache;
    private readonly IAppDbContext _db;
    private readonly ILogger<PublicCatalogGate> _logger;

    public PublicCatalogGate(IMemoryCache cache, IAppDbContext db, ILogger<PublicCatalogGate> logger)
    {
        _cache = cache;
        _db = db;
        _logger = logger;
    }

    /// <summary>
    /// Returns <c>true</c> only when <paramref name="slug"/> is an active tenant whose owner opted into
    /// the public web catalog. Never throws for resolver failures.
    /// </summary>
    public async Task<bool> IsPublicAsync(string slug, CancellationToken cancellationToken)
    {
        var key = _keyPrefix + slug;

        if (_cache.TryGetValue<bool>(key, out var cached))
        {
            return cached;
        }

        bool allowed;

        try
        {
            allowed = await _db.Tenants
                .AsNoTracking()
                .Where(t => t.Slug == slug && t.IsActive)
                .Select(t => (bool?)t.AllowPublicWebCatalog)
                .FirstOrDefaultAsync(cancellationToken)
                .ConfigureAwait(false)
                ?? false;
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            // Deny, and do not cache the failure: the shop is not known to be closed, we just cannot tell.
            LogResolverFailure(exception, slug);
            return false;
        }

        _cache.Set(key, allowed, new MemoryCacheEntryOptions
        {
            AbsoluteExpirationRelativeToNow = _cacheLifetime,
            // Accounting weight ≈ one KiB per slug: the cache limit is shared with render documents, and
            // this stops an attacker spraying random slugs from filling it with deny answers.
            Size = 1024,
        });

        return allowed;
    }

    [LoggerMessage(
        EventId = 2201,
        Level = LogLevel.Warning,
        Message = "Public catalog gate could not resolve slug {Slug}; denying.")]
    private partial void LogResolverFailure(Exception exception, string slug);
}
