using System.Text;
using Microsoft.Extensions.Caching.Memory;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Orders;
using TelegramCrm.Infrastructure.Storage;

namespace TelegramCrm.UnitTests.Storage;

/// <summary>
/// Capability-URL store rules (v0.3.5-a §B2, ADR-0015 §2.2, v0.4.1-contract §C.5): unguessable tokens,
/// absolute five-minute expiry, byte accounting, eviction that never fails a merchant's request, and
/// single-use reads for both the HTML and the PDF artefact.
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
    public void Add_MintsA43CharacterBase64UrlToken_AndTakesTheSameBytes()
    {
        var content = Encoding.UTF8.GetBytes("<html>invoice</html>");

        var stored = _store.Add(
            Guid.NewGuid(),
            "invoice.html",
            PrintDocumentOptions.ContentTypeHtml,
            content,
            _clock.UtcNow);

        Assert.Equal(PrintDocumentToken.Length, stored.Token.Length);
        Assert.True(PrintDocumentToken.IsWellFormed(stored.Token));
        Assert.Equal(_clock.UtcNow.AddMinutes(5), stored.ExpiresAt);

        var taken = _store.Take(stored.Token);
        Assert.NotNull(taken);
        Assert.Equal(content, taken!.Content);
        Assert.Equal("invoice.html", taken.FileName);
        Assert.Equal(PrintDocumentOptions.ContentTypeHtml, taken.ContentType);
        Assert.True(taken.IsHtml);
    }

    [Fact]
    public void Add_KeepsTheContentType_SoAPdfIsNotServedAsHtml()
    {
        var stored = _store.Add(
            Guid.NewGuid(),
            "invoice-1009.pdf",
            PrintDocumentOptions.ContentTypePdf,
            [0x25, 0x50, 0x44, 0x46, 0x2D],
            _clock.UtcNow);

        var taken = _store.Take(stored.Token);

        Assert.NotNull(taken);
        Assert.Equal(PrintDocumentOptions.ContentTypePdf, taken!.ContentType);
        Assert.False(taken.IsHtml);
    }

    [Fact]
    public void Take_IsSingleUse_TheSecondReadOfTheSameTokenIsNull()
    {
        var token = _store.Add(
            Guid.NewGuid(),
            "a.html",
            PrintDocumentOptions.ContentTypeHtml,
            Encoding.UTF8.GetBytes("a"),
            _clock.UtcNow).Token;

        Assert.NotNull(_store.Take(token));
        Assert.Null(_store.Take(token));
        Assert.Null(_store.Take(token));
    }

    [Fact]
    public void Take_ReturnsNull_AfterTheAbsoluteExpiry()
    {
        var soon = _store.Add(
            Guid.NewGuid(),
            "a.html",
            PrintDocumentOptions.ContentTypeHtml,
            Encoding.UTF8.GetBytes("a"),
            _clock.UtcNow).Token;

        // Minted at the same instant, never read: the five minutes are absolute, not a sliding window.
        var unread = _store.Add(
            Guid.NewGuid(),
            "b.html",
            PrintDocumentOptions.ContentTypeHtml,
            Encoding.UTF8.GetBytes("b"),
            _clock.UtcNow).Token;

        _clock.Advance(TimeSpan.FromMinutes(4));
        Assert.NotNull(_store.Take(soon));

        _clock.Advance(TimeSpan.FromMinutes(1) + TimeSpan.FromSeconds(1));
        Assert.Null(_store.Take(unread));
    }

    [Fact]
    public void Take_ReturnsNull_ForUnknownAndMalformedTokens()
    {
        Assert.Null(_store.Take("nope"));
        Assert.Null(_store.Take(new string('A', PrintDocumentToken.Length)));
        Assert.False(PrintDocumentToken.IsWellFormed(new string('!', PrintDocumentToken.Length)));
        Assert.False(PrintDocumentToken.IsWellFormed(new string('A', PrintDocumentToken.Length + 1)));
        Assert.False(PrintDocumentToken.IsWellFormed(null));
        Assert.True(PrintDocumentToken.IsWellFormed(new string('A', PrintDocumentToken.Length)));
    }

    [Fact]
    public void Add_EvictsTheOldestDocumentOfTheSameTenant_AndKeepsTheNewestFive()
    {
        var tenantId = Guid.NewGuid();
        var tokens = new List<string>();

        for (var i = 0; i < PrintDocumentStore.PerTenantLimit; i++)
        {
            tokens.Add(Add(tenantId, $"doc-{i}.html", $"doc {i}"));
            _clock.Advance(TimeSpan.FromSeconds(1));
        }

        var newest = Add(tenantId, "doc-5.html", "doc 5");

        // The sixth document pushed out the first; the other five are still downloadable.
        Assert.Null(_store.Take(tokens[0]));
        Assert.NotNull(_store.Take(tokens[1]));
        Assert.NotNull(_store.Take(tokens[2]));
        Assert.NotNull(_store.Take(tokens[3]));
        Assert.NotNull(_store.Take(tokens[4]));
        Assert.NotNull(_store.Take(newest));
    }

    [Fact]
    public void Add_KeepsTenantsIndependent_SoOneMerchantsEvictionNeverEatsAnothersDocument()
    {
        var tenantId = Guid.NewGuid();
        var stranger = Guid.NewGuid();

        var survivor = Add(stranger, "stranger.html", "stranger");

        for (var i = 0; i < PrintDocumentStore.PerTenantLimit + 1; i++)
        {
            Add(tenantId, $"doc-{i}.html", $"doc {i}");
            _clock.Advance(TimeSpan.FromMilliseconds(1));
        }

        Assert.NotNull(_store.Take(survivor));
    }

    [Fact]
    public void Add_EnforcesTheGlobalCap_ByEvictingTheOldestInsertion()
    {
        var first = Add(Guid.NewGuid(), "first.html", "first");

        var newest = first;
        for (var i = 1; i < PrintDocumentStore.GlobalLimit; i++)
        {
            newest = Add(Guid.NewGuid(), $"doc-{i}.html", "x");
            _clock.Advance(TimeSpan.FromMilliseconds(1));
        }

        var overflow = Add(Guid.NewGuid(), "overflow.html", "x");

        Assert.Null(_store.Take(first));
        Assert.NotNull(_store.Take(newest));
        Assert.NotNull(_store.Take(overflow));
    }

    [Fact]
    public void Add_RefusesContentAboveTheOneMegabyteCap()
    {
        var content = new byte[PrintDocumentOptions.MaxDocumentBytes + 1];

        Assert.Throws<InvalidOperationException>(() =>
            _store.Add(Guid.NewGuid(), "big.pdf", PrintDocumentOptions.ContentTypePdf, content, _clock.UtcNow));
    }

    public void Dispose() => _cache.Dispose();

    private string Add(Guid tenantId, string fileName, string content) =>
        _store.Add(tenantId, fileName, PrintDocumentOptions.ContentTypeHtml, Encoding.UTF8.GetBytes(content), _clock.UtcNow).Token;

    private sealed class MutableClock(DateTimeOffset utcNow) : IClock
    {
        public DateTimeOffset UtcNow { get; private set; } = utcNow;

        public void Advance(TimeSpan delta) => UtcNow += delta;
    }
}
