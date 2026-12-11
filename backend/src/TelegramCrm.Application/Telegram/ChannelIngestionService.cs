using System.Data.Common;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Application.Telegram;

/// <summary>
/// Turns linked-channel posts into <see cref="ProductDraft"/> rows (v0.4.0-contract §4.2).
/// </summary>
/// <remarks>
/// <para>
/// Attribution is by <c>ChannelLinks.ChatId</c> only: a <c>channel_post</c> uses its own chat, and a private
/// message uses the <c>forward_origin.chat</c> (or legacy <c>forward_from_chat</c>) — never the forwarding
/// user's membership or a userbot history.
/// </para>
/// <para>
/// The webhook runs without a tenant context, so every read here is explicitly tenant-scoped with
/// <c>IgnoreQueryFilters()</c>; the tenant comes from the resolved link, never from the payload.
/// </para>
/// <para>
/// Albums aggregate by <c>media_group_id</c> into one draft; every accepted update enqueues exactly one
/// <c>channel.ingest</c> outbox row dated 2 s in the future, which debounces finalisation and keeps all media
/// I/O out of the HTTP request.
/// </para>
/// </remarks>
public sealed partial class ChannelIngestionService
{
    /// <summary>SQLSTATE PostgreSQL raises for a unique-constraint violation.</summary>
    internal const string UniqueViolationSqlState = "23505";

    /// <summary>Channel drafts live 48 hours.</summary>
    public static readonly TimeSpan DraftTimeToLive = TimeSpan.FromHours(48);

    /// <summary>Outbox debounce before a draft is finalised.</summary>
    public static readonly TimeSpan Debounce = TimeSpan.FromSeconds(2);

    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly IAppDbContext _db;
    private readonly IClock _clock;
    private readonly ISystemTenantSetter _systemTenant;
    private readonly ILogger<ChannelIngestionService> _logger;

    public ChannelIngestionService(
        IAppDbContext db,
        IClock clock,
        ISystemTenantSetter systemTenant,
        ILogger<ChannelIngestionService> logger)
    {
        _db = db;
        _clock = clock;
        _systemTenant = systemTenant;
        _logger = logger;
    }

    /// <summary>
    /// Ingests <paramref name="update"/> when it comes from an active channel link; returns <c>false</c> when
    /// the update is unrelated (the caller then keeps its existing <c>/start</c> behaviour).
    /// </summary>
    public async Task<bool> TryIngestAsync(
        TelegramWebhookUpdate update,
        CancellationToken cancellationToken = default)
    {
        var content = ExtractContent(update);
        if (content is null)
        {
            return false;
        }

        var link = await _db.ChannelLinks
            .IgnoreQueryFilters()
            .AsNoTracking()
            .FirstOrDefaultAsync(
                l => l.ChatId == content.ChatId && l.IsActive,
                cancellationToken)
            .ConfigureAwait(false);

        if (link is null)
        {
            return false;
        }

        await IngestAsync(link.TenantId, content, cancellationToken).ConfigureAwait(false);
        return true;
    }

    /// <summary>
    /// Extracts the ingestible content from an update, or <c>null</c> when it is neither a channel post nor a
    /// private forwarded message carrying media/text.
    /// </summary>
    public static ChannelIngestContent? ExtractContent(TelegramWebhookUpdate update)
    {
        if (update.ChannelPost is { Chat: { } channelChat } post)
        {
            return BuildContent(post, channelChat.Id);
        }

        if (update.Message is { Chat: { } privateChat } message &&
            string.Equals(privateChat.Type, "private", StringComparison.OrdinalIgnoreCase))
        {
            var origin = message.ForwardOrigin?.Chat ?? message.ForwardFromChat;
            if (origin is null)
            {
                return null;
            }

            return BuildContent(message, origin.Id);
        }

        return null;
    }

    private static ChannelIngestContent? BuildContent(TelegramWebhookMessage message, long chatId)
    {
        var media = new List<ChannelMediaCandidate>(1);

        // A post carries one attachment kind; photos arrive as several sizes, largest last.
        if (message.Photo is { Count: > 0 } photos)
        {
            var largest = photos[^1];
            if (!string.IsNullOrWhiteSpace(largest.FileId))
            {
                media.Add(new ChannelMediaCandidate(largest.FileId, ChannelMediaKinds.Photo));
            }
        }
        else if (message.Video is { FileId: { Length: > 0 } videoId })
        {
            media.Add(new ChannelMediaCandidate(videoId, ChannelMediaKinds.Video));
        }
        else if (message.Document is { FileId: { Length: > 0 } documentId })
        {
            media.Add(new ChannelMediaCandidate(documentId, ChannelMediaKinds.Document));
        }

        if (media.Count == 0 && string.IsNullOrWhiteSpace(message.Caption))
        {
            return null;
        }

        return new ChannelIngestContent(
            checked((int)message.MessageId),
            chatId,
            string.IsNullOrWhiteSpace(message.MediaGroupId) ? null : message.MediaGroupId.Trim(),
            message.Caption,
            media);
    }

    private async Task IngestAsync(Guid tenantId, ChannelIngestContent content, CancellationToken cancellationToken)
    {
        var now = _clock.UtcNow;

        var session = await GetOrCreateSessionAsync(tenantId, content.ChatId, now, cancellationToken)
            .ConfigureAwait(false);

        ProductDraft? draft;
        if (content.MediaGroupId is { } groupId)
        {
            draft = await _db.ProductDrafts
                .IgnoreQueryFilters()
                .FirstOrDefaultAsync(
                    d => d.TenantId == tenantId
                        && d.SourceChatId == content.ChatId
                        && d.MediaGroupId == groupId
                        && (d.Status == ProductDraft.StatusCollecting || d.Status == ProductDraft.StatusReady),
                    cancellationToken)
                .ConfigureAwait(false);
        }
        else
        {
            // A single-message post is its own draft; the unique index on first_message_id makes a redelivered
            // update a no-op, and this pre-check keeps the deterministic path off the exception route.
            draft = await _db.ProductDrafts
                .IgnoreQueryFilters()
                .FirstOrDefaultAsync(
                    d => d.TenantId == tenantId
                        && d.SourceChatId == content.ChatId
                        && d.FirstMessageId == content.MessageId,
                    cancellationToken)
                .ConfigureAwait(false);
        }

        var isNew = draft is null;
        if (draft is null)
        {
            draft = new ProductDraft
            {
                TenantId = tenantId,
                SessionId = session.Id,
                MediaGroupId = content.MediaGroupId,
                SourceChatId = content.ChatId,
                SourceMessageIds = [content.MessageId],
                FirstMessageId = content.MessageId,
                Caption = content.Caption?.Trim() ?? string.Empty,
                MediaJson = ChannelMediaJson.Serialize(BuildEntries(content.Media, startPosition: 0)),
                Status = ProductDraft.StatusCollecting,
                ExpiresAt = now.Add(DraftTimeToLive),
                CreatedAt = now,
                UpdatedAt = now,
            };

            _db.ProductDrafts.Add(draft);
        }
        else
        {
            if (draft.SourceMessageIds.Contains(content.MessageId))
            {
                // Replayed update for a message already aggregated: no new draft, no new outbox row.
                return;
            }

            var ids = draft.SourceMessageIds
                .Append(content.MessageId)
                .Distinct()
                .Order()
                .ToArray();

            var existingMedia = ChannelMediaJson.Deserialize(draft.MediaJson);
            var appended = BuildEntries(content.Media, startPosition: existingMedia.Count);
            var media = existingMedia.Concat(appended).ToList();

            draft.SourceMessageIds = ids;
            draft.FirstMessageId = ids[0];
            draft.MediaJson = ChannelMediaJson.Serialize(media);
            draft.UpdatedAt = now;

            // First non-empty caption wins; a later, longer caption never overwrites it.
            if (string.IsNullOrWhiteSpace(draft.Caption) && !string.IsNullOrWhiteSpace(content.Caption))
            {
                draft.Caption = content.Caption.Trim();
            }
        }

        if (isNew)
        {
            session.DraftCount++;
            session.UpdatedAt = now;
        }

        _db.OutboxMessages.Add(new OutboxMessage
        {
            Type = OutboxEventTypes.ChannelIngest,
            Payload = JsonSerializer.Serialize(new ChannelIngestOutboxPayload(draft.Id), _json),
            OccurredAt = now.Add(Debounce),
            TenantId = tenantId,
            CreatedAt = now,
            UpdatedAt = now,
        });

        try
        {
            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (DbUpdateException exception) when (IsReplayRace(exception))
        {
            // A concurrent redelivery won the unique index: the draft exists exactly once, which is the
            // contract. The webhook still answers 200 and no second outbox row can resurrect the draft.
            LogReplayRace(tenantId, content.ChatId, content.MessageId);
        }
    }

    private async Task<IngestionSession> GetOrCreateSessionAsync(
        Guid tenantId,
        long chatId,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        // The webhook has no tenant principal; the tenant is already established by the ChannelLink lookup,
        // so declare it explicitly before the tenant guard runs.
        _systemTenant.SetSystemTenant(tenantId);

        var session = await _db.IngestionSessions
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(
                s => s.TenantId == tenantId && s.ChatId == chatId && s.Status == IngestionSession.StatusOpen,
                cancellationToken)
            .ConfigureAwait(false);

        if (session is not null)
        {
            return session;
        }

        session = new IngestionSession
        {
            TenantId = tenantId,
            ChatId = chatId,
            Status = IngestionSession.StatusOpen,
            DraftCount = 0,
            CreatedAt = now,
            UpdatedAt = now,
        };

        _db.IngestionSessions.Add(session);
        return session;
    }

    private static List<ChannelMediaEntry> BuildEntries(
        IReadOnlyList<ChannelMediaCandidate> media,
        int startPosition) =>
        media
            .Select((candidate, index) => new ChannelMediaEntry(
                candidate.FileId,
                candidate.Kind,
                startPosition + index))
            .ToList();

    private static bool IsReplayRace(DbUpdateException exception) =>
        exception.InnerException is DbException { SqlState: UniqueViolationSqlState }
        && exception.Entries.Any(entry =>
            entry.Entity is ProductDraft or ChannelLink or IngestionSession
            && entry.State is EntityState.Added);

    [LoggerMessage(
        EventId = 2400,
        Level = LogLevel.Information,
        Message = "Concurrent channel update replay lost the unique race for tenant {TenantId}, chat {ChatId}, message {MessageId}; treated as a no-op.")]
    private partial void LogReplayRace(Guid tenantId, long chatId, int messageId);
}
