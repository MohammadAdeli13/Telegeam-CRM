using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using TelegramCrm.Application.Storefront;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.Infrastructure.Storage;
using TelegramCrm.IntegrationTests.Support;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// Hotfix 2026-12 — the shop logo must round-trip from the upload endpoint through both public share
/// surfaces to a real <c>GET</c> of the emitted URL. A plausible-looking but 404ing <c>og:image</c> is the
/// reported production symptom, so these tests fetch the URL instead of comparing strings only.
/// </summary>
public sealed partial class HotfixShareLogoBrandingTests : IClassFixture<CrmApiFactory>
{
    private const string _crawlerUserAgent = "TelegramBot (like TwitterBot)";

    /// <summary>A real 16x16 RGBA PNG (signature <c>89 50 4E 47 0D 0A 1A 0A</c>), 83 bytes.</summary>
    private const string _pngBase64 =
        "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAGklEQVR42mO4st78PyWYYdSAUQNGDRguBgAAGoi5Hyl2doAAAAAASUVORK5CYII=";

    private static readonly byte[] _png = Convert.FromBase64String(_pngBase64);

    private readonly CrmApiFactory _factory;

    public HotfixShareLogoBrandingTests(CrmApiFactory factory)
    {
        _factory = factory;
    }

    [PostgresFact]
    public async Task UploadedLogo_IsTheSameUrlOnBothShareSurfaces_AndServesTheUploadedBytes()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98201);
        _factory.PreparedMessageSender.Clear();

        var client = _factory.CreateClient();
        var origin = Origin(client);

        // 1. Upload a real PNG; the returned logoUrl is the storage key expressed as a public path.
        var logoUrl = await UploadLogoAsync(merchant);
        var keyPrefix = $"/files/{merchant.TenantId}/branding/";
        Assert.StartsWith(keyPrefix, logoUrl, StringComparison.Ordinal);
        Assert.EndsWith("/logo.png", logoUrl, StringComparison.Ordinal);
        Assert.True(
            Guid.TryParse(logoUrl[keyPrefix.Length..^"/logo.png".Length], out var assetId),
            $"'{logoUrl}' does not carry a {keyPrefix}{{assetId}}/logo.png key.");
        Assert.Equal(assetId.ToString("D"), logoUrl[keyPrefix.Length..^"/logo.png".Length]);

        var expectedAbsolute = origin + logoUrl;

        // 2. The crawler page: og:image, twitter:image and the visible <img> all carry that one URL.
        using (var page = await GetSharePageAsync(client, merchant.Slug))
        {
            Assert.Equal(HttpStatusCode.OK, page.StatusCode);
            var html = await page.Content.ReadAsStringAsync();
            Assert.Equal(expectedAbsolute, MetaContent(html, OgImagePattern()));
            Assert.Equal(expectedAbsolute, MetaContent(html, TwitterImagePattern()));
            Assert.Equal(expectedAbsolute, ImageSource(html));
        }

        // 3. Round trip, not a string comparison: the emitted URL serves the uploaded bytes.
        using (var image = await GetAsync(client, logoUrl))
        {
            Assert.Equal(HttpStatusCode.OK, image.StatusCode);
            Assert.Equal("image/png", image.Content.Headers.ContentType?.MediaType);
            var served = await image.Content.ReadAsByteArrayAsync();
            Assert.Equal(_png.Length, served.Length);
            Assert.Equal(_png, served);
        }

        // 4. The prepared share card references the same URL, and that URL also serves the bytes.
        using (var prepared = await merchant.Client.PostAsync(
                   new Uri("/api/v1/merchant/shop/prepared-share", UriKind.Relative), content: null))
        {
            Assert.Equal(HttpStatusCode.OK, prepared.StatusCode);
        }

        var command = Assert.Single(_factory.PreparedMessageSender.Commands);
        Assert.Equal(expectedAbsolute, command.PhotoUrl);

        using var photo = await GetAsync(client, command.PhotoUrl!);
        Assert.Equal(HttpStatusCode.OK, photo.StatusCode);
        Assert.Equal("image/png", photo.Content.Headers.ContentType?.MediaType);
    }

    [PostgresFact]
    public async Task LegacyThreeSegmentKey_FallsBackToTheDefaultIcon_AndNeverPublishesA404()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98202);
        _factory.PreparedMessageSender.Clear();

        // The pre-`branding` shape: {tenantId}/{assetId}/logo.png. The file really exists on disk, so only
        // the key-shape guard stands between it and a URL the static-file route does not serve.
        var legacyKey = $"{merchant.TenantId}/{Guid.NewGuid():D}/logo.png";
        var legacyFile = LegacyFilePath(legacyKey);

        try
        {
            await WriteLegacyFileAsync(legacyKey);
            await SetLogoStoragePathAsync(merchant.TenantId, legacyKey);

            var client = _factory.CreateClient();
            var origin = Origin(client);
            var expectedIcon = origin + SharePageService.DefaultIconPath;

            using (var page = await GetSharePageAsync(client, merchant.Slug))
            {
                Assert.Equal(HttpStatusCode.OK, page.StatusCode);
                var html = await page.Content.ReadAsStringAsync();
                Assert.Equal(expectedIcon, MetaContent(html, OgImagePattern()));
                Assert.Equal(expectedIcon, MetaContent(html, TwitterImagePattern()));
                Assert.Equal(expectedIcon, ImageSource(html));
                Assert.DoesNotContain("/logo.png", html, StringComparison.Ordinal);
            }

            using (var icon = await client.GetAsync(
                       new Uri(SharePageService.DefaultIconPath, UriKind.Relative)))
            {
                Assert.Equal(HttpStatusCode.OK, icon.StatusCode);
                Assert.Equal("image/png", icon.Content.Headers.ContentType?.MediaType);
            }

            using (var prepared = await merchant.Client.PostAsync(
                       new Uri("/api/v1/merchant/shop/prepared-share", UriKind.Relative), content: null))
            {
                Assert.Equal(HttpStatusCode.OK, prepared.StatusCode);
            }

            // No usable logo means today's article-without-photo card, not a photo pointing at a 404.
            var command = Assert.Single(_factory.PreparedMessageSender.Commands);
            Assert.Null(command.PhotoUrl);
            Assert.False(command.HasPhoto);
        }
        finally
        {
            // The storage root is shared by every test in this factory: never leave the fixture behind.
            DeleteLegacyFile(legacyFile);
        }
    }

    [PostgresFact]
    public async Task ShopWithoutALogo_UsesTheDefaultIcon_AndItServesAPng()
    {
        var merchant = await MerchantTestClient.CreateAsync(_factory, 98203);

        var client = _factory.CreateClient();
        var expectedIcon = Origin(client) + SharePageService.DefaultIconPath;

        using var page = await GetSharePageAsync(client, merchant.Slug);
        Assert.Equal(HttpStatusCode.OK, page.StatusCode);
        var html = await page.Content.ReadAsStringAsync();
        Assert.Equal(expectedIcon, MetaContent(html, OgImagePattern()));
        Assert.Equal(expectedIcon, ImageSource(html));

        using var icon = await client.GetAsync(new Uri(SharePageService.DefaultIconPath, UriKind.Relative));
        Assert.Equal(HttpStatusCode.OK, icon.StatusCode);
        Assert.Equal("image/png", icon.Content.Headers.ContentType?.MediaType);
    }

    /// <summary>The origin <c>PublicBaseUrlResolver</c> falls back to in the test host: scheme + host.</summary>
    private static string Origin(HttpClient client) =>
        client.BaseAddress!.GetLeftPart(UriPartial.Authority);

    /// <summary>
    /// Fetches either form: the storage-relative path the merchant API returns, or the absolute URL the share
    /// surfaces emit. Both must resolve to the same bytes on the same host.
    /// </summary>
    private static Task<HttpResponseMessage> GetAsync(HttpClient client, string url) =>
        client.GetAsync(new Uri(url, UriKind.RelativeOrAbsolute));

    private static async Task<string> UploadLogoAsync(MerchantTestClient merchant)
    {
        using var content = new MultipartFormDataContent();
        var file = new ByteArrayContent(_png);
        file.Headers.ContentType = new MediaTypeHeaderValue("image/png");
        content.Add(file, "file", "logo.png");

        using var response = await merchant.Client.PostAsync(
            new Uri("/api/v1/merchant/shop/logo", UriKind.Relative), content);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var body = JsonSerializer.Deserialize<JsonElement>(await response.Content.ReadAsStringAsync());
        var logoUrl = body.GetProperty("logoUrl").GetString();
        Assert.False(string.IsNullOrWhiteSpace(logoUrl));
        return logoUrl!;
    }

    /// <summary>
    /// Materialises the legacy row's file. <c>IFileStorageService.SaveAsync</c> can only write the 4-segment
    /// shape, which is exactly why the stale key exists: it was written by an older build.
    /// </summary>
    private async Task WriteLegacyFileAsync(string legacyKey)
    {
        var absolute = LegacyFilePath(legacyKey);
        Directory.CreateDirectory(Path.GetDirectoryName(absolute)!);
        await File.WriteAllBytesAsync(absolute, _png);
    }

    /// <summary>Absolute path a key maps to under the shared storage root the test host writes to.</summary>
    private string LegacyFilePath(string legacyKey)
    {
        using var scope = _factory.Services.CreateScope();
        var options = scope.ServiceProvider.GetRequiredService<IOptions<FileStorageOptions>>().Value;

        return Path.Combine(options.RootPath, legacyKey.Replace('/', Path.DirectorySeparatorChar));
    }

    /// <summary>Removes the fixture file and its now-empty directory, so the shared root stays clean.</summary>
    private static void DeleteLegacyFile(string absolute)
    {
        if (File.Exists(absolute))
        {
            File.Delete(absolute);
        }

        var directory = Path.GetDirectoryName(absolute);
        if (directory is not null &&
            Directory.Exists(directory) &&
            !Directory.EnumerateFileSystemEntries(directory).Any())
        {
            Directory.Delete(directory);
        }
    }

    private async Task SetLogoStoragePathAsync(Guid tenantId, string logoStoragePath)
    {
        using var scope = _factory.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        var tenant = await db.Tenants.SingleAsync(t => t.Id == tenantId);
        tenant.LogoStoragePath = logoStoragePath;
        tenant.UpdatedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync();
    }

    private static async Task<HttpResponseMessage> GetSharePageAsync(HttpClient client, string slug)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, $"/share/s/{slug}");
        request.Headers.TryAddWithoutValidation("User-Agent", _crawlerUserAgent);
        return await client.SendAsync(request);
    }

    private static string? MetaContent(string html, Regex pattern)
    {
        var match = pattern.Match(html);
        Assert.True(match.Success, $"'{pattern}' is missing from the share page head.");
        return match.Groups[1].Value;
    }

    private static string? ImageSource(string html)
    {
        var match = ImageTagPattern().Match(html);
        Assert.True(match.Success, "The share page has no <img src=\"…\"> element.");
        return match.Groups[1].Value;
    }

    [GeneratedRegex("<meta property=\"og:image\" content=\"([^\"]+)\">")]
    private static partial Regex OgImagePattern();

    [GeneratedRegex("<meta name=\"twitter:image\" content=\"([^\"]+)\">")]
    private static partial Regex TwitterImagePattern();

    [GeneratedRegex("<img src=\"([^\"]+)\"")]
    private static partial Regex ImageTagPattern();
}
