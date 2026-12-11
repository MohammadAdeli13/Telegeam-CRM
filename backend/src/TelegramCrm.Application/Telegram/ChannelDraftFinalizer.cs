using System.Globalization;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Application.Telegram;

/// <summary>
/// Asynchronous <c>channel.ingest</c> consumer: downloads media, parses the caption and flags duplicates
/// (v0.4.0-contract §4.3).
/// </summary>
/// <remarks>
/// Runs outside any tenant context (the outbox worker has none), so every query is explicitly tenant-scoped
/// with <c>IgnoreQueryFilters()</c>. Repeat runs are safe: media that already has a storage path is skipped,
/// a failed download is recorded as <c>media_fetch_failed</c>, and the draft still becomes <c>ready</c> so a
/// caption-only product can be published.
/// </remarks>
public sealed partial class ChannelDraftFinalizer
{
    /// <summary>Storage namespace for draft media; tenant isolation is enforced by <see cref="IFileStorageService"/>.</summary>
    public const string StorageEntity = "channel-drafts";

    /// <summary>Error marker stored on a media entry whose download failed.</summary>
    public const string MediaFetchFailed = "media_fetch_failed";

    /// <summary>Duplicate-detection window for identical captions.</summary>
    public static readonly TimeSpan DuplicateWindow = TimeSpan.FromHours(24);

    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly IAppDbContext _db;
    private readonly ITelegramMediaFetcher _media;
    private readonly IFileStorageService _storage;
    private readonly IClock _clock;
    private readonly ILogger<ChannelDraftFinalizer> _logger;

    public ChannelDraftFinalizer(
        IAppDbContext db,
        ITelegramMediaFetcher media,
        IFileStorageService storage,
        IClock clock,
        ILogger<ChannelDraftFinalizer> logger)
    {
        _db = db;
        _media = media;
        _storage = storage;
        _clock = clock;
        _logger = logger;
    }

    /// <summary>Finalises one draft; unknown ids and drafts outside collecting/ready are no-ops.</summary>
    public async Task FinalizeAsync(Guid draftId, CancellationToken cancellationToken = default)
    {
        var draft = await _db.ProductDrafts
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(d => d.Id == draftId, cancellationToken)
            .ConfigureAwait(false);

        if (draft is null)
        {
            return;
        }

        if (draft.Status is not (ProductDraft.StatusCollecting or ProductDraft.StatusReady))
        {
            return;
        }

        var now = _clock.UtcNow;
        var entries = ChannelMediaJson.Deserialize(draft.MediaJson).ToList();
        var mediaChanged = false;

        for (var index = 0; index < entries.Count; index++)
        {
            var entry = entries[index];
            if (!string.IsNullOrEmpty(entry.StoragePath) || string.IsNullOrEmpty(entry.FileId))
            {
                continue;
            }

            mediaChanged = true;
            var file = await _media.FetchAsync(entry.FileId, cancellationToken).ConfigureAwait(false);
            if (file is null)
            {
                entries[index] = entry with { Error = MediaFetchFailed };
                LogMediaFailed(draft.Id, entry.Position);
                continue;
            }

            var extension = string.IsNullOrWhiteSpace(file.Extension) ? "bin" : file.Extension.TrimStart('.');
            var fileName = string.Create(CultureInfo.InvariantCulture, $"{entry.Position}.{extension}");

            using var stream = new MemoryStream(file.Content, writable: false);
            var path = await _storage
                .SaveAsync(draft.TenantId, StorageEntity, draft.Id, fileName, stream, cancellationToken)
                .ConfigureAwait(false);

            entries[index] = entry with { StoragePath = path, Error = null };
        }

        if (mediaChanged)
        {
            draft.MediaJson = JsonSerializer.Serialize(entries, _json);
        }

        var parsed = ChannelCaptionParser.Parse(draft.Caption);
        draft.Title ??= parsed.Title;
        draft.Price ??= parsed.Price;
        draft.Description ??= parsed.Description;

        var normalizedTitle = NormalizeTitle(draft.Title);
        if (normalizedTitle.Length > 0 && draft.DuplicateOfProductId is null)
        {
            var products = await _db.Products
                .IgnoreQueryFilters()
                .AsNoTracking()
                .Where(p => p.TenantId == draft.TenantId)
                .Select(p => new { p.Id, p.Name })
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);

            var match = products.FirstOrDefault(p => NormalizeTitle(p.Name) == normalizedTitle);
            if (match is not null)
            {
                draft.DuplicateOfProductId = match.Id;
            }
        }

        if (normalizedTitle.Length > 0 &&
            draft.DuplicateOfProductId is null &&
            draft.DuplicateOfDraftId is null)
        {
            var since = now.Subtract(DuplicateWindow);
            var candidates = await _db.ProductDrafts
                .IgnoreQueryFilters()
                .AsNoTracking()
                .Where(d => d.TenantId == draft.TenantId
                    && d.Id != draft.Id
                    && d.CreatedAt >= since
                    && d.Caption != string.Empty)
                .OrderBy(d => d.CreatedAt)
                .Select(d => new { d.Id, d.Title, d.Caption })
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false);

            var match = candidates.FirstOrDefault(c =>
                NormalizeTitle(c.Title ?? ChannelCaptionParser.Parse(c.Caption).Title) == normalizedTitle);
            if (match is not null)
            {
                draft.DuplicateOfDraftId = match.Id;
            }
        }

        draft.Status = ProductDraft.StatusReady;
        draft.UpdatedAt = now;

        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Comparison key for duplicate detection: Persian/Arabic digits folded, zero-width marks removed,
    /// whitespace collapsed and case ignored. Returns an empty string for a missing title.
    /// </summary>
    public static string NormalizeTitle(string? title)
    {
        if (string.IsNullOrWhiteSpace(title))
        {
            return string.Empty;
        }

        var folded = ChannelCaptionParser.FoldDigits(title);
        var builder = new StringBuilder(folded.Length);
        var pendingSpace = false;

        foreach (var c in folded)
        {
            // ZWNJ joins Persian words on screen but must behave like a space here, or
            // "محصول‌آزمایشی" and "محصول آزمایشی" would never be seen as duplicates.
            if (c == '\u200C')
            {
                pendingSpace = builder.Length > 0;
                continue;
            }

            if (IsInvisible(c))
            {
                continue;
            }

            if (char.IsWhiteSpace(c))
            {
                pendingSpace = builder.Length > 0;
                continue;
            }

            if (pendingSpace)
            {
                builder.Append(' ');
                pendingSpace = false;
            }

            builder.Append(char.ToLowerInvariant(c));
        }

        return builder.ToString();
    }

    private static bool IsInvisible(char c) => c switch
    {
        '\u200B' or '\u200D' or '\u200E' or '\u200F' => true,
        >= '\u202A' and <= '\u202E' => true,
        '\u2066' or '\u2067' or '\u2068' or '\u2069' => true,
        '\uFEFF' => true,
        _ => false,
    };

    [LoggerMessage(
        EventId = 2401,
        Level = LogLevel.Warning,
        Message = "Channel media download failed for draft {DraftId}, position {Position}; keeping the draft caption-only.")]
    private partial void LogMediaFailed(Guid draftId, int position);
}
