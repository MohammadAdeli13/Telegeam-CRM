using Microsoft.Extensions.Options;
using TelegramCrm.Infrastructure.Storage;

namespace TelegramCrm.UnitTests.Storage;

/// <summary>
/// Hotfix 2026-12 — the storage half of every public media URL. <see cref="LocalFileStorageService"/>
/// is the only producer of the storage-relative path the URL builder joins onto the origin, so these
/// tests pin the real implementation (no fake) for the canonical, messy and empty-key shapes.
/// </summary>
public sealed class LocalFileStorageUrlTests
{
    private const string _publicBase = "/files";
    private static readonly Guid _tenant = Guid.Parse("b5caee0c-1d2e-4f3a-9c8b-7a6d5e4f3a2b");
    private static readonly Guid _asset = Guid.Parse("6fb1e8aa-5c4d-4e3f-8a9b-0c1d2e3f4a5b");

    [Fact]
    public void GetPublicUrl_ForACanonicalKey_ReturnsTheBaseUrlAndTheKeyWithOneSlashBetweenThem()
    {
        var key = $"{_tenant}/branding/{_asset}/logo.png";

        var url = CreateStorage().GetPublicUrl(key);

        Assert.Equal("/files/" + key, url);
    }

    [Fact]
    public void GetPublicUrl_NormalizesBackslashesAndDuplicateSlashesToTheSameUrl()
    {
        var key = $"{_tenant}/branding/{_asset}/logo.png";
        var messy = "//" + key.Replace('/', '\\') + "///";
        var storage = CreateStorage();

        var normalized = storage.GetPublicUrl(messy);

        Assert.Equal(storage.GetPublicUrl(key), normalized);
        Assert.Equal("/files/" + key, normalized);
        Assert.DoesNotContain("//files", normalized, StringComparison.Ordinal);
        Assert.DoesNotContain('\\', normalized);
    }

    [Fact]
    public void GetPublicUrl_ForAnEmptyKey_ReturnsTheBareBaseUrl()
    {
        Assert.Equal("/files", CreateStorage().GetPublicUrl(string.Empty));
    }

    private static LocalFileStorageService CreateStorage() =>
        new(Options.Create(new FileStorageOptions { RootPath = "unused-for-url-tests", PublicBaseUrl = _publicBase }));
}
