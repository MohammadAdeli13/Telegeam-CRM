using System.Buffers.Text;
using System.Collections.Concurrent;
using System.Security.Cryptography;
using Microsoft.Extensions.Caching.Memory;
using TelegramCrm.Application.Common;

namespace TelegramCrm.Application.Digital;

/// <summary>
/// Everything a download token stands for. Deliberately does not contain the buyer, the code values or anything else the
/// reader cannot re-derive from the delivery row itself (§5.3).
/// </summary>
public sealed record StoredDigitalDownload(
    Guid TenantId,
    Guid OrderId,
    Guid DeliveryId,
    string FileName,
    string ContentType,
    string StoragePath,
    DateTimeOffset ExpiresAtUtc);

/// <summary>Process-wide store of short-lived download tokens (v0.6.0 §5.3).</summary>
public interface IDigitalDownloadTokenStore
{
    /// <summary>Mints a token for <paramref name="download"/> and returns it. Tokens are never reused.</summary>
    string Mint(StoredDigitalDownload download);

    /// <summary>Resolves a token, evicting it when expired. Unknown and expired tokens are indistinguishable.</summary>
    StoredDigitalDownload? Find(string? token);
}

/// <summary>
/// In-memory download-token store shaped after <c>Infrastructure/Storage/PrintDocumentStore.cs</c>: a 64 MiB
/// <see cref="IMemoryCache"/> (the size limit is set in <c>Program.cs</c>, so every entry declares its size), a per-tenant
/// queue plus a global queue so one tenant cannot evict everybody else's tokens, and an absolute two-minute expiry.
/// </summary>
/// <remarks>
/// Keys are 32 CSPRNG bytes rendered as base64url (43 chars) — guessing one is not a viable attack, which is why the
/// token itself carries no signature. A process restart invalidates outstanding tokens: acceptable, the buyer asks for a
/// new one (§5.3).
/// </remarks>
public sealed class DigitalDownloadTokenStore : IDigitalDownloadTokenStore
{
    /// <summary>Two minutes — long enough to start a download, short enough that a leaked URL dies.</summary>
    public static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(2);

    private const int _perTenantLimit = 10;
    private const int _globalLimit = 400;

    private static readonly TimeSpan _sweepInterval = TimeSpan.FromMinutes(1);

    private readonly IMemoryCache _cache;
    private readonly IClock _clock;
    private readonly ConcurrentDictionary<Guid, ConcurrentQueue<string>> _byTenant = new();
    private readonly ConcurrentQueue<(Guid TenantId, string Token)> _global = new();
    private DateTimeOffset _lastSweepUtc;

    public DigitalDownloadTokenStore(IMemoryCache cache, IClock clock)
    {
        _cache = cache;
        _clock = clock;
        _lastSweepUtc = clock.UtcNow;
    }

    public string Mint(StoredDigitalDownload download)
    {
        ArgumentNullException.ThrowIfNull(download);

        SweepIfDue();

        var now = _clock.UtcNow;
        var ttl = download.ExpiresAtUtc - now;
        if (ttl <= TimeSpan.Zero)
        {
            throw new ArgumentOutOfRangeException(nameof(download), "A download token cannot be minted already expired.");
        }

        string token;
        do
        {
            token = NewToken();
        }
        while (_cache.TryGetValue(CacheKey(token), out _));

        _cache.Set(CacheKey(token), download, new MemoryCacheEntryOptions
        {
            AbsoluteExpirationRelativeToNow = ttl,
            Size = Math.Max(1, download.FileName.Length + download.StoragePath.Length + download.ContentType.Length),
        });

        var queue = _byTenant.GetOrAdd(download.TenantId, _ => new ConcurrentQueue<string>());
        queue.Enqueue(token);
        _global.Enqueue((download.TenantId, token));

        TrimTenant(download.TenantId, queue);
        TrimGlobal();

        return token;
    }

    public StoredDigitalDownload? Find(string? token)
    {
        if (string.IsNullOrWhiteSpace(token))
        {
            return null;
        }

        // Normalise once: the route value arrives percent-decoded, but a client may re-encode '-'/'_'.
        var key = CacheKey(token.Trim());
        if (!_cache.TryGetValue(key, out StoredDigitalDownload? download) || download is null)
        {
            return null;
        }

        if (download.ExpiresAtUtc <= _clock.UtcNow)
        {
            _cache.Remove(key);
            return null;
        }

        return download;
    }

    private void TrimTenant(Guid tenantId, ConcurrentQueue<string> queue)
    {
        while (queue.Count > _perTenantLimit && queue.TryDequeue(out var oldest))
        {
            _cache.Remove(CacheKey(oldest));
        }

        if (queue.IsEmpty)
        {
            _byTenant.TryRemove(tenantId, out _);
        }
    }

    private void TrimGlobal()
    {
        while (_global.Count > _globalLimit && _global.TryDequeue(out var oldest))
        {
            _cache.Remove(CacheKey(oldest.Token));

            if (_byTenant.TryGetValue(oldest.TenantId, out var tenantQueue))
            {
                // The entry may already be gone; the queue is only a hint for eviction order.
                var survivors = tenantQueue.Where(t => !string.Equals(t, oldest.Token, StringComparison.Ordinal)).ToArray();
                _byTenant[oldest.TenantId] = new ConcurrentQueue<string>(survivors);
            }
        }
    }

    private void SweepIfDue()
    {
        var now = _clock.UtcNow;
        if (now - _lastSweepUtc < _sweepInterval)
        {
            return;
        }

        _lastSweepUtc = now;

        // Expired entries are already dropped by the cache; this only releases the bookkeeping queues.
        while (_global.TryPeek(out var head) && !_cache.TryGetValue(CacheKey(head.Token), out _))
        {
            _global.TryDequeue(out _);
        }
    }

    private static string CacheKey(string token) => $"digital-download:{token}";

    private static string NewToken()
    {
        Span<byte> bytes = stackalloc byte[32];
        RandomNumberGenerator.Fill(bytes);
        return Base64Url.EncodeToString(bytes);
    }
}
