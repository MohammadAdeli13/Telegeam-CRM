using System.Text;
using Microsoft.Extensions.Caching.Memory;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Orders;
using TelegramCrm.Infrastructure.Storage;

namespace TelegramCrm.UnitTests.Storage;

/// <summary>
/// Capability-URL store rules (v0.3.5-a §B2, ADR-0015 §2.2): unguessable tokens, absolute five-minute
/// expiry, byte accounting, and eviction that never fails a merchant's request.
/// </summary>
public sealed class PrintDocumentStoreTests : IDisposable
{
    private readonly MemoryCache _cache = new(new MemoryCacheOptions { SizeLimit = 64L * 1024 * 1024 });
    private readonly MutableClock _clock = new(new DateTimeOffset(2026, 12, 11, 10, 0, 0, TimeSpan.Zero));
    private readonly PrintDocumentStore _store;

    public PrintDocumentStoreTests()
    {
        _store = new PrintDocumentStore(_cache, _clock);
    }

    [Fact]
    public void Add_MintsA43CharacterBase64UrlToken_AndFindsTheSameBytes()
    {
        var content = Encoding.UTF8.GetBytes("<html>invoice</html>");

        var stored = _store.Add(Guid.NewGuid(), "invoice.html", content, _clock.UtcNow);

        Assert.Equal(PrintDocumentToken.Length, stored.Token.Length);
        Assert.True(PrintDocumentToken.IsWellFormed(stored.Token));
        Assert.Equal(_clock.UtcNow.AddMinutes(5), stored.ExpiresAt);

        var found = _store.Find(stored.Token);
        Assert.NotNull(found);
        Assert.Equal(content, found!.Content);
        Assert.Equal("invoice.html", found.FileName);
    }

    [Fact]
    public void Find_ReturnsNull_AfterTheAbsoluteExpiry()
    {
        var token = _store.Add(Guid.NewGuid(), "a.html", Encoding.UTF8.GetBytes("a"), _clock.UtcNow).Token;

        _clock.Advance(TimeSpan.FromMinutes(4));
        Assert.NotNull(_store.Find(token));

        _clock.Advance(TimeSpan.FromMinutes(1) + TimeSpan.FromSeconds(1));
        Assert.Null(_store.Find(token));
    }

    [Fact]
    public void Find_ReturnsNull_ForUnknownAndMalformedTokens()
    {
        Assert.Null(_store.Find("nope"));
        Assert.Null(_store.Find(new string('A', PrintDocumentToken.Length)));
        Assert.False(PrintDocumentToken.IsWellFormed(new string('!', PrintDocumentToken.Length)));
        Assert.False(PrintDocumentToken.IsWellFormed(new string('A', PrintDocumentToken.Length + 1)));
        Assert.False(PrintDocumentToken.IsWellFormed(null));
        Assert.True(PrintDocumentToken.IsWellFormed(new string('A', PrintDocumentToken.Length)));
    }

    [Fact]
    public void Add_EvictsTheOldestDocumentOfTheSameTenant_AndKeepsFive()
    {
        var tenantId = Guid.NewGuid();
        var tokens = new List<string>();

        for (var i = 0; i < PrintDocumentStore.PerTenantLimit; i++)
        {
            tokens.Add(_store.Add(tenantId, $"doc-{i}.html", Encoding.UTF8.GetBytes($"doc {i}"), _clock.UtcNow).Token);
            _clock.Advance(TimeSpan.FromSeconds(1));
        }

        Assert.All(tokens, token => Assert.NotNull(_store.Find(token)));

        var newest = _store.Add(tenantId, "doc-5.html", Encoding.UTF8.GetBytes("doc 5"), _clock.UtcNow).Token;

        Assert.Null(_store.Find(tokens[0]));
        Assert.NotNull(_store.Find(tokens[1]));
        Assert.NotNull(_store.Find(newest));

        // A different tenant is unaffected by another tenant's eviction.
        var stranger = _store.Add(Guid.NewGuid(), "x.html", Encoding.UTF8.GetBytes("x"), _clock.UtcNow).Token;
        Assert.NotNull(_store.Find(stranger));
        Assert.NotNull(_store.Find(newest));
    }

    [Fact]
    public void Add_EnforcesTheGlobalCap_ByEvictingTheOldestInsertion()
    {
        var first = _store.Add(Guid.NewGuid(), "first.html", Encoding.UTF8.GetBytes("first"), _clock.UtcNow).Token;

        string newest = first;
        for (var i = 1; i < PrintDocumentStore.GlobalLimit; i++)
        {
            newest = _store.Add(Guid.NewGuid(), $"doc-{i}.html", Encoding.UTF8.GetBytes("x"), _clock.UtcNow).Token;
            _clock.Advance(TimeSpan.FromMilliseconds(1));
        }

        Assert.NotNull(_store.Find(first));

        var overflow = _store.Add(Guid.NewGuid(), "overflow.html", Encoding.UTF8.GetBytes("x"), _clock.UtcNow).Token;

        Assert.Null(_store.Find(first));
        Assert.NotNull(_store.Find(newest));
        Assert.NotNull(_store.Find(overflow));
    }

    [Fact]
    public void Add_RefusesContentAboveTheOneMegabyteCap()
    {
        var content = new byte[PrintDocumentOptions.MaxDocumentBytes + 1];

        Assert.Throws<InvalidOperationException>(() =>
            _store.Add(Guid.NewGuid(), "big.html", content, _clock.UtcNow));
    }

    public void Dispose() => _cache.Dispose();

    private sealed class MutableClock(DateTimeOffset utcNow) : IClock
    {
        public DateTimeOffset UtcNow { get; private set; } = utcNow;

        public void Advance(TimeSpan delta) => UtcNow += delta;
    }
}
