using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Features;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// Keeps the live channel post in step with the product it was published from (v0.4.0-contract §5.2,
/// flag <c>channel.captionSync</c>).
/// </summary>
/// <remarks>
/// <para>
/// Every channel-visible change bumps <c>Products.ChannelRevision</c> — unconditionally, even when caption sync is
/// off — because the revision is what makes a delayed delivery harmless: an event that carries an older revision
/// loses against the post's stored one. Queueing is the conditional part: it needs the flag, an existing post, a
/// buildable deep link and a revision that is newer than the newest undelivered event.
/// </para>
/// <para>
/// Both the revision bump and the outbox row are written by the caller's transaction, so a rolled-back product
/// update never leaves an edit queued.
/// </para>
/// </remarks>
public sealed partial class ChannelCaptionSyncService
{
    private static readonly JsonSerializerOptions _payloadJson = new(JsonSerializerDefaults.Web);

    private readonly IAppDbContext _db;
    private readonly FeatureFlagService _features;
    private readonly MiniAppLinkBuilder _miniAppLinks;
    private readonly IClock _clock;
    private readonly ILogger<ChannelCaptionSyncService> _logger;

    public ChannelCaptionSyncService(
        IAppDbContext db,
        FeatureFlagService features,
        MiniAppLinkBuilder miniAppLinks,
        IClock clock,
        ILogger<ChannelCaptionSyncService> logger)
    {
        _db = db;
        _features = features;
        _miniAppLinks = miniAppLinks;
        _clock = clock;
        _logger = logger;
    }

    /// <summary>
    /// Queues at most one caption update for an already-tracked product whose revision the caller just bumped. The
    /// caller owns the bump so that a product update which changes nothing never advances the revision.
    /// </summary>
    public async Task<bool> QueueUpdateAsync(Product product, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(product);
        return await MaybeEnqueueAsync(product, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Advances the channel-visible revision of a tracked product (whose <c>Variants</c> must already be
    /// loaded) and queues at most one caption update in the caller's unit of work. The revision bump is
    /// unconditional — even with caption sync off — so a delayed delivery still loses against a newer post;
    /// only enqueueing is gated on the flag and a live post. The caller owns <c>SaveChangesAsync</c>.
    /// </summary>
    public async Task<bool> BumpAsync(Product product, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(product);

        product.ChannelRevision++;
        product.UpdatedAt = _clock.UtcNow;

        return await MaybeEnqueueAsync(product, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Bumps the revision of a product changed by a set-based update (stock, bulk discount) and queues at most one
    /// caption update. The re-read is <c>AsNoTracking</c> so the fresh row — including the stock/price the
    /// statement just wrote — is what the caption hash is computed from.
    /// </summary>
    public async Task<bool> BumpAsync(Guid productId, CancellationToken cancellationToken = default)
    {
        var affected = await _db.Products
            .Where(product => product.Id == productId)
            .ExecuteUpdateAsync(
                setters => setters.SetProperty(
                    product => product.ChannelRevision,
                    product => product.ChannelRevision + 1),
                cancellationToken)
            .ConfigureAwait(false);

        if (affected == 0)
        {
            return false;
        }

        var product = await _db.Products
            .AsNoTracking()
            // v0.7.0 §3.1: the re-composed caption is variant-aware, so the variant rows ride along.
            .Include(candidate => candidate.Variants)
            .FirstOrDefaultAsync(candidate => candidate.Id == productId, cancellationToken)
            .ConfigureAwait(false);

        return product is not null && await MaybeEnqueueAsync(product, cancellationToken).ConfigureAwait(false);
    }

    private async Task<bool> MaybeEnqueueAsync(Product product, CancellationToken cancellationToken)
    {
        // channel.captionSync declares channel.publishing and channel.ingestion as prerequisites; checking both here
        // keeps a hand-edited flag row from editing posts it should not touch.
        if (!await _features.IsEnabledAsync(FeatureFlagKeys.ChannelCaptionSync, cancellationToken).ConfigureAwait(false) ||
            !await _features.IsEnabledAsync(FeatureFlagKeys.ChannelPublishing, cancellationToken).ConfigureAwait(false))
        {
            return false;
        }

        var post = await _db.ChannelPosts
            .AsNoTracking()
            .Where(candidate => candidate.ProductId == product.Id)
            .OrderByDescending(candidate => candidate.UpdatedAt)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        // No post means nothing to edit: the next publish sends the current content anyway.
        if (post is null)
        {
            return false;
        }

        var tenant = await _db.Tenants
            .AsNoTracking()
            .FirstOrDefaultAsync(candidate => candidate.Id == product.TenantId, cancellationToken)
            .ConfigureAwait(false);
        var deepLink = _miniAppLinks.BuildProductLink(tenant?.Slug, product.Id);
        if (tenant is null || deepLink is null)
        {
            return false;
        }

        // The hash must describe exactly what the post will show, so the media shape is derived the same way the
        // worker derives it — from the live post, never from the product's current images.
        var hasMedia = post.MediaGroupId is not null || post.MessageIds.Length > 1;
        var captionSpecifications = await ProductCaptionSpecifications
            .LoadAsync(_db, product, cancellationToken)
            .ConfigureAwait(false);
        var caption = ChannelPublishCaptionBuilder.Build(
            product, tenant, deepLink, hasMedia, captionSpecifications);

        if (!ChannelPublishRules.ShouldEditCaption(product.ChannelRevision, post.PublishedRevision, caption.Hash, post.CaptionHash))
        {
            return false;
        }

        var newestPending = await NewestPendingUpdateRevisionAsync(product.Id, product.TenantId, cancellationToken)
            .ConfigureAwait(false);
        if (!ChannelPublishRules.ShouldEnqueue(product.ChannelRevision, newestPending))
        {
            return false;
        }

        var now = _clock.UtcNow;
        _db.OutboxMessages.Add(new OutboxMessage
        {
            Type = OutboxEventTypes.ChannelPostUpdate,
            Payload = JsonSerializer.Serialize(
                new ChannelPostUpdateOutboxPayload(product.Id, product.ChannelRevision, caption.Hash),
                _payloadJson),
            OccurredAt = now,
            NextAttemptAt = now,
            TenantId = product.TenantId,
        });

        LogCaptionUpdateQueued(product.Id, product.ChannelRevision);

        return true;
    }

    private async Task<long?> NewestPendingUpdateRevisionAsync(
        Guid productId,
        Guid tenantId,
        CancellationToken cancellationToken)
    {
        var payloads = await _db.OutboxMessages
            .AsNoTracking()
            .Where(message => message.Type == OutboxEventTypes.ChannelPostUpdate &&
                message.ProcessedAt == null &&
                message.TenantId == tenantId)
            .Select(message => message.Payload)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        long? newest = null;
        foreach (var payload in payloads)
        {
            ChannelPostUpdateOutboxPayload? parsed;
            try
            {
                parsed = JsonSerializer.Deserialize<ChannelPostUpdateOutboxPayload>(payload, _payloadJson);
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
        EventId = 2107,
        Level = LogLevel.Information,
        Message = "Queued a channel caption update for product {ProductId} at revision {Revision}.")]
    private partial void LogCaptionUpdateQueued(Guid productId, long revision);
}
