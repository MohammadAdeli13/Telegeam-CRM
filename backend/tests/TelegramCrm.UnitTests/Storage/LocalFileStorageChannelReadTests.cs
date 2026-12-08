using Microsoft.Extensions.Options;
using TelegramCrm.Infrastructure.Storage;

namespace TelegramCrm.UnitTests.Storage;

public sealed class LocalFileStorageChannelReadTests
{
    [Fact]
    public async Task OpenReadAsync_RejectsForeignTenantTraversalAndLinks_AndReadsLegitimateBytes()
    {
        var testRoot = Path.Combine(Path.GetTempPath(), "crm-storage-tests", Guid.NewGuid().ToString("N"));
        var root = Path.Combine(testRoot, "storage");

        try
        {
            Directory.CreateDirectory(root);
            var tenant = Guid.NewGuid();
            var foreignTenant = Guid.NewGuid();
            var options = Options.Create(new FileStorageOptions { RootPath = root, PublicBaseUrl = "/files" });
            var storage = new LocalFileStorageService(options);
            var expected = new byte[] { 0, 7, 19, 255 };
            var legitimatePath = $"{tenant}/products/{Guid.NewGuid():N}/photo.png";
            var legitimateAbsolute = Path.Combine(root, legitimatePath.Replace('/', Path.DirectorySeparatorChar));
            Directory.CreateDirectory(Path.GetDirectoryName(legitimateAbsolute)!);
            await File.WriteAllBytesAsync(legitimateAbsolute, expected);

            await Assert.ThrowsAsync<UnauthorizedAccessException>(() => storage.OpenReadAsync(tenant, $"{foreignTenant}/products/photo.png"));
            await Assert.ThrowsAsync<UnauthorizedAccessException>(() => storage.OpenReadAsync(tenant, $"{tenant}/../{foreignTenant}/photo.png"));
            await Assert.ThrowsAsync<UnauthorizedAccessException>(() => storage.OpenReadAsync(tenant, $"{tenant}/products\\escape.png"));

            var linkPath = $"{tenant}/linked";
            Directory.CreateSymbolicLink(Path.Combine(root, tenant.ToString(), "linked"), Path.GetDirectoryName(legitimateAbsolute)!);
            await Assert.ThrowsAsync<UnauthorizedAccessException>(() => storage.OpenReadAsync(tenant, $"{linkPath}/photo.png"));

            await using var opened = await storage.OpenReadAsync(tenant, legitimatePath);
            Assert.NotNull(opened);
            using var bytes = new MemoryStream();
            await opened!.CopyToAsync(bytes);
            Assert.Equal(expected, bytes.ToArray());
        }
        finally
        {
            if (Directory.Exists(testRoot))
            {
                Directory.Delete(testRoot, recursive: true);
            }
        }
    }
}
