using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Features;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// Outcome of one channel dispatch. <see cref="Terminal"/> means "do not retry": either the post is live or the
/// delivery can never succeed (revoked rights, unusable configuration, exhausted attempts).
/// </summary>
public sealed record ChannelDispatchResult(bool Terminal, string? TerminalError)
{
    public static ChannelDispatchResult Done() => new(Terminal: false, TerminalError: null);
}

/// <summary>
/// Delivers <c>channel.post.publish</c> / <c>channel.post.update</c> outbox events to the linked channel
/// (v0.4.0-contract §5.2, ADR-0017 D6).
/// </summary>
/// <remarks>
/// <para>
/// The worker is tenant-blind: the outbox processor runs outside any request, so every query here filters by the
/// tenant that owns the product explicitly instead of relying on the ambient tenant filter. The product id, being a
/// global primary key, is the entry point from which the owning tenant is discovered.
/// </para>
/// <para>
/// Two invariants drive the design: a product is never posted twice (the unique <c>(tenant, product, chat)</c> row
/// turns the second publish into an in-place edit), and a delayed event never regresses the channel (the revision
/// and caption-hash guards, plus a conditional UPDATE that only wins while it carries the newest revision).
/// </para>
/// </remarks>
public sealed partial class ChannelPostWorker
{
    private readonly IAppDbContext _db;
    private readonly ITelegramBotSender _sender;
    private readonly ITelegramChatLookup _chatLookup;
    private readonly IFileStorageService _storage;
    private readonly MiniAppLinkBuilder _miniAppLinks;
    private readonly FeaturesOptions _features;
    private readonly IClock _clock;
    private readonly ISystemTenantSetter _tenantSetter;
    private readonly ILogger<ChannelPostWorker> _logger;

    public ChannelPostWorker(
        IAppDbContext db,
        ITelegramBotSender sender,
        ITelegramChatLookup chatLookup,
        IFileStorageService storage,
        MiniAppLinkBuilder miniAppLinks,
        FeaturesOptions features,
        IClock clock,
        ISystemTenantSetter tenantSetter,
        ILogger<ChannelPostWorker> logger)
    {
        _db = db;
        _sender = sender;
        _chatLookup = chatLookup;
        _storage = storage;
        _miniAppLinks = miniAppLinks;
        _features = features;
        _clock = clock;
        _tenantSetter = tenantSetter;
        _logger = logger;
    }

    /// <summary>Publishes a product, or edits the existing post of the same product when one already exists.</summary>
    public async Task<ChannelDispatchResult> PublishAsync(
        Guid productId,
        long revision,
        int attempt,
        string? lastError,
        CancellationToken cancellationToken = default)
    {
        var product = await LoadProductAsync(productId, cancellationToken).ConfigureAwait(false);
        if (product is null)
        {
            // The product was deleted between the click and delivery: nothing to publish, nothing to retry.
            return ChannelDispatchResult.Done();
        }

        // The outbox runs outside any request, so there is no ambient tenant: adopt the product's own tenant before
        // the first write, which is what the tenant guard and the global filter need to allow the insert.
        _tenantSetter.SetSystemTenant(product.TenantId);

        if (attempt >= ChannelPublishRules.MaxAttempts)
        {
            var finalError = lastError ?? "channel_send_failed";
            await MarkFailedAsync(product.TenantId, product.Id, null, finalError, revision, cancellationToken)
                .ConfigureAwait(false);
            return new ChannelDispatchResult(Terminal: true, finalError);
        }

        var tenant = await LoadTenantAsync(product.TenantId, cancellationToken).ConfigureAwait(false);
        var link = await LoadLinkAsync(product.TenantId, cancellationToken).ConfigureAwait(false);
        if (link is null)
        {
            await MarkFailedAsync(product.TenantId, product.Id, null, "channel_not_connected", revision, cancellationToken)
                .ConfigureAwait(false);
            return new ChannelDispatchResult(Terminal: true, "channel_not_connected");
        }

        if (!await _chatLookup.GetChatMemberAsync(link.ChatId, cancellationToken).ConfigureAwait(false))
        {
            // Rights are re-verified at publish time: the link may be older than a revoked administrator role.
            await MarkFailedAsync(
                    product.TenantId,
                    product.Id,
                    link.ChatId,
                    ChannelPost.ErrorPermissionDenied,
                    revision,
                    cancellationToken)
                .ConfigureAwait(false);
            LogPublishRefused(product.Id, link.ChatId);
            return new ChannelDispatchResult(Terminal: true, ChannelPost.ErrorPermissionDenied);
        }

        var deepLink = _miniAppLinks.BuildProductLink(tenant?.Slug, product.Id);
        if (deepLink is null)
        {
            await MarkFailedAsync(product.TenantId, product.Id, link.ChatId, "channel_not_configured", revision, cancellationToken)
                .ConfigureAwait(false);
            return new ChannelDispatchResult(Terminal: true, "channel_not_configured");
        }

        var streams = new List<Stream>();
        try
        {
            var photos = await LoadPhotosAsync(product, streams, cancellationToken).ConfigureAwait(false);

            // The wire shape is decided here, once: the photos we actually loaded. It is stored on the row because a
            // single photo leaves no trace in the Bot API answer (no album id, one message id), so re-deriving it from
            // the ids at edit time cannot distinguish a photo caption from a text message.
            var hasMedia = photos.Count > 0;
            var captionSpecifications = await ProductCaptionSpecifications
                .LoadAsync(_db, product, cancellationToken)
                .ConfigureAwait(false);
            var caption = ChannelPublishCaptionBuilder.Build(
                product, tenant!, deepLink, hasMedia, captionSpecifications);

            var existing = await FindPostAsync(product.TenantId, product.Id, link.ChatId, cancellationToken)
                .ConfigureAwait(false);
            if (existing is null)
            {
                var sent = await _sender
                    .SendChannelPostMediaAsync(link.ChatId, caption.Html, photos, cancellationToken)
                    .ConfigureAwait(false);

                // A body that does not fit the media limit is published as the compact card plus ONE follow-up
                // message carrying the specifications and description (ADR-0020 D1) — never truncated.
                var followUpId = await SendFollowUpAsync(link.ChatId, caption, product.Id, cancellationToken)
                    .ConfigureAwait(false);

                // Entity has no default and no interceptor, so an insert that forgets these two columns stores
                // 0001-01-01 and the merchant card renders «۱۱ دی -۶۲۱»: the stamps are part of the contract.
                var now = _clock.UtcNow;
                _db.ChannelPosts.Add(new ChannelPost
                {
                    TenantId = product.TenantId,
                    ProductId = product.Id,
                    ChatId = link.ChatId,
                    MessageIds = sent.MessageIds.ToArray(),
                    MediaGroupId = sent.MediaGroupId,
                    HasMedia = hasMedia,
                    FollowUpMessageId = followUpId,
                    PublishedRevision = revision,
                    CaptionHash = caption.Hash,
                    Status = ChannelPost.StatusPublished,
                    LastError = null,
                    CreatedAt = now,
                    UpdatedAt = now,
                });

                await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
                LogPublished(product.Id, link.ChatId, revision, sent.MessageIds.Count);
                return ChannelDispatchResult.Done();
            }

            // A post already exists for this product: republishing means editing it, never posting a duplicate, and
            // never touching an unchanged card (the revision or hash guard decides). The budget follows the stored
            // shape of the live message — not today's photo list — because an edit never re-sends the media: a photo
            // post whose images were all removed is still a photo message, and a text post that gained images stays
            // text until it is actually sent again.
            var editCompose = ComposeBody(product, tenant!, deepLink, captionSpecifications);
            var editHasMedia = existing.HasMedia;
            var editCaption = editCompose(editHasMedia);
            if (!ChannelPublishRules.ShouldEditCaption(
                    revision, existing.PublishedRevision, editCaption.Hash, existing.CaptionHash))
            {
                LogCaptionSkipped(product.Id, revision);
                return ChannelDispatchResult.Done();
            }

            return await EditAsync(
                    product,
                    existing,
                    editCaption,
                    editHasMedia,
                    editCompose,
                    revision,
                    cancellationToken)
                .ConfigureAwait(false);
        }
        finally
        {
            foreach (var stream in streams)
            {
                await stream.DisposeAsync().ConfigureAwait(false);
            }
        }
    }

    /// <summary>
    /// Applies a caption update, dropping anything that is older than the live post or already identical to it.
    /// </summary>
    public async Task<ChannelDispatchResult> UpdateCaptionAsync(
        Guid productId,
        long revision,
        string captionHash,
        int attempt,
        string? lastError,
        CancellationToken cancellationToken = default)
    {
        var product = await LoadProductAsync(productId, cancellationToken).ConfigureAwait(false);
        if (product is null)
        {
            return ChannelDispatchResult.Done();
        }

        _tenantSetter.SetSystemTenant(product.TenantId);

        if (attempt >= ChannelPublishRules.MaxAttempts)
        {
            var finalError = lastError ?? "channel_send_failed";
            await MarkFailedAsync(product.TenantId, product.Id, null, finalError, revision, cancellationToken)
                .ConfigureAwait(false);
            return new ChannelDispatchResult(Terminal: true, finalError);
        }

        // Caption sync is a per-tenant opt-in that can be turned off after the event was queued; a shop without it
        // must never wake up to an edited post.
        var tenant = await LoadTenantAsync(product.TenantId, cancellationToken).ConfigureAwait(false);
        if (tenant is null || !_features.Enabled ||
            !TenantFeatureFlags.FromJson(tenant.FeatureFlags).IsEnabled(FeatureFlagKeys.ChannelCaptionSync))
        {
            return ChannelDispatchResult.Done();
        }

        var post = await FindPostForProductAsync(product.TenantId, product.Id, cancellationToken).ConfigureAwait(false);
        if (post is null || post.Status == ChannelPost.StatusFailed)
        {
            // Nothing published (the publish event carries the content) or the post is dead: never resurrect it.
            return ChannelDispatchResult.Done();
        }

        var deepLink = _miniAppLinks.BuildProductLink(tenant.Slug, product.Id);
        if (deepLink is null)
        {
            return ChannelDispatchResult.Done();
        }

        // Render from the live product before deciding whether the event is stale. The event hash is only a
        // coalescing hint; the persisted CaptionHash must be compared with the caption that would actually be sent.
        // This is intentional for revision equality: a format/hash repair at the same Product.ChannelRevision still
        // edits Telegram and persists the repaired hash.
        var captionSpecifications = await ProductCaptionSpecifications
            .LoadAsync(_db, product, cancellationToken)
            .ConfigureAwait(false);
        var compose = ComposeBody(product, tenant, deepLink, captionSpecifications);
        var caption = compose(post.HasMedia);
        if (!ChannelPublishRules.ShouldEditCaption(revision, post.PublishedRevision, caption.Hash, post.CaptionHash))
        {
            LogCaptionSkipped(product.Id, revision);
            return ChannelDispatchResult.Done();
        }

        // The budget follows the message that is actually live, not today's photo list and not a guess from the ids:
        // a single photo is sent with sendPhoto and comes back with no album id and one message id. `HasMedia` was
        // stamped when the post was sent, which is the only place that fact was ever known (QA sweep §7.4).
        return await EditAsync(product, post, caption, post.HasMedia, compose, revision, cancellationToken)
            .ConfigureAwait(false);
    }

    /// <summary>
    /// Composes the post body for a message shape: <c>true</c> for a caption (1024 characters), <c>false</c> for a
    /// text body (4096). Passed into <see cref="EditAsync"/> so the recovery path can rebuild the same content inside
    /// the media budget without the caller having to hand over the shop and the link again.
    /// </summary>
    private static Func<bool, ChannelPublishCaption> ComposeBody(
        Product product,
        Tenant tenant,
        string deepLink,
        IReadOnlyList<CaptionSpecificationRow> specifications) =>
        hasMedia => ChannelPublishCaptionBuilder.Build(product, tenant, deepLink, hasMedia, specifications);

    /// <summary>
    /// Edits the live message in place and records the revision with a conditional UPDATE, so a delayed event can
    /// never overwrite a newer one even when two workers run concurrently.
    /// </summary>
    /// <remarks>
    /// When the Bot API answers «message caption is too long» although the row says the post is text, the row is
    /// wrong about the wire: the message is a photo/album and its caption limit is 1024. Rather than retrying a body
    /// that will always be refused (six attempts, then a post marked failed for a content change that is perfectly
    /// legal), the body is rebuilt inside the media budget — compact card plus the follow-up message, exactly the
    /// publish shape — and the row's <see cref="ChannelPost.HasMedia"/> is corrected so the next edit needs no
    /// recovery at all.
    /// </remarks>
    private async Task<ChannelDispatchResult> EditAsync(
        Product product,
        ChannelPost post,
        ChannelPublishCaption caption,
        bool hasMedia,
        Func<bool, ChannelPublishCaption> compose,
        long revision,
        CancellationToken cancellationToken)
    {
        // Only the first message of a post carries the caption: an album's remaining items were sent without one,
        // so there is no second caption that could drift. This is why one id is edited and one hash is stored.
        var messageId = post.MessageIds.Length > 0 ? post.MessageIds[0] : 0;
        if (messageId == 0)
        {
            return ChannelDispatchResult.Done();
        }

        try
        {
            await _sender
                .EditChannelPostAsync(post.ChatId, messageId, caption.Html, cancellationToken)
                .ConfigureAwait(false);
        }
        catch (Exception exception) when (!hasMedia && IsCaptionTooLong(exception))
        {
            LogCaptionTooLong(product.Id, post.Id, messageId);
            hasMedia = true;
            caption = compose(hasMedia);
            await _sender
                .EditChannelPostAsync(post.ChatId, messageId, caption.Html, cancellationToken)
                .ConfigureAwait(false);
        }

        // The follow-up message is part of the live post, exactly like the caption: an edit maintains it with the
        // rules the publish path used to create it. Overflow present → exactly one follow-up, edited in place or
        // sent and stamped; overflow gone → the message is deleted and the id cleared, so the channel never shows a
        // stale remainder under a caption that already contains everything.
        var followUpId = post.FollowUpMessageId;
        var sentFollowUp = false;
        if (caption.FollowUpHtml is { Length: > 0 } overflow)
        {
            if (followUpId is { } existingFollowUpId)
            {
                await _sender
                    .EditChannelFollowUpAsync(post.ChatId, existingFollowUpId, overflow, TelegramParseMode.Html, cancellationToken)
                    .ConfigureAwait(false);
            }
            else
            {
                followUpId = await _sender
                    .SendChannelFollowUpAsync(post.ChatId, overflow, TelegramParseMode.Html, cancellationToken)
                    .ConfigureAwait(false);
                sentFollowUp = true;
            }
        }
        else if (followUpId is { } staleFollowUpId)
        {
            await _sender
                .DeleteChannelMessageAsync(post.ChatId, staleFollowUpId, cancellationToken)
                .ConfigureAwait(false);
            followUpId = null;
        }

        var now = _clock.UtcNow;
        var affected = await _db.ChannelPosts
            .IgnoreQueryFilters()
            .Where(row => row.Id == post.Id &&
                row.TenantId == product.TenantId &&
                row.PublishedRevision <= revision)
            .ExecuteUpdateAsync(
                setters => setters
                    .SetProperty(row => row.PublishedRevision, revision)
                    .SetProperty(row => row.Status, ChannelPost.StatusEdited)
                    .SetProperty(row => row.CaptionHash, caption.Hash)
                    .SetProperty(row => row.FollowUpMessageId, followUpId)
                    // Self-healing: a recovered post now carries the shape the Bot API proved it has, so the next
                    // edit composes straight into the media budget instead of hitting the recovery path again.
                    .SetProperty(row => row.HasMedia, hasMedia)
                    .SetProperty(row => row.LastError, (string?)null)
                    .SetProperty(row => row.UpdatedAt, now),
                cancellationToken)
            .ConfigureAwait(false);

        if (affected == 0)
        {
            // A newer revision committed between our guard and this UPDATE. The channel now shows content built
            // from the current product, so nothing is wrong on Telegram's side — only the stored revision is left
            // to the winner of that race.
            LogCaptionRaceLost(product.Id, revision);
            if (sentFollowUp && followUpId is { } untracked)
            {
                // Nobody will ever edit or delete this message: it carries text the winning revision has already
                // replaced, so drop it instead of leaving an untracked duplicate under the post.
                await DeleteQuietlyAsync(post.ChatId, untracked, product.Id, cancellationToken)
                    .ConfigureAwait(false);
            }

            return ChannelDispatchResult.Done();
        }

        LogEdited(post.Id, product.Id, revision);
        return ChannelDispatchResult.Done();
    }

    /// <summary>
    /// Sends the overflow remainder of a post as exactly one plain-text message and returns its id, or <c>null</c>
    /// when there is no remainder or the send did not go through.
    /// </summary>
    /// <remarks>
    /// The invariant this method upholds: <c>ChannelPost.FollowUpMessageId</c> is the live remainder message, and it is
    /// written in the same commit as the caption hash. A <c>null</c> id with a non-empty remainder therefore means
    /// «not on Telegram yet», not «content lost» — the next edit retries the send. That is why a failure here is
    /// best-effort: the media post, and with it the product, is already live, so failing the outbox attempt would
    /// republish the product a second time. The warning is the signal that the channel is missing part of a post.
    /// </remarks>
    private async Task<long?> SendFollowUpAsync(
        long chatId,
        ChannelPublishCaption caption,
        Guid productId,
        CancellationToken cancellationToken)
    {
        if (caption.FollowUpHtml is not { Length: > 0 } overflow)
        {
            return null;
        }

        try
        {
            return await _sender
                .SendChannelFollowUpAsync(chatId, overflow, TelegramParseMode.Html, cancellationToken)
                .ConfigureAwait(false);
        }
        catch (Exception exception) when (!cancellationToken.IsCancellationRequested)
        {
            LogFollowUpFailed(productId, chatId, exception.GetType().Name, exception.Message);
            return null;
        }
    }

    /// <summary>Removes a message whose id was never committed, without letting the cleanup fail the dispatch.</summary>
    private async Task DeleteQuietlyAsync(long chatId, long messageId, Guid productId, CancellationToken cancellationToken)
    {
        try
        {
            await _sender.DeleteChannelMessageAsync(chatId, messageId, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception exception) when (!cancellationToken.IsCancellationRequested)
        {
            LogFollowUpFailed(productId, chatId, exception.GetType().Name, exception.Message);
        }
    }

    /// <summary>
    /// True when the failure was the Bot API refusing the body as longer than the caption limit of a media message —
    /// the one signal that the live message's shape is media while the stored row says text.
    /// </summary>
    /// <remarks>
    /// The sender maps that refusal to <see cref="DomainException"/> with
    /// <see cref="ChannelPublishRules.CaptionTooLongErrorCode"/>; the raw client description is matched as well so a
    /// different transport, or a fake in a test, cannot quietly lose the recovery by phrasing it its own way.
    /// </remarks>
    private static bool IsCaptionTooLong(Exception exception) =>
        exception is DomainException { Code: ChannelPublishRules.CaptionTooLongErrorCode } ||
        exception.Message.Contains("caption is too long", StringComparison.OrdinalIgnoreCase);

    private async Task MarkFailedAsync(
        Guid tenantId,
        Guid productId,
        long? chatId,
        string errorCode,
        long revision,
        CancellationToken cancellationToken)
    {
        var now = _clock.UtcNow;

        if (chatId is { } id)
        {
            var affected = await _db.ChannelPosts
                .IgnoreQueryFilters()
                .Where(row => row.TenantId == tenantId && row.ProductId == productId && row.ChatId == id)
                .ExecuteUpdateAsync(
                    setters => setters
                        .SetProperty(row => row.Status, ChannelPost.StatusFailed)
                        .SetProperty(row => row.LastError, errorCode)
                        .SetProperty(row => row.UpdatedAt, now),
                    cancellationToken)
                .ConfigureAwait(false);
            if (affected > 0)
            {
                return;
            }

            // No row for this chat yet. A terminal failure that happened before the chat was known left a
            // ChatId = 0 sentinel; adopt it (so a later successful publish updates the same row instead of
            // leaving a phantom failure next to it) rather than adding a second row for the same product.
            var adopted = await _db.ChannelPosts
                .IgnoreQueryFilters()
                .Where(row => row.TenantId == tenantId && row.ProductId == productId && row.ChatId == 0)
                .ExecuteUpdateAsync(
                    setters => setters
                        .SetProperty(row => row.ChatId, row => id)
                        .SetProperty(row => row.Status, ChannelPost.StatusFailed)
                        .SetProperty(row => row.LastError, errorCode)
                        .SetProperty(row => row.UpdatedAt, now),
                    cancellationToken)
                .ConfigureAwait(false);
            if (adopted > 0)
            {
                return;
            }
        }
        else
        {
            // No chat id at hand: only ever touch the sentinel row, never create a second bare one.
            var affected = await _db.ChannelPosts
                .IgnoreQueryFilters()
                .Where(row => row.TenantId == tenantId && row.ProductId == productId && row.ChatId == 0)
                .ExecuteUpdateAsync(
                    setters => setters
                        .SetProperty(row => row.Status, ChannelPost.StatusFailed)
                        .SetProperty(row => row.LastError, errorCode)
                        .SetProperty(row => row.UpdatedAt, now),
                    cancellationToken)
                .ConfigureAwait(false);
            if (affected > 0)
            {
                return;
            }
        }

        _db.ChannelPosts.Add(new ChannelPost
        {
            TenantId = tenantId,
            ProductId = productId,
            ChatId = chatId ?? 0,
            MessageIds = [],
            MediaGroupId = null,
            PublishedRevision = revision,
            CaptionHash = ChannelPublishCaptionBuilder.Hash(string.Empty),
            Status = ChannelPost.StatusFailed,
            LastError = errorCode,
            CreatedAt = now,
            UpdatedAt = now,
        });
        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
    }

    private Task<Product?> LoadProductAsync(Guid productId, CancellationToken cancellationToken) =>
        _db.Products
            // v0.7.0 §3.1: the caption is variant-aware («from X» + display rows), so the rows must ride along.
            .Include(product => product.Variants)
            .IgnoreQueryFilters()
            .AsNoTracking()
            .FirstOrDefaultAsync(product => product.Id == productId, cancellationToken);

    private Task<Tenant?> LoadTenantAsync(Guid tenantId, CancellationToken cancellationToken) =>
        _db.Tenants
            .IgnoreQueryFilters()
            .AsNoTracking()
            .FirstOrDefaultAsync(tenant => tenant.Id == tenantId, cancellationToken);

    private Task<ChannelLink?> LoadLinkAsync(Guid tenantId, CancellationToken cancellationToken) =>
        _db.ChannelLinks
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(link => link.TenantId == tenantId && link.IsActive)
            .OrderBy(link => link.CreatedAt)
            .FirstOrDefaultAsync(cancellationToken);

    // No-tracking on purpose: EditAsync commits through a conditional ExecuteUpdateAsync, which leaves a tracked
    // instance holding the previous revision and caption hash, and the next queued update in the same scope would
    // then judge itself against stale state and edit the post a second time.
    private Task<ChannelPost?> FindPostAsync(
        Guid tenantId,
        Guid productId,
        long chatId,
        CancellationToken cancellationToken) =>
        _db.ChannelPosts
            .IgnoreQueryFilters()
            .AsNoTracking()
            .FirstOrDefaultAsync(
                row => row.TenantId == tenantId && row.ProductId == productId && row.ChatId == chatId,
                cancellationToken);

    private Task<ChannelPost?> FindPostForProductAsync(
        Guid tenantId,
        Guid productId,
        CancellationToken cancellationToken) =>
        _db.ChannelPosts
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(row => row.TenantId == tenantId && row.ProductId == productId)
            .OrderByDescending(row => row.UpdatedAt)
            .FirstOrDefaultAsync(cancellationToken);

    /// <summary>
    /// Opens at most ten product images, primary first. A missing or unreadable object is skipped rather than
    /// failing the post — the caption alone is still worth publishing.
    /// </summary>
    private async Task<IReadOnlyList<ChannelPhoto>> LoadPhotosAsync(
        Product product,
        List<Stream> opened,
        CancellationToken cancellationToken)
    {
        var images = await _db.ProductImages
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(image => image.TenantId == product.TenantId && image.ProductId == product.Id)
            .OrderByDescending(image => image.IsPrimary)
            .ThenBy(image => image.SortOrder)
            .ThenBy(image => image.Id)
            .Take(ChannelPublishRules.MaxMediaPerGroup)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var photos = new List<ChannelPhoto>(images.Count);
        foreach (var image in images)
        {
            var stream = await _storage
                .OpenReadAsync(product.TenantId, image.StoragePath, cancellationToken)
                .ConfigureAwait(false);
            if (stream is null)
            {
                continue;
            }

            opened.Add(stream);
            photos.Add(new ChannelPhoto(image.StoragePath, stream));
        }

        return photos;
    }

    [LoggerMessage(
        EventId = 2102,
        Level = LogLevel.Warning,
        Message = "Channel publish for product {ProductId} was refused: the bot cannot post in chat {ChatId}.")]
    private partial void LogPublishRefused(Guid productId, long chatId);

    [LoggerMessage(
        EventId = 2103,
        Level = LogLevel.Information,
        Message = "Published product {ProductId} to chat {ChatId} at revision {Revision} with {MessageCount} message(s).")]
    private partial void LogPublished(Guid productId, long chatId, long revision, int messageCount);

    [LoggerMessage(
        EventId = 2104,
        Level = LogLevel.Information,
        Message = "Skipped the caption update for product {ProductId}: revision {Revision} is stale or already live.")]
    private partial void LogCaptionSkipped(Guid productId, long revision);

    [LoggerMessage(
        EventId = 2105,
        Level = LogLevel.Information,
        Message = "The caption update for product {ProductId} lost a revision race at revision {Revision}.")]
    private partial void LogCaptionRaceLost(Guid productId, long revision);

    [LoggerMessage(
        EventId = 2106,
        Level = LogLevel.Information,
        Message = "Edited channel post {PostId} of product {ProductId} to revision {Revision}.")]
    private partial void LogEdited(Guid postId, Guid productId, long revision);

    [LoggerMessage(
        EventId = 2107,
        Level = LogLevel.Warning,
        Message = "The follow-up message for product {ProductId} in chat {ChatId} was not delivered ({ErrorType}): {Reason}")]
    private partial void LogFollowUpFailed(Guid productId, long chatId, string errorType, string reason);

    [LoggerMessage(
        EventId = 2112,
        Level = LogLevel.Warning,
        Message = "The Bot API refused the caption of channel post {PostId} of product {ProductId} (message {MessageId}) as too long: " +
            "the live message is a media message although the post is stored as text. Rebuilding it inside the media " +
            "caption limit as the compact card plus its follow-up message.")]
    private partial void LogCaptionTooLong(Guid productId, Guid postId, int messageId);
}
