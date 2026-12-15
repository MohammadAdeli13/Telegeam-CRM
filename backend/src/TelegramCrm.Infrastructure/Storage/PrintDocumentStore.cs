using System.Security.Cryptography;
using Microsoft.Extensions.Caching.Memory;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Orders;

namespace TelegramCrm.Infrastructure.Storage;

/// <summary>
/// In-memory capability-URL store for rendered print documents (ADR-0015 §2.2).
/// </summary>
/// <remarks>
/// <para>
/// The shared <see cref="IMemoryCache"/> is registered with a byte <c>SizeLimit</c> (64 MiB), so
/// <em>every</em> entry written here calls <c>SetSize</c>; a cache write without a size would throw on
/// an unrelated endpoint later (plan R5).
/// </para>
/// <para>
/// Eviction order is insertion order per tenant and globally, and never an error: the merchant already
/// holds the newest link. Expiry is absolute (five minutes) and is enforced twice — by the cache itself
/// and by a lazy sweep of the index on every add — so an expired token id never counts against a cap.
/// </para>
/// <para>
/// Reads consume: <see cref="Take"/> drops the entry as it returns it, which is what makes a capability
/// URL single-use for both the HTML and the PDF artefact (v0.4.1-contract §C.5).
/// </para>
/// </remarks>
public sealed class PrintDocumentStore : IPrintDocumentStore
{
    /// <summary>Concurrently live documents per tenant; the sixth evicts the tenant's oldest.</summary>
    public const int PerTenantLimit = 5;

    /// <summary>Concurrently live documents across all tenants; the oldest is evicted.</summary>
    public const int GlobalLimit = 200;

    /// <summary>Absolute lifetime of a capability URL (never sliding).</summary>
    public static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(5);

    private readonly IMemoryCache _cache;
    private readonly IClock _clock;
    private readonly object _gate = new();
    private readonly Dictionary<Guid, Queue<string>> _byTenant = [];
    private readonly Dictionary<string, IndexEntry> _index = [];
    private readonly Queue<string> _global = new();

    public PrintDocumentStore(IMemoryCache cache, IClock clock)
    {
        _cache = cache;
        _clock = clock;
    }

    /// <inheritdoc />
    public StoredPrintDocument Add(
        Guid tenantId,
        string fileName,
        string contentType,
        ReadOnlySpan<byte> content,
        DateTimeOffset nowUtc)
    {
        if (content.Length > PrintDocumentOptions.MaxDocumentBytes)
        {
            // Defence in depth: the endpoint maps this case to 422 print_document_too_large first.
            throw new InvalidOperationException(
                $"Print document of {content.Length} B exceeds the {PrintDocumentOptions.MaxDocumentBytes} B cap.");
        }

        var bytes = content.ToArray();
        var expiresAt = nowUtc + Lifetime;

        lock (_gate)
        {
            SweepExpired(nowUtc);
            EvictOldestOfTenant(tenantId);
            EvictOldestGlobally();

            string token;
            do
            {
                token = MintToken();
            }
            while (_index.ContainsKey(token));

            var document = new StoredPrintDocument(token, fileName, contentType, bytes, expiresAt);

            _cache.Set(token, document, new MemoryCacheEntryOptions
            {
                AbsoluteExpirationRelativeToNow = Lifetime,
                Size = Math.Max(1, bytes.LongLength),
            });

            _index[token] = new IndexEntry(tenantId, expiresAt);

            if (!_byTenant.TryGetValue(tenantId, out var tokens))
            {
                tokens = new Queue<string>();
                _byTenant[tenantId] = tokens;
            }

            tokens.Enqueue(token);
            _global.Enqueue(token);

            return document;
        }
    }

    /// <inheritdoc />
    public StoredPrintDocument? Take(string token)
    {
        lock (_gate)
        {
            if (!_index.TryGetValue(token, out var entry))
            {
                return null;
            }

            if (entry.ExpiresAt <= _clock.UtcNow)
            {
                RemoveLocked(token);
                return null;
            }

            _cache.TryGetValue<StoredPrintDocument>(token, out var document);

            // Single-use (v0.4.1-contract §C.5): the entry is gone whether or not the bytes were still in
            // the cache, so a replayed capability URL is a plain 404 from the second request onwards.
            RemoveLocked(token);

            return document;
        }
    }

    /// <summary>32 CSPRNG bytes → 43 base64url characters (no padding).</summary>
    private static string MintToken()
    {
        Span<byte> buffer = stackalloc byte[32];
        RandomNumberGenerator.Fill(buffer);

        return Convert.ToBase64String(buffer)
            .TrimEnd('=')
            .Replace('+', '-')
            .Replace('/', '_');
    }

    /// <summary>Drops every index entry whose absolute expiry has passed (the cache drops its own copy).</summary>
    private void SweepExpired(DateTimeOffset now)
    {
        while (_global.Count > 0)
        {
            var head = _global.Peek();

            if (!_index.TryGetValue(head, out var entry))
            {
                _global.Dequeue();
                continue;
            }

            if (entry.ExpiresAt > now)
            {
                break;
            }

            RemoveLocked(head);
        }
    }

    private void EvictOldestOfTenant(Guid tenantId)
    {
        if (!_byTenant.TryGetValue(tenantId, out var tokens))
        {
            return;
        }

        while (true)
        {
            SkipStaleHeads(tokens);

            if (tokens.Count < PerTenantLimit)
            {
                break;
            }

            RemoveLocked(tokens.Dequeue());
        }

        if (tokens.Count == 0)
        {
            _byTenant.Remove(tenantId);
        }
    }

    private void EvictOldestGlobally()
    {
        while (true)
        {
            SkipStaleHeads(_global);

            if (_global.Count < GlobalLimit)
            {
                return;
            }

            RemoveLocked(_global.Dequeue());
        }
    }

    private void SkipStaleHeads(Queue<string> tokens)
    {
        while (tokens.Count > 0 && !_index.ContainsKey(tokens.Peek()))
        {
            tokens.Dequeue();
        }
    }

    private void RemoveLocked(string token)
    {
        _cache.Remove(token);

        if (_index.Remove(token, out var entry) && _byTenant.TryGetValue(entry.TenantId, out var tokens))
        {
            // The id is left in the tenant queue and skipped later by SkipStaleHeads.
            if (tokens.Count == 0)
            {
                _byTenant.Remove(entry.TenantId);
            }
        }
    }

    private readonly record struct IndexEntry(Guid TenantId, DateTimeOffset ExpiresAt);
}
