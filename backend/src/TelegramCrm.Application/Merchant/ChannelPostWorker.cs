using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Features;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;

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
            var caption = ChannelPublishCaptionBuilder.Build(product, tenant!, deepLink, photos.Count > 0);

            var existing = await FindPostAsync(product.TenantId, product.Id, link.ChatId, cancellationToken)
                .ConfigureAwait(false);
            if (existing is null)
            {
                var sent = await _sender
                    .SendChannelPostMediaAsync(link.ChatId, caption.Html, photos, cancellationToken)
                    .ConfigureAwait(false);

                _db.ChannelPosts.Add(new ChannelPost
                {
                    TenantId = product.TenantId,
                    ProductId = product.Id,
                    ChatId = link.ChatId,
                    MessageIds = sent.MessageIds.ToArray(),
                    MediaGroupId = sent.MediaGroupId,
                    PublishedRevision = revision,
                    CaptionHash = caption.Hash,
                    Status = ChannelPost.StatusPublished,
                    LastError = null,
                });

                await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
                LogPublished(product.Id, link.ChatId, revision, sent.MessageIds.Count);
                return ChannelDispatchResult.Done();
            }

            // A post already exists for this product: republishing means editing it, never posting a duplicate, and
            // never touching an unchanged card (the revision or hash guard decides).
            if (!ChannelPublishRules.ShouldEditCaption(
                    revision, existing.PublishedRevision, caption.Hash, existing.CaptionHash))
            {
                LogCaptionSkipped(product.Id, revision);
                return ChannelDispatchResult.Done();
            }

            return await EditAsync(
                    product,
                    existing,
                    caption,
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

        if (!ChannelPublishRules.ShouldEditCaption(revision, post.PublishedRevision, captionHash, post.CaptionHash))
        {
            LogCaptionSkipped(product.Id, revision);
            return ChannelDispatchResult.Done();
        }

        var deepLink = _miniAppLinks.BuildProductLink(tenant.Slug, product.Id);
        if (deepLink is null)
        {
            return ChannelDispatchResult.Done();
        }

        var hasMedia = post.MediaGroupId is not null || post.MessageIds.Length > 1;
        var caption = ChannelPublishCaptionBuilder.Build(product, tenant, deepLink, hasMedia);
        return await EditAsync(product, post, caption, revision, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Edits the live message in place and records the revision with a conditional UPDATE, so a delayed event can
    /// never overwrite a newer one even when two workers run concurrently.
    /// </summary>
    private async Task<ChannelDispatchResult> EditAsync(
        Product product,
        ChannelPost post,
        ChannelPublishCaption caption,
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

        await _sender
            .EditChannelPostAsync(post.ChatId, messageId, caption.Html, cancellationToken)
            .ConfigureAwait(false);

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
            return ChannelDispatchResult.Done();
        }

        LogEdited(post.Id, product.Id, revision);
        return ChannelDispatchResult.Done();
    }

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
        });
        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
    }

    private Task<Product?> LoadProductAsync(Guid productId, CancellationToken cancellationToken) =>
        _db.Products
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
}
