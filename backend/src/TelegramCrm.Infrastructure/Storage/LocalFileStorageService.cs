using Microsoft.Extensions.Options;
using TelegramCrm.Application.Abstractions;

namespace TelegramCrm.Infrastructure.Storage;

/// <summary>Local-volume implementation of <see cref="IFileStorageService"/> for the MVP.</summary>
public sealed class LocalFileStorageService : IFileStorageService
{
    private readonly string _rootPath;
    private readonly string _publicBaseUrl;

    public LocalFileStorageService(IOptions<FileStorageOptions> options)
    {
        _rootPath = options.Value.RootPath;
        _publicBaseUrl = options.Value.PublicBaseUrl.TrimEnd('/');
    }

    public async Task<string> SaveAsync(
        Guid tenantId,
        string entity,
        Guid entityId,
        string fileName,
        Stream content,
        CancellationToken cancellationToken = default)
    {
        var safeName = Path.GetFileName(fileName);
        var relative = BuildRelativePath(tenantId, entity, entityId, safeName);
        var absolute = Path.Combine(_rootPath, relative.Replace('/', Path.DirectorySeparatorChar));

        Directory.CreateDirectory(Path.GetDirectoryName(absolute)!);

        await using var target = File.Create(absolute);
        await content.CopyToAsync(target, cancellationToken).ConfigureAwait(false);

        return relative;
    }

    public Task DeleteAsync(Guid tenantId, string storagePath, CancellationToken cancellationToken = default)
    {
        // Refuse any path that is not inside this tenant's namespace.
        if (!storagePath.StartsWith($"{tenantId}/", StringComparison.Ordinal))
        {
            throw new UnauthorizedAccessException("Storage path does not belong to the tenant.");
        }

        var absolute = Path.Combine(_rootPath, storagePath.Replace('/', Path.DirectorySeparatorChar));
        if (File.Exists(absolute))
        {
            File.Delete(absolute);
        }

        return Task.CompletedTask;
    }

    public Task<Stream?> OpenReadAsync(Guid tenantId, string storagePath, CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!storagePath.StartsWith($"{tenantId}/", StringComparison.Ordinal) ||
            storagePath.Contains('\\') || storagePath.Split('/').Any(segment => segment is "." or ".."))
        {
            throw new UnauthorizedAccessException("Storage path does not belong to the tenant.");
        }

        var tenantRoot = Path.GetFullPath(Path.Combine(_rootPath, tenantId.ToString())) + Path.DirectorySeparatorChar;
        var absolute = Path.GetFullPath(Path.Combine(_rootPath, storagePath));
        if (!absolute.StartsWith(tenantRoot, StringComparison.Ordinal))
        {
            throw new UnauthorizedAccessException("Storage path does not belong to the tenant.");
        }

        // Lexical containment is not sufficient when a tenant-controlled directory entry is a
        // symlink: reject links in every path component before opening the file.
        var current = Path.GetFullPath(_rootPath);
        foreach (var segment in storagePath.Split('/'))
        {
            current = Path.Combine(current, segment);
            FileSystemInfo entry = Directory.Exists(current) ? new DirectoryInfo(current) : new FileInfo(current);
            if (entry.LinkTarget is not null || (entry.Exists && (entry.Attributes & FileAttributes.ReparsePoint) != 0))
            {
                throw new UnauthorizedAccessException("Storage path must not contain symbolic links.");
            }
        }

        try
        {
            return Task.FromResult<Stream?>(new FileStream(absolute, FileMode.Open, FileAccess.Read, FileShare.Read,
                bufferSize: 81920, FileOptions.Asynchronous | FileOptions.SequentialScan));
        }
        catch (FileNotFoundException)
        {
            return Task.FromResult<Stream?>(null);
        }
        catch (DirectoryNotFoundException)
        {
            return Task.FromResult<Stream?>(null);
        }
    }

    /// <summary>
    /// Public URL of a stored key, normalized to a single slash join (hotfix 2026-12): the persisted value
    /// may carry backslashes or a leading/trailing slash. An empty key yields the base URL itself.
    /// </summary>
    public string GetPublicUrl(string storagePath)
    {
        var key = string.Join(
            '/',
            storagePath.Replace('\\', '/').Split('/', StringSplitOptions.RemoveEmptyEntries));

        return key.Length == 0 ? _publicBaseUrl : $"{_publicBaseUrl}/{key}";
    }

    private static string BuildRelativePath(Guid tenantId, string entity, Guid entityId, string fileName) =>
        $"{tenantId}/{entity}/{entityId}/{fileName}";
}

/// <summary>Local storage configuration.</summary>
public sealed class FileStorageOptions
{
    public const string SectionName = "FileStorage";

    public string RootPath { get; set; } = "storage";

    public string PublicBaseUrl { get; set; } = "/files";
}
