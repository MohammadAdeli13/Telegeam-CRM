using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Merchant;

/// <summary>Body of <c>POST /api/v1/merchant/channel/posts/publish</c>.</summary>
public sealed record ChannelPublishRequest(Guid ProductId);

/// <summary>
/// Answer of an accepted publish. <c>queued</c> is always <c>true</c> on 202 — the post is delivered by the outbox
/// worker, never by the request (v0.4.0-contract §5.2).
/// </summary>
public sealed record ChannelPublishQueuedDto(bool Queued, long Revision, string IdempotencyKey);

/// <summary>The published state of one product's channel post (v0.4.0-contract §5.3).</summary>
public sealed record ChannelPostStateDto(
    Guid ProductId,
    long ChatId,
    IReadOnlyList<int> MessageIds,
    string Status,
    long PublishedRevision,
    string CaptionHash,
    string? LastError,
    DateTimeOffset UpdatedAt);

/// <summary>
/// Merchant side of the publishing lane: it accepts a publish, writes exactly one outbox event inside the
/// idempotent transaction and reports what is live. It never talks to Telegram (v0.4.0-contract §5.2).
/// </summary>
public sealed partial class ChannelPublishService : MerchantServiceBase
{
    private static readonly JsonSerializerOptions _payloadJson = new(JsonSerializerDefaults.Web);

    private readonly ILogger<ChannelPublishService> _logger;

    public ChannelPublishService(
        IAppDbContext db,
        ITenantContext tenantContext,
        IClock clock,
        ILogger<ChannelPublishService> logger)
        : base(db, tenantContext, clock)
    {
        _logger = logger;
    }

    /// <summary>
    /// Queues one publish of <paramref name="productId"/> and returns <c>202</c> semantics. The caller runs this
    /// inside <c>IdempotencyService.ExecuteAsync</c>, so a replay returns the stored body and writes nothing.
    /// </summary>
    /// <exception cref="DomainException"><c>channel_not_connected</c> when the shop has no active link.</exception>
    /// <exception cref="NotFoundException"><c>product_not_found</c> for a missing or foreign product.</exception>
    public async Task<ChannelPublishQueuedDto> PublishAsync(
        Guid productId,
        string idempotencyKey,
        CancellationToken cancellationToken = default)
    {
        var hasLink = await Db.ChannelLinks
            .AsNoTracking()
            .AnyAsync(link => link.IsActive, cancellationToken)
            .ConfigureAwait(false);
        if (!hasLink)
        {
            throw new DomainException(
                "channel_not_connected",
                "Connect a Telegram channel before publishing a product.");
        }

        // The tenant filter is the authorization boundary: a foreign product is indistinguishable from a missing one.
        var product = await Db.Products
            .AsNoTracking()
            .FirstOrDefaultAsync(candidate => candidate.Id == productId, cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("product_not_found", "Product was not found.");

        var revision = product.ChannelRevision;
        var newestPending = await NewestPendingRevisionAsync(
            OutboxEventTypes.ChannelPostPublish,
            productId,
            cancellationToken).ConfigureAwait(false);

        // Coalescing: a burst of publish clicks for the same revision leaves one pending row. A failed delivery is
        // already processed, so the retry after it is always queued.
        if (ChannelPublishRules.ShouldEnqueue(revision, newestPending))
        {
            var now = Clock.UtcNow;
            Db.OutboxMessages.Add(new OutboxMessage
            {
                Type = OutboxEventTypes.ChannelPostPublish,
                Payload = JsonSerializer.Serialize(new ChannelPostPublishOutboxPayload(productId, revision), _payloadJson),
                OccurredAt = now,
                NextAttemptAt = now,
                TenantId = TenantId,
            });

            await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
            LogPublishQueued(productId, revision);
        }

        return new ChannelPublishQueuedDto(Queued: true, revision, idempotencyKey);
    }

    /// <summary>
    /// The live post of one product, or <c>null</c> when nothing has been published yet. A foreign product is
    /// rejected exactly like a missing one.
    /// </summary>
    /// <exception cref="NotFoundException"><c>product_not_found</c> for a missing or foreign product.</exception>
    public async Task<ChannelPostStateDto?> GetPostAsync(
        Guid productId,
        CancellationToken cancellationToken = default)
    {
        var exists = await Db.Products
            .AsNoTracking()
            .AnyAsync(product => product.Id == productId, cancellationToken)
            .ConfigureAwait(false);
        if (!exists)
        {
            throw new NotFoundException("product_not_found", "Product was not found.");
        }

        var post = await Db.ChannelPosts
            .AsNoTracking()
            .Where(candidate => candidate.ProductId == productId)
            .OrderByDescending(candidate => candidate.UpdatedAt)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        return post is null
            ? null
            : new ChannelPostStateDto(
                post.ProductId,
                post.ChatId,
                post.MessageIds,
                post.Status,
                post.PublishedRevision,
                post.CaptionHash,
                post.LastError,
                post.UpdatedAt);
    }

    /// <summary>
    /// Highest revision among this product's undelivered rows of <paramref name="eventType"/> (payloads are jsonb,
    /// so the comparison happens in memory over the — deliberately small — pending window).
    /// </summary>
    private async Task<long?> NewestPendingRevisionAsync(
        string eventType,
        Guid productId,
        CancellationToken cancellationToken)
    {
        var payloads = await Db.OutboxMessages
            .AsNoTracking()
            .Where(message => message.Type == eventType &&
                message.ProcessedAt == null &&
                message.TenantId == TenantId)
            .Select(message => message.Payload)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        long? newest = null;
        foreach (var payload in payloads)
        {
            ChannelPostPublishOutboxPayload? parsed;
            try
            {
                parsed = JsonSerializer.Deserialize<ChannelPostPublishOutboxPayload>(payload, _payloadJson);
            }
            catch (JsonException)
            {
                continue;
            }

            if (parsed is null || parsed.ProductId != productId)
            {
                continue;
            }

            if (newest is null || parsed.Revision > newest.Value)
            {
                newest = parsed.Revision;
            }
        }

        return newest;
    }

    [LoggerMessage(
        EventId = 2101,
        Level = LogLevel.Information,
        Message = "Queued channel publish for product {ProductId} at revision {Revision}.")]
    private partial void LogPublishQueued(Guid productId, long revision);
}
