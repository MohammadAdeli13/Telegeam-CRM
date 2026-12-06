using System.Net;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// Boots the API against a throw-away storage root so the media route can be exercised end to end.
/// </summary>
public sealed class MediaDownloadHost : IDisposable
{
    public MediaDownloadHost()
    {
        RootPath = Path.Combine(Path.GetTempPath(), $"crm-media-it-{Guid.NewGuid():N}");
        Directory.CreateDirectory(RootPath);

        Factory = new CrmApiFactory(new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            ["FileStorage:RootPath"] = RootPath,
            ["FileStorage:PublicBaseUrl"] = "/files",
        });

        Client = Factory.CreateClient();
    }

    public string RootPath { get; }

    public CrmApiFactory Factory { get; }

    public HttpClient Client { get; }

    /// <summary>Writes <paramref name="content"/> at <c>&lt;root&gt;/&lt;relativePath&gt;</c> and returns the relative path.</summary>
    public string WriteFile(string relativePath, byte[] content)
    {
        var absolute = Path.Combine(RootPath, relativePath.Replace('/', Path.DirectorySeparatorChar));
        Directory.CreateDirectory(Path.GetDirectoryName(absolute)!);
        File.WriteAllBytes(absolute, content);

        return relativePath;
    }

    public void Dispose()
    {
        Client.Dispose();
        Factory.Dispose();

        if (Directory.Exists(RootPath))
        {
            Directory.Delete(RootPath, recursive: true);
        }
    }
}

/// <summary>Same extra configuration as <see cref="MediaDownloadHost"/>, plus the Mini App gate.</summary>
public sealed class MediaDownloadTmaEnforcedFactory : CrmApiFactory
{
    public MediaDownloadTmaEnforcedFactory(string rootPath)
        : base(new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            ["FileStorage:RootPath"] = rootPath,
            ["FileStorage:PublicBaseUrl"] = "/files",
            ["AppAccess:EnforceTelegramMiniAppOnly"] = "true",
        })
    {
    }
}

/// <summary>
/// Wave 10 A-5 — <c>?download=1</c> on the public media route turns an inline image into a
/// <c>Content-Disposition: attachment</c> download (static files cannot emit that header), while every
/// other media request keeps its existing inline behaviour and traversal attempts stay a bare 404.
/// </summary>
public sealed class Wave10MediaDownloadTests : IClassFixture<MediaDownloadHost>
{
    /// <summary>A real 1×1 PNG: the route serves bytes, but the fixture should still be a valid image.</summary>
    private static readonly byte[] _png = Convert.FromBase64String(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==");

    private static readonly string _tenant = Guid.NewGuid().ToString();

    private static readonly string _product = Guid.NewGuid().ToString();

    private readonly MediaDownloadHost _host;

    public Wave10MediaDownloadTests(MediaDownloadHost host)
    {
        _host = host;
    }

    private static string ProductRelativePath(string fileName) => $"{_tenant}/products/{_product}/{fileName}";

    [Fact]
    public async Task Download_ReturnsAttachmentHeadersAndTheFileBytes()
    {
        var relative = _host.WriteFile(ProductRelativePath("a.png"), _png);

        var response = await _host.Client.GetAsync(new Uri($"/files/{relative}?download=1", UriKind.Relative));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("image/png", response.Content.Headers.ContentType?.MediaType);
        Assert.Equal(_png.Length, response.Content.Headers.ContentLength);
        Assert.True(response.Headers.TryGetValues("X-Content-Type-Options", out var nosniff));
        Assert.Equal("nosniff", Assert.Single(nosniff));

        Assert.True(response.Content.Headers.TryGetValues("Content-Disposition", out var disposition));
        var value = Assert.Single(disposition);
        // Exact shape matters: ASCII-only name, real extension, no room for a crafted file name to
        // append another header.
        Assert.Matches("^attachment; filename=\"[A-Za-z0-9._-]+\"$", value);
        Assert.EndsWith("\"a.png\"", value, StringComparison.Ordinal);

        Assert.Equal(_png, await response.Content.ReadAsByteArrayAsync());
    }

    [Fact]
    public async Task Download_WithANonAsciiStoredName_EmitsAnAsciiOnlyFileName()
    {
        var relative = _host.WriteFile(ProductRelativePath("محصول.png"), _png);

        var response = await _host.Client.GetAsync(new Uri($"/files/{relative}?download=1", UriKind.Relative));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Content.Headers.TryGetValues("Content-Disposition", out var disposition));
        var value = Assert.Single(disposition);

        Assert.StartsWith("attachment; filename=\"", value, StringComparison.Ordinal);
        Assert.Matches("^attachment; filename=\"[A-Za-z0-9._-]+\"$", value);
        Assert.EndsWith(".png\"", value, StringComparison.Ordinal);
        Assert.All(value, character => Assert.True(character < 0x80, $"Non-ASCII character {character} leaked."));
    }

    [Fact]
    public async Task Inline_RequestWithoutTheFlag_IsUntouched()
    {
        var relative = _host.WriteFile(ProductRelativePath("a.png"), _png);

        var response = await _host.Client.GetAsync(new Uri($"/files/{relative}", UriKind.Relative));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("image/png", response.Content.Headers.ContentType?.MediaType);
        Assert.False(response.Content.Headers.Contains("Content-Disposition"));
        // The existing static-file caching contract is still in place.
        Assert.NotNull(response.Headers.ETag);
        Assert.NotNull(response.Content.Headers.LastModified);
        Assert.Equal(_png.Length, (await response.Content.ReadAsByteArrayAsync()).Length);
    }

    [Fact]
    public async Task Head_ReturnsTheSameHeadersWithoutABody()
    {
        var relative = _host.WriteFile(ProductRelativePath("a.png"), _png);

        using var request = new HttpRequestMessage(HttpMethod.Head, new Uri($"/files/{relative}?download=1", UriKind.Relative));
        var response = await _host.Client.SendAsync(request);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("image/png", response.Content.Headers.ContentType?.MediaType);
        Assert.Equal(_png.Length, response.Content.Headers.ContentLength);
        Assert.True(response.Content.Headers.Contains("Content-Disposition"));
        Assert.True(response.Headers.Contains("X-Content-Type-Options"));
        Assert.Empty(await response.Content.ReadAsByteArrayAsync());
    }

    [Fact]
    public async Task TraversalAndAbsolutePaths_Are404()
    {
        // The encoded separator variants reach the server verbatim (%2F is not decoded into a path
        // separator), while the literal "../" is normalised client-side — every one must be a 404.
        var attempts = new[]
        {
            "/files/../appsettings.json?download=1",
            "/files/..%2f..%2fappsettings.json?download=1",
            "/files/%2e%2e%2f%2e%2e%2fappsettings.json?download=1",
            $"/files/{_tenant}/products/../../../appsettings.json?download=1",
            "/files//etc/passwd?download=1",
        };

        foreach (var attempt in attempts)
        {
            var response = await _host.Client.GetAsync(new Uri(attempt, UriKind.Relative));
            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        }
    }

    /// <summary>
    /// Wave 10 review fix — an allow-listed image that exists *outside* the storage root, reached
    /// through a directory symlink inside it. This is the case only the physical-path walk can
    /// refuse: the request path is lexically under the root, the extension is allowed and the file
    /// exists, so neither the prefix check nor the allow-list nor `File.Exists` decides it.
    ///
    /// (A `..%2f` variant cannot prove this: Kestrel keeps the separator encoded, so such a request
    /// stays one literal segment and 404s on `File.Exists` alone — asserted separately below.)
    /// </summary>
    [Fact]
    public async Task DirectorySymlinkToAnAllowListedImageOutsideTheRoot_Is404()
    {
        var outsideDir = Path.Combine(
            Path.GetDirectoryName(_host.RootPath.TrimEnd(Path.DirectorySeparatorChar))!,
            $"crm-w10-outside-{Guid.NewGuid():N}");
        Directory.CreateDirectory(outsideDir);
        await File.WriteAllBytesAsync(Path.Combine(outsideDir, "secret.png"), _png);

        var tenant = $"22222222-2222-4222-8222-{Guid.NewGuid():N}"[..36];
        _host.WriteFile($"{tenant}/products/keep.png", _png);

        try
        {
            Directory.CreateSymbolicLink(
                Path.Combine(_host.RootPath, tenant, "leak"),
                outsideDir);

            var response = await _host.Client.GetAsync(
                new Uri($"/files/{tenant}/leak/secret.png?download=1", UriKind.Relative));

            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            Assert.False(response.Content.Headers.Contains("Content-Disposition"));

            // The same tenant's real file still downloads: the guard rejects the link, not the subtree.
            var inline = await _host.Client.GetAsync(
                new Uri($"/files/{tenant}/products/keep.png?download=1", UriKind.Relative));
            Assert.Equal(HttpStatusCode.OK, inline.StatusCode);
        }
        finally
        {
            Directory.Delete(outsideDir, recursive: true);
        }
    }

    [Fact]
    public async Task UnknownExtension_Is404()
    {
        var relative = _host.WriteFile(ProductRelativePath("payload.exe"), _png);

        var response = await _host.Client.GetAsync(new Uri($"/files/{relative}?download=1", UriKind.Relative));

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        Assert.False(response.Content.Headers.Contains("Content-Disposition"));
    }

    [Fact]
    public async Task MissingFile_Is404()
    {
        var response = await _host.Client.GetAsync(
            new Uri($"/files/{_tenant}/products/{_product}/never-written.png?download=1", UriKind.Relative));

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task OtherPathsWithTheFlag_FallThroughUnchanged()
    {
        var response = await _host.Client.GetAsync(new Uri("/api/v1/health?download=1", UriKind.Relative));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.False(response.Content.Headers.Contains("Content-Disposition"));
    }

    [Fact]
    public async Task Download_IsStillExemptFromTheMiniAppGate()
    {
        var root = Path.Combine(Path.GetTempPath(), $"crm-media-tma-{Guid.NewGuid():N}");
        Directory.CreateDirectory(root);

        try
        {
            var absolute = Path.Combine(root, _tenant, "products", _product);
            Directory.CreateDirectory(absolute);
            File.WriteAllBytes(Path.Combine(absolute, "a.png"), _png);

            using var factory = new MediaDownloadTmaEnforcedFactory(root);
            using var client = factory.CreateClient();

            var download = await client.GetAsync(
                new Uri($"/files/{_tenant}/products/{_product}/a.png?download=1", UriKind.Relative));
            Assert.Equal(HttpStatusCode.OK, download.StatusCode);
            Assert.True(download.Content.Headers.Contains("Content-Disposition"));

            var inline = await client.GetAsync(
                new Uri($"/files/{_tenant}/products/{_product}/a.png", UriKind.Relative));
            Assert.Equal(HttpStatusCode.OK, inline.StatusCode);
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }
}
