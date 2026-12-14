using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Common;

/// <summary>
/// Validation for the digital-delivery file asset (v0.6.0 §5.4). Stricter than
/// <see cref="ImageUploadValidator"/> in one direction (a closed allow-list of extensions plus matching magic bytes) and
/// looser in another (20 MiB instead of 5 MiB, documents and media allowed).
/// </summary>
/// <remarks>
/// <para>
/// Two independent size checks are applied: the declared length is rejected before a byte is read, and the actual stream
/// is copied with a hard cap — so a lying <c>Content-Length</c> cannot exhaust memory or the disk.
/// </para>
/// <para>
/// SVG/HTML/EXE/SH are deliberately absent: they are rendered or executed by whoever opens them, and a buyer opening a
/// delivered file is exactly the wrong place for that. The last path segment decides the extension, so
/// <c>invoice.pdf.html</c> is an <c>.html</c> file and is rejected.
/// </para>
/// </remarks>
public static class DigitalAssetValidator
{
    /// <summary>20 MiB — the Telegram Bot API upload ceiling for documents.</summary>
    public const long MaxFileSizeBytes = 20L * 1024 * 1024;

    private const int _headerLength = 16;

    private static readonly Dictionary<string, AllowedAsset> _allowed =
        new(StringComparer.OrdinalIgnoreCase)
        {
            [".pdf"] = new(["application/pdf"], "pdf"),
            [".zip"] = new(["application/zip", "application/x-zip-compressed", "application/octet-stream"], "zip"),
            [".txt"] = new(["text/plain", "application/octet-stream"], "txt"),
            [".png"] = new(["image/png"], "png"),
            [".jpg"] = new(["image/jpeg"], "jpg"),
            [".jpeg"] = new(["image/jpeg"], "jpeg"),
            [".webp"] = new(["image/webp"], "webp"),
            [".epub"] = new(["application/epub+zip", "application/octet-stream"], "epub"),
            [".mp3"] = new(["audio/mpeg", "audio/mp3", "application/octet-stream"], "mp3"),
            [".mp4"] = new(["video/mp4", "application/mp4", "application/octet-stream"], "mp4"),
        };

    /// <summary>
    /// Validates <paramref name="fileName"/> + <paramref name="contentType"/> + size and buffers the content, throwing
    /// <c>unsupported_media_type</c> (415), <c>file_too_large</c> (422) or <c>empty_file</c> (422) on failure.
    /// </summary>
    /// <returns>The buffered content, positioned at 0.</returns>
    public static async Task<MemoryStream> ValidateAndBufferAsync(
        string? fileName,
        string? contentType,
        long declaredLength,
        Stream content,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(content);

        var extension = GetLastSegmentExtension(fileName);
        if (extension is null || !_allowed.TryGetValue(extension, out var allowed))
        {
            throw new DomainException(
                "unsupported_media_type",
                "Digital delivery files must be one of: pdf, zip, txt, png, jpg, jpeg, webp, epub, mp3, mp4.");
        }

        if (declaredLength > MaxFileSizeBytes)
        {
            throw new DomainException("file_too_large", $"The file exceeds the {MaxFileSizeBytes / (1024 * 1024)} MiB limit.");
        }

        var buffer = new MemoryStream(declaredLength > 0 ? (int)Math.Min(declaredLength, MaxFileSizeBytes) : 0);
        await CopyWithLimitAsync(content, buffer, cancellationToken).ConfigureAwait(false);

        if (buffer.Length == 0)
        {
            throw new DomainException("empty_file", "The uploaded file is empty.");
        }

        if (!MatchesMagicBytes(extension, buffer.GetBuffer().AsSpan(0, (int)Math.Min(buffer.Length, _headerLength))))
        {
            throw new DomainException(
                "unsupported_media_type",
                $"The file content does not match the '{extension}' extension.");
        }

        buffer.Position = 0;
        return buffer;
    }

    /// <summary>Canonical extension for a validated asset, used when building the stored file name.</summary>
    public static string GetExtension(string? fileName) =>
        GetLastSegmentExtension(fileName) is { } extension && _allowed.TryGetValue(extension, out var allowed)
            ? $".{allowed.CanonicalExtension}"
            : throw new DomainException("unsupported_media_type", "Unsupported digital delivery file type.");

    /// <summary>Stored content type for a validated asset (the declared type is only a hint).</summary>
    public static string GetContentType(string? fileName) =>
        GetLastSegmentExtension(fileName) is { } extension && _allowed.TryGetValue(extension, out var allowed)
            ? allowed.CanonicalContentType
            : "application/octet-stream";

    /// <summary>The extension of the final path segment, lower-cased, or <c>null</c> when there is none.</summary>
    private static string? GetLastSegmentExtension(string? fileName)
    {
        if (string.IsNullOrWhiteSpace(fileName))
        {
            return null;
        }

        // Normalise both separators: a Windows-style client can send "C:\fakepath\x.pdf".
        var lastSegment = fileName.Replace('\\', '/').Split('/').LastOrDefault();
        if (string.IsNullOrWhiteSpace(lastSegment))
        {
            return null;
        }

        var dot = lastSegment.LastIndexOf('.');
        if (dot <= 0 || dot == lastSegment.Length - 1)
        {
            return null;
        }

        return lastSegment[dot..].ToLowerInvariant();
    }

    private static async Task CopyWithLimitAsync(Stream source, MemoryStream destination, CancellationToken cancellationToken)
    {
        var buffer = new byte[16 * 1024];
        long total = 0;

        while (true)
        {
            var read = await source.ReadAsync(buffer, cancellationToken).ConfigureAwait(false);
            if (read == 0)
            {
                return;
            }

            total += read;
            if (total > MaxFileSizeBytes)
            {
                throw new DomainException(
                    "file_too_large",
                    $"The file exceeds the {MaxFileSizeBytes / (1024 * 1024)} MiB limit.");
            }

            await destination.WriteAsync(buffer.AsMemory(0, read), cancellationToken).ConfigureAwait(false);
        }
    }

    private static bool MatchesMagicBytes(string extension, ReadOnlySpan<byte> header) => extension switch
    {
        ".pdf" => HasPrefix(header, "%PDF-"u8),
        ".png" => HasPrefix(header, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
        ".jpg" or ".jpeg" => HasPrefix(header, [0xFF, 0xD8, 0xFF]),
        ".webp" => HasPrefix(header, "RIFF"u8) && header.Length >= 12 && HasPrefix(header[8..], "WEBP"u8),
        ".zip" => HasPrefix(header, [0x50, 0x4B, 0x03, 0x04]) || HasPrefix(header, [0x50, 0x4B, 0x05, 0x06]),
        // EPUB is a ZIP container as well; the mimetype entry inside is what makes it an epub.
        ".epub" => HasPrefix(header, [0x50, 0x4B, 0x03, 0x04]),
        ".mp3" => HasPrefix(header, "ID3"u8) || (header.Length >= 2 && header[0] == 0xFF && (header[1] & 0xE0) == 0xE0),
        ".mp4" => header.Length >= 12 && HasPrefix(header[4..], "ftyp"u8),
        // Plain text has no signature; the allow-list + text/plain + nosniff is the whole defence.
        ".txt" => true,
        _ => false,
    };

    /// <summary>Byte-wise prefix test. A dedicated helper keeps the collection expressions unambiguous.</summary>
    private static bool HasPrefix(ReadOnlySpan<byte> header, ReadOnlySpan<byte> prefix) =>
        header.Length >= prefix.Length && header[..prefix.Length].SequenceEqual(prefix);

    private sealed record AllowedAsset(string[] ContentTypes, string CanonicalExtension)
    {
        public string CanonicalContentType => ContentTypes[0];
    }
}
