using System.Text;

namespace TelegramCrm.Infrastructure.Storage;

/// <summary>
/// Pure decision logic behind the public <c>?download=1</c> media route: which storage paths may be
/// served, what content type a stored file has, and what attachment file name the response may
/// advertise.
/// </summary>
/// <remarks>
/// Deliberately free of ASP.NET Core types so the guard rails can be unit tested without booting a
/// host (the middleware in <c>TelegramCrm.Api</c> is only a thin shell over this).
/// </remarks>
public static class MediaDownload
{
    /// <summary>
    /// Attachment names are capped so a crafted upload name cannot produce a monstrous header. The
    /// extension is appended after the cap, so the real type survives.
    /// </summary>
    private const int _maxFileNameLength = 80;

    private const string _fallbackStem = "file";

    /// <summary>
    /// The only extensions the download route will serve. Keeping one allow-list means "can be
    /// downloaded" and "has a known content type" can never drift apart.
    /// </summary>
    private static readonly Dictionary<string, string> _contentTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        [".png"] = "image/png",
        [".jpg"] = "image/jpeg",
        [".jpeg"] = "image/jpeg",
        [".webp"] = "image/webp",
        [".gif"] = "image/gif",
        [".avif"] = "image/avif",
        [".bmp"] = "image/bmp",
    };

    /// <summary>
    /// Resolves <paramref name="relativePath"/> (the part of the request path after the public media
    /// base, e.g. <c>tenant/products/id/a.png</c>) to an existing file inside
    /// <paramref name="storageRoot"/>. Returns <see langword="null"/> for everything that must be a
    /// 404: rooted/absolute input, parent segments, a target outside the root after full
    /// normalisation, a missing file, or a directory.
    /// </summary>
    public static MediaDownloadTarget? TryResolve(string? storageRoot, string? relativePath)
    {
        if (string.IsNullOrWhiteSpace(storageRoot) || string.IsNullOrWhiteSpace(relativePath))
        {
            return null;
        }

        try
        {
            var root = Path.GetFullPath(storageRoot)
                .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);

            // A root of "/" would put the whole filesystem behind the route; refuse rather than serve.
            if (root.Length == 0)
            {
                return null;
            }

            // Exactly one leading separator is the boundary of the public request path
            // ("/files/x.png" -> "x.png"). Anything still rooted after that ("/files//etc/passwd"
            // -> "/etc/passwd") is absolute input and is refused by the check below.
            var candidate = relativePath[0] is '/' or '\\' ? relativePath[1..] : relativePath;

            if (candidate.Length == 0 ||
                candidate.Contains('\0') ||
                Path.IsPathRooted(candidate))
            {
                return null;
            }

            foreach (var segment in candidate.Split(['/', '\\'], StringSplitOptions.None))
            {
                if (segment is "..")
                {
                    return null;
                }
            }

            var fullPath = Path.GetFullPath(Path.Combine(root, candidate));

            // Defence in depth: the normalised target must sit under the root *as a directory*, so a
            // sibling such as "<root>-backup" can never be served.
            if (!fullPath.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.Ordinal))
            {
                return null;
            }

            if (GetContentType(Path.GetExtension(fullPath)) is null || !File.Exists(fullPath))
            {
                return null;
            }

            // The lexical prefix check above cannot see links: a *file* symlink, and just as
            // importantly an intermediate *directory* symlink (`<root>/tenant/link -> /outside`),
            // both resolve to bytes outside the root. Walk every component, replace each link with
            // its final target, and re-apply the containment rule to the physical path before a
            // single byte is served.
            var physicalPath = ResolvePhysicalPath(root, fullPath);
            if (physicalPath is null)
            {
                return null;
            }

            var contentType = GetContentType(Path.GetExtension(physicalPath));
            if (contentType is null || !File.Exists(physicalPath))
            {
                return null;
            }

            return new MediaDownloadTarget(physicalPath, contentType, BuildAttachmentFileName(physicalPath));
        }
        catch (Exception ex) when (ex is ArgumentException or IOException or NotSupportedException)
        {
            // A malformed or unusable path is a missing file, never a 500.
            return null;
        }
    }

    /// <summary>
    /// Walks <paramref name="fullPath"/> from <paramref name="root"/> one component at a time and
    /// replaces every symlink with its final target, so both a linked file and a linked directory
    /// are resolved the same way. Returns <see langword="null"/> when a link is broken, when a
    /// target escapes the root, or when the walk hits a parent segment.
    /// </summary>
    private static string? ResolvePhysicalPath(string root, string fullPath)
    {
        var relative = Path.GetRelativePath(root, fullPath);
        var current = root;

        foreach (var segment in relative.Split(
                     [Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar],
                     StringSplitOptions.RemoveEmptyEntries))
        {
            if (segment is "..")
            {
                return null;
            }

            current = Path.Combine(current, segment);

            var isDirectory = Directory.Exists(current);
            var isFile = !isDirectory && File.Exists(current);
            var linkTarget = isDirectory
                ? new DirectoryInfo(current).LinkTarget
                : isFile ? new FileInfo(current).LinkTarget : null;

            if (linkTarget is null)
            {
                continue;
            }

            var target = isDirectory
                ? new DirectoryInfo(current).ResolveLinkTarget(returnFinalTarget: true)
                : new FileInfo(current).ResolveLinkTarget(returnFinalTarget: true);

            if (target is null)
            {
                return null;
            }

            var resolved = Path.GetFullPath(target.FullName);
            if (!resolved.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.Ordinal))
            {
                return null;
            }

            current = resolved;
        }

        return current;
    }

    /// <summary>Content type for an allowed media extension (with the dot), otherwise <see langword="null"/>.</summary>
    public static string? GetContentType(string? fileExtension) =>
        fileExtension is not null && _contentTypes.TryGetValue(fileExtension, out var contentType)
            ? contentType
            : null;

    /// <summary>
    /// Builds the quoted <c>Content-Disposition</c> file name from a stored file name.
    /// </summary>
    /// <remarks>
    /// Output is ASCII <c>[A-Za-z0-9._-]</c> only: every other character (quote, CR, LF, backslash,
    /// control chars, any non-ASCII byte) becomes <c>-</c>, so header injection is impossible by
    /// construction rather than by escaping. The result is never empty and keeps the real extension.
    /// </remarks>
    public static string BuildAttachmentFileName(string? storedFileName)
    {
        var fileName = Path.GetFileName(storedFileName ?? string.Empty);
        var extension = Path.GetExtension(fileName);
        var safeExtension = GetContentType(extension) is null ? string.Empty : extension.ToLowerInvariant();

        var stem = fileName[..(fileName.Length - extension.Length)];
        var safeStem = Sanitize(stem).Trim('.');
        if (safeStem.Length == 0)
        {
            safeStem = _fallbackStem;
        }

        var budget = _maxFileNameLength - safeExtension.Length;
        if (safeStem.Length > budget)
        {
            safeStem = safeStem[..budget].Trim('.');
        }

        return safeStem.Length == 0 ? _fallbackStem + safeExtension : safeStem + safeExtension;
    }

    private static string Sanitize(string value)
    {
        var builder = new StringBuilder(value.Length);
        foreach (var character in value)
        {
            builder.Append(IsSafeCharacter(character) ? character : '-');
        }

        return builder.ToString();
    }

    private static bool IsSafeCharacter(char character) =>
        character is (>= 'a' and <= 'z')
            or (>= 'A' and <= 'Z')
            or (>= '0' and <= '9')
            or '.'
            or '_'
            or '-';
}

/// <summary>A file inside the storage root that may be handed to the client as an attachment.</summary>
/// <param name="FullPath">Absolute, normalised path of the existing file.</param>
/// <param name="ContentType">MIME type derived from the allow-listed extension.</param>
/// <param name="DownloadFileName">Header-safe ASCII file name for <c>Content-Disposition</c>.</param>
public sealed record MediaDownloadTarget(string FullPath, string ContentType, string DownloadFileName);
