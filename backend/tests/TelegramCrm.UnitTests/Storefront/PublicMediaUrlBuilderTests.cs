using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;

namespace TelegramCrm.UnitTests.Storefront;

/// <summary>
/// Hotfix 2026-12 — <see cref="PublicMediaUrlBuilder"/> is the single place that turns a persisted media key
/// into an absolute public URL, so these tests pin the exact string the crawler receives and every shape the
/// builder must refuse to publish (a URL that 404s kills the Telegram preview).
/// </summary>
public sealed class PublicMediaUrlBuilderTests
{
    private const string _origin = "https://crm.toolavailable.cyou";
    private static readonly Guid _tenantId = Guid.Parse("b5caee0c-1d2e-4f3a-9c8b-7a6d5e4f3a2b");
    private static readonly Guid _assetId = Guid.Parse("6fb1e8aa-5c4d-4e3f-8a9b-0c1d2e3f4a5b");
    private static readonly string _key = $"{_tenantId}/branding/{_assetId}/logo.png";

    private const string _expectedUrl =
        "https://crm.toolavailable.cyou/files/b5caee0c-1d2e-4f3a-9c8b-7a6d5e4f3a2b/branding/" +
        "6fb1e8aa-5c4d-4e3f-8a9b-0c1d2e3f4a5b/logo.png";

    [Fact]
    public async Task BuildAbsoluteAsync_ForAStoredBrandingKey_ReturnsTheExactPublicUrl()
    {
        var storage = StorageWith(_key);
        var builder = new PublicMediaUrlBuilder(storage, new CapturingLogger());

        var url = await builder.BuildAbsoluteAsync(_tenantId, _key, _origin);

        Assert.Equal(_expectedUrl, url);
        Assert.Equal([_key], storage.Reads);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    public async Task BuildAbsoluteAsync_ForABlankKey_ReturnsNullWithoutTouchingStorage(string? storagePath)
    {
        var storage = StorageWith(_key);
        var builder = new PublicMediaUrlBuilder(storage, new CapturingLogger());

        Assert.Null(await builder.BuildAbsoluteAsync(_tenantId, storagePath, _origin));
        Assert.Empty(storage.Reads);
    }

    [Fact]
    public async Task BuildAbsoluteAsync_ForALegacyAbsoluteUrl_ReturnsTheTrimmedValueWithoutProbing()
    {
        var storage = StorageWith(_key);
        var builder = new PublicMediaUrlBuilder(storage, new CapturingLogger());

        var url = await builder.BuildAbsoluteAsync(_tenantId, "  https://cdn.example.com/logo.png  ", _origin);

        Assert.Equal("https://cdn.example.com/logo.png", url);
        Assert.Empty(storage.Reads);
    }

    [Theory]
    [InlineData("https://crm.toolavailable.cyou/files/{0}")]
    [InlineData("HTTPS://CRM.TOOLAVAILABLE.CYOU/files/{0}")]
    [InlineData("https://crm.toolavailable.cyou:443/files/{0}")]
    public async Task BuildAbsoluteAsync_ForAnOwnOriginAbsoluteUrl_RevalidatesItAsAKeyAndReturnsTheCanonicalUrl(
        string template)
    {
        var storage = StorageWith(_key);
        var builder = new PublicMediaUrlBuilder(storage, new CapturingLogger());
        var legacyValue = template.Replace("{0}", _key, StringComparison.Ordinal);

        var url = await builder.BuildAbsoluteAsync(_tenantId, legacyValue, _origin);

        // The value is not authoritative just because it is absolute: it sits on this app's own origin, so
        // it is mapped back to the `/files/` prefix-free key, probed, and re-joined the normal way.
        Assert.Equal(_expectedUrl, url);
        Assert.Equal([_key], storage.Reads);
    }

    [Fact]
    public async Task BuildAbsoluteAsync_ForAnOwnOriginAbsoluteUrlWithAThreeSegmentPath_ReturnsNullAndWarnsWithoutProbing()
    {
        var legacyKey = $"{_tenantId}/{_assetId}/logo.png";
        var storage = StorageWith(legacyKey);
        var logger = new CapturingLogger();
        var builder = new PublicMediaUrlBuilder(storage, logger);

        // The exact shape the production report carried, on this app's own origin: the file exists at that
        // path, yet the static-file route never serves it, so it must not be republished as a 404 og:image.
        var reported = $"{_origin}/files/{legacyKey}";

        Assert.Null(await builder.BuildAbsoluteAsync(_tenantId, reported, _origin));

        Assert.Empty(storage.Reads);
        var rejected = Assert.Single(logger.Events, e => e.Id == 2120);
        // The rejection names the mapped 3-segment KEY — host and `/files/` prefix already stripped — so the
        // value was unwrapped by origin and then refused by the shape gate, not left whole as a URL.
        Assert.Contains(legacyKey, rejected.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("crm.toolavailable.cyou", rejected.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("/files/", rejected.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(logger.Events, e => e.Id == 2121);
    }

    [Fact]
    public async Task BuildAbsoluteAsync_ForAForeignHostAbsoluteUrl_PassesItThroughUnchangedWithoutProbing()
    {
        var storage = StorageWith(_key);
        var builder = new PublicMediaUrlBuilder(storage, new CapturingLogger());

        var url = await builder.BuildAbsoluteAsync(_tenantId, "https://cdn.example.com/files/" + _key, _origin);

        Assert.Equal("https://cdn.example.com/files/" + _key, url);
        Assert.Empty(storage.Reads);
    }

    [Fact]
    public async Task BuildAbsoluteAsync_WithATrailingSlashOrigin_ProducesASingleSlash()
    {
        var storage = StorageWith(_key);
        var builder = new PublicMediaUrlBuilder(storage, new CapturingLogger());

        var url = await builder.BuildAbsoluteAsync(_tenantId, _key, "https://crm.toolavailable.cyou/");

        Assert.Equal(_expectedUrl, url);
        Assert.DoesNotContain("//files", url, StringComparison.Ordinal);
    }

    [Fact]
    public async Task BuildAbsoluteAsync_NormalizesBackslashesAndDuplicateSlashesToTheSameUrl()
    {
        var storage = StorageWith(_key);
        var builder = new PublicMediaUrlBuilder(storage, new CapturingLogger());
        var backslashed = $"\\\\{_key.Replace("/", "\\\\", StringComparison.Ordinal)}\\\\";

        var url = await builder.BuildAbsoluteAsync(_tenantId, backslashed, _origin);

        Assert.Equal(_expectedUrl, url);
        Assert.Equal([_key], storage.Reads);
    }

    [Fact]
    public async Task BuildAbsoluteAsync_ForALegacyThreeSegmentKey_ReturnsNullEvenWhenTheFileExists()
    {
        var legacyKey = $"{_tenantId}/{_assetId}/logo.png";
        var storage = StorageWith(legacyKey);
        var logger = new CapturingLogger();
        var builder = new PublicMediaUrlBuilder(storage, logger);

        Assert.Null(await builder.BuildAbsoluteAsync(_tenantId, legacyKey, _origin));

        // The shape check runs before the probe: an existing file at the pre-`branding` path is still
        // unreachable through the static-file route, so it must never be published.
        Assert.Empty(storage.Reads);
        Assert.Contains(logger.Events, e => e.Id == 2120);
    }

    [Fact]
    public async Task BuildAbsoluteAsync_ForAForeignTenantKey_ReturnsNull()
    {
        var foreignTenant = Guid.Parse("11111111-2222-3333-4444-555555555555");
        var foreignKey = $"{foreignTenant}/branding/{_assetId}/logo.png";
        var storage = StorageWith(foreignKey);
        var builder = new PublicMediaUrlBuilder(storage, new CapturingLogger());

        Assert.Null(await builder.BuildAbsoluteAsync(_tenantId, foreignKey, _origin));
        Assert.Empty(storage.Reads);
    }

    [Fact]
    public async Task BuildAbsoluteAsync_WhenTheFileIsMissing_ReturnsNull()
    {
        var storage = new FakeFileStorageService();
        var logger = new CapturingLogger();
        var builder = new PublicMediaUrlBuilder(storage, logger);

        Assert.Null(await builder.BuildAbsoluteAsync(_tenantId, _key, _origin));

        Assert.Equal([_key], storage.Reads);
        Assert.Contains(logger.Events, e => e.Id == 2121);
    }

    [Fact]
    public async Task BuildAbsoluteAsync_WhenStorageRejectsTheKey_ReturnsNullInsteadOfThrowing()
    {
        // PR #49 follow-up: an unusable key must degrade to null on a share path — an exception escaping
        // the probe would 500 the crawler route and kill the Telegram preview just like a 404 does.
        var storage = new FakeFileStorageService { ThrowOnRead = true };
        var logger = new CapturingLogger();
        var builder = new PublicMediaUrlBuilder(storage, logger);

        Assert.Null(await builder.BuildAbsoluteAsync(_tenantId, _key, _origin));

        Assert.Contains(logger.Events, e => e.Id == 2121);
    }

    [Theory]
    [InlineData("{0}/branding/../../etc/logo.png")]
    [InlineData("{0}/branding/./logo.png")]
    [InlineData("{0}/branding/https:/evil.example/logo.png")]
    [InlineData("{0}/branding/javascript:alert(1)/logo.png")]
    public async Task BuildAbsoluteAsync_ForATraversingOrSchemeKey_ReturnsNull(string template)
    {
        var key = template.Replace("{0}", _tenantId.ToString(), StringComparison.Ordinal);
        var storage = StorageWith(key);
        var logger = new CapturingLogger();
        var builder = new PublicMediaUrlBuilder(storage, logger);

        Assert.Null(await builder.BuildAbsoluteAsync(_tenantId, key, _origin));
        Assert.Empty(storage.Reads);
        Assert.Contains(logger.Events, e => e.Id == 2120);
    }

    [Fact]
    public async Task BuildAbsoluteAsync_WhenStorageAlreadyReturnsAnAbsoluteUrl_UsesItAsIs()
    {
        var storage = StorageWith(_key);
        storage.AbsolutePublicUrl = "https://cdn.example.com/files/" + _key;
        var builder = new PublicMediaUrlBuilder(storage, new CapturingLogger());

        var url = await builder.BuildAbsoluteAsync(_tenantId, _key, _origin);

        Assert.Equal("https://cdn.example.com/files/" + _key, url);
    }

    private static FakeFileStorageService StorageWith(params string[] readable)
    {
        var storage = new FakeFileStorageService();
        foreach (var key in readable)
        {
            storage.Readable.Add(key);
        }

        return storage;
    }

    /// <summary>
    /// Hand-written <see cref="IFileStorageService"/>: the shared fakes in this suite belong to other tests,
    /// and this one has to be able to answer "missing" per key.
    /// </summary>
    private sealed class FakeFileStorageService : IFileStorageService
    {
        public HashSet<string> Readable { get; } = new(StringComparer.Ordinal);

        public List<string> Reads { get; } = [];

        /// <summary>When set, <see cref="OpenReadAsync"/> throws the way a storage provider does for an illegal key.</summary>
        public bool ThrowOnRead { get; set; }

        /// <summary>When set, <see cref="GetPublicUrl"/> answers with this absolute URL.</summary>
        public string? AbsolutePublicUrl { get; set; }

        public Task<string> SaveAsync(
            Guid tenantId,
            string entity,
            Guid entityId,
            string fileName,
            Stream content,
            CancellationToken cancellationToken = default) =>
            throw new NotSupportedException("The URL builder never writes.");

        public Task DeleteAsync(Guid tenantId, string storagePath, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException("The URL builder never deletes.");

        public Task<Stream?> OpenReadAsync(
            Guid tenantId,
            string storagePath,
            CancellationToken cancellationToken = default)
        {
            Reads.Add(storagePath);
            if (ThrowOnRead)
            {
                throw new ArgumentException("Illegal characters in path.", nameof(storagePath));
            }

            return Task.FromResult<Stream?>(Readable.Contains(storagePath) ? new MemoryStream([1, 2, 3]) : null);
        }

        public string GetPublicUrl(string storagePath) =>
            AbsolutePublicUrl ?? $"/files/{storagePath}";
    }

    private sealed class CapturingLogger : ILogger<PublicMediaUrlBuilder>
    {
        public List<CapturedLog> Events { get; } = [];

        public IDisposable? BeginScope<TState>(TState state)
            where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(
            LogLevel logLevel,
            EventId eventId,
            TState state,
            Exception? exception,
            Func<TState, Exception?, string> formatter) =>
            Events.Add(new CapturedLog(eventId, formatter(state, exception)));
    }

    /// <summary>One emitted log entry: the id for the "was it warned" assertion, the text for "about what".</summary>
    private sealed record CapturedLog(EventId Id, string Message);
}
