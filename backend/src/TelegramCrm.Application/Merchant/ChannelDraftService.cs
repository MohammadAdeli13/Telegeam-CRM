using System.Data.Common;
using System.Globalization;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Features;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// Merchant-facing channel inbox: connect/unlink, draft review, merge, completion and session close
/// (v0.4.0-contract §4.4/§4.5).
/// </summary>
/// <remarks>
/// Every query goes through the tenant filter; an id from another tenant surfaces as
/// <c>404 draft_not_found</c>. <c>channel.ingestion</c> is enforced by the endpoint layer, and this service
/// never returns a bot file id, token or storage path in a DTO.
/// </remarks>
public sealed partial class ChannelDraftService : MerchantServiceBase
{
    /// <summary>Largest page the draft inbox serves.</summary>
    public const int MaxPageSize = 50;

    /// <summary>Default page size of the draft inbox.</summary>
    public const int DefaultPageSize = 20;

    /// <summary>Most drafts one completion call may process.</summary>
    public const int MaxCompletionBatch = 50;

    private const string _uniqueViolationSqlState = "23505";

    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private static readonly string[] _editableStatuses = [ProductDraft.StatusCollecting, ProductDraft.StatusReady];

    private static readonly string[] _knownStatuses =
    [
        ProductDraft.StatusCollecting,
        ProductDraft.StatusReady,
        ProductDraft.StatusMerged,
        ProductDraft.StatusCompleted,
        ProductDraft.StatusDiscarded,
        ProductDraft.StatusExpired,
    ];

    private readonly ITelegramChatLookup _chatLookup;
    private readonly FeatureFlagService _features;
    private readonly ProductService _products;
    private readonly ProductAttributeValueService _attributeValues;
    private readonly IFileStorageService _storage;
    private readonly MiniAppLinkBuilder _miniAppLinks;
    private readonly ILogger<ChannelDraftService> _logger;

    public ChannelDraftService(
        IAppDbContext db,
        ITenantContext tenantContext,
        IClock clock,
        ITelegramChatLookup chatLookup,
        FeatureFlagService features,
        ProductService products,
        ProductAttributeValueService attributeValues,
        IFileStorageService storage,
        MiniAppLinkBuilder miniAppLinks,
        ILogger<ChannelDraftService> logger)
        : base(db, tenantContext, clock)
    {
        _chatLookup = chatLookup;
        _features = features;
        _products = products;
        _attributeValues = attributeValues;
        _storage = storage;
        _miniAppLinks = miniAppLinks;
        _logger = logger;
    }

    // ---------------------------------------------------------------- channel link

    /// <summary>Resolves the channel through the Bot API and links it to the caller's shop.</summary>
    /// <remarks>
    /// The link is resolved against the ACTIVE row for the chat id: another shop's active row is a conflict, this
    /// shop's own active row is updated, and only in absence of an active row is this shop's own historical row
    /// reactivated (or a new one created). A deactivated row owned by another shop is never read for the decision
    /// beyond that, and never mutated.
    /// </remarks>
    public async Task<ChannelLinkDto> ConnectAsync(ConnectChannelRequest request, CancellationToken cancellationToken = default)
    {
        if (request.ChatId.HasValue == (!string.IsNullOrWhiteSpace(request.Handle)))
        {
            throw new DomainException(
                "channel_reference_required",
                "Send exactly one of 'chatId' or 'handle'.");
        }

        var reference = request.ChatId.HasValue
            ? request.ChatId.Value.ToString(CultureInfo.InvariantCulture)
            : TelegramChannelSetting.Normalize(request.Handle);

        // A channel chat id is always negative; a positive number is a user id, never a channel, and sending it to
        // getChat would answer "not found" for input the client already called valid.
        if (request.ChatId is { } numericChatId && numericChatId >= 0)
        {
            throw new DomainException("channel_invalid", "The Telegram channel identifier is invalid.");
        }

        if (string.IsNullOrWhiteSpace(reference))
        {
            throw new DomainException("channel_invalid", "The Telegram channel identifier is invalid.");
        }

        var info = await _chatLookup.GetChannelInfoAsync(reference, cancellationToken).ConfigureAwait(false);
        var channel = RequireResolvedChannel(info, reference);

        // The chat id is unique among ACTIVE links only (filtered unique index IX_ChannelLinks_ChatId), so an
        // active link is either another shop's (a real conflict) or this shop's own (update in place). A
        // deactivated row owned by another tenant is that shop's audit trail: it neither blocks this link nor may
        // be touched.
        var existing = await Db.ChannelLinks
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(l => l.ChatId == channel.ChatId && l.IsActive, cancellationToken)
            .ConfigureAwait(false);

        if (existing is null)
        {
            // Only this shop's own historical row may be reactivated; the audit trail still references it, so
            // reconnecting the same channel must not insert a second row for this shop.
            existing = await Db.ChannelLinks
                .IgnoreQueryFilters()
                .Where(l => l.ChatId == channel.ChatId && l.TenantId == TenantId && !l.IsActive)
                .OrderByDescending(l => l.UpdatedAt)
                .FirstOrDefaultAsync(cancellationToken)
                .ConfigureAwait(false);
        }

        var now = Clock.UtcNow;
        ChannelLink link;

        if (existing is not null)
        {
            if (existing.TenantId != TenantId)
            {
                throw new DomainException("channel_already_linked", "This channel is already linked to a shop.");
            }

            existing.Username = channel.Username;
            existing.Title = Truncate(channel.Title, 255) ?? string.Empty;
            existing.IsActive = true;
            existing.UpdatedAt = now;
            link = existing;
        }
        else
        {
            link = new ChannelLink
            {
                TenantId = TenantId,
                ChatId = channel.ChatId,
                Username = channel.Username,
                Title = Truncate(channel.Title, 255) ?? string.Empty,
                IsActive = true,
                CreatedAt = now,
                UpdatedAt = now,
            };

            Db.ChannelLinks.Add(link);
        }

        var tenant = await Db.Tenants.FirstAsync(t => t.Id == TenantId, cancellationToken).ConfigureAwait(false);
        tenant.TelegramChannel = channel.Username is { Length: > 0 }
            ? "@" + channel.Username
            : channel.ChatId.ToString(CultureInfo.InvariantCulture);
        tenant.UpdatedAt = now;

        try
        {
            await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (DbUpdateException exception) when (IsUniqueViolation(exception))
        {
            LogDuplicateLink(channel.ChatId);
            throw new DomainException("channel_already_linked", "This channel is already linked to a shop.");
        }

        return ToDto(link);
    }

    /// <summary>
    /// Turns a lookup outcome into a linkable channel, or throws the precise reason it cannot be linked (v0.5.0).
    /// </summary>
    /// <remarks>
    /// Three different things used to arrive here as one <c>null</c> and were all reported as
    /// <c>channel_permission_denied</c>, which sent merchants to check bot rights for a channel that did not exist.
    /// </remarks>
    private TelegramChannelInfo RequireResolvedChannel(TelegramChannelLookupResult result, string reference)
    {
        switch (result.Status)
        {
            case TelegramChannelLookupStatus.Found when result.Channel is { } channel:
                return channel;

            case TelegramChannelLookupStatus.NotFound:
                // Telegram says there is no such chat — or this bot cannot see it (a private channel it is not in
                // answers "chat not found" too, which is why the message mentions both checks).
                throw new DomainException(
                    "channel_not_found",
                    "The channel was not found. Check the handle, and make sure the bot has been added to the channel as an administrator.");

            case TelegramChannelLookupStatus.NotAdmin:
                throw new DomainException(
                    "channel_permission_denied",
                    "Add the bot to the channel as an administrator allowed to send and edit messages, then try again.");

            default:
                // Telegram never answered (timeout, transport error, unconfigured token). Do not blame the handle or
                // rights we could not check: say the lookup itself is unavailable.
                LogLookupUnavailable(reference, result.Detail);
                throw new DomainException(
                    "channel_lookup_unavailable",
                    "The Telegram API could not be reached. Try again in a moment.");
        }
    }

    /// <summary>Current link, open session and effective channel flags.</summary>
    public async Task<ChannelStatusDto> GetStatusAsync(CancellationToken cancellationToken = default)
    {
        var link = await Db.ChannelLinks
            .AsNoTracking()
            .Where(l => l.IsActive)
            .OrderByDescending(l => l.CreatedAt)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        var session = link is null
            ? null
            : await Db.IngestionSessions
                .AsNoTracking()
                .Where(s => s.ChatId == link.ChatId && s.Status == IngestionSession.StatusOpen)
                .OrderByDescending(s => s.CreatedAt)
                .FirstOrDefaultAsync(cancellationToken)
                .ConfigureAwait(false);

        var flags = new ChannelFlagsDto(
            Ingestion: await _features.IsEnabledAsync(FeatureFlagKeys.ChannelIngestion, cancellationToken).ConfigureAwait(false),
            Publishing: await _features.IsEnabledAsync(FeatureFlagKeys.ChannelPublishing, cancellationToken).ConfigureAwait(false),
            CaptionSync: await _features.IsEnabledAsync(FeatureFlagKeys.ChannelCaptionSync, cancellationToken).ConfigureAwait(false));

        return new ChannelStatusDto(
            link is null ? null : ToDto(link),
            session is null ? null : new ChannelSessionDto(session.Status, session.DraftCount),
            flags);
    }

    /// <summary>Deactivates the link and closes its open session; returns <c>false</c> when nothing was linked.</summary>
    public async Task<bool> UnlinkAsync(CancellationToken cancellationToken = default)
    {
        var now = Clock.UtcNow;
        var links = await Db.ChannelLinks
            .Where(l => l.IsActive)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        if (links.Count == 0)
        {
            return false;
        }

        foreach (var link in links)
        {
            link.IsActive = false;
            link.UpdatedAt = now;
        }

        var chatIds = links.Select(l => l.ChatId).ToList();
        var sessions = await Db.IngestionSessions
            .Where(s => chatIds.Contains(s.ChatId) && s.Status == IngestionSession.StatusOpen)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        foreach (var session in sessions)
        {
            session.Status = IngestionSession.StatusClosed;
            session.ClosedAt = now;
            session.UpdatedAt = now;
        }

        await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        return true;
    }

    // ---------------------------------------------------------------- drafts

    /// <summary>Cursor-paged draft inbox, newest first.</summary>
    public async Task<ChannelDraftListDto> ListDraftsAsync(
        string? status,
        string? cursor,
        int? limit,
        CancellationToken cancellationToken = default)
    {
        var pageSize = Math.Clamp(limit ?? DefaultPageSize, 1, MaxPageSize);

        if (!string.IsNullOrWhiteSpace(status) && !_knownStatuses.Contains(status.Trim(), StringComparer.Ordinal))
        {
            throw new DomainException("invalid_status_filter", "The requested draft status is unknown.");
        }

        var query = Db.ProductDrafts.AsNoTracking();

        if (!string.IsNullOrWhiteSpace(status))
        {
            var normalized = status.Trim();
            query = query.Where(d => d.Status == normalized);
        }

        if (!string.IsNullOrWhiteSpace(cursor))
        {
            var after = DecodeCursor(cursor);
            if (after is null)
            {
                throw new DomainException("invalid_filter", "The pagination cursor is invalid.");
            }

            query = query.Where(d => d.Seq < after.Value);
        }

        var rows = await query
            .OrderByDescending(d => d.Seq)
            .Take(pageSize + 1)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var hasMore = rows.Count > pageSize;
        var page = hasMore ? rows.Take(pageSize).ToList() : rows;

        return new ChannelDraftListDto(
            page.Select(ToListItem).ToList(),
            hasMore ? EncodeCursor(page[^1].Seq) : null);
    }

    /// <summary>Full draft; another tenant's id is a masked <c>draft_not_found</c>.</summary>
    public async Task<ChannelDraftDto> GetDraftAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var draft = await RequireDraftAsync(id, cancellationToken).ConfigureAwait(false);
        return ToDto(draft);
    }

    /// <summary>Edits a draft while it is still collecting or ready.</summary>
    public async Task<ChannelDraftDto> PatchDraftAsync(
        Guid id,
        PatchChannelDraftRequest request,
        CancellationToken cancellationToken = default)
    {
        var draft = await RequireDraftAsync(id, cancellationToken).ConfigureAwait(false);

        if (!_editableStatuses.Contains(draft.Status, StringComparer.Ordinal))
        {
            throw new DomainException("draft_not_editable", "Only collecting or ready drafts can be edited.");
        }

        if (request.Title is not null)
        {
            var title = request.Title.Trim();
            if (title.Length is < 1 or > 200)
            {
                throw new DomainException("invalid_filter", "The draft title must be 1 to 200 characters.");
            }

            draft.Title = title;
        }

        if (request.Price is { } price)
        {
            if (price < 0)
            {
                throw new DomainException("invalid_price_range", "The draft price cannot be negative.");
            }

            draft.Price = price;
        }

        if (request.Description is not null)
        {
            draft.Description = request.Description.Trim();
        }

        if (request.CategoryId is { } categoryId)
        {
            var exists = await Db.Categories.AnyAsync(c => c.Id == categoryId, cancellationToken).ConfigureAwait(false);
            if (!exists)
            {
                throw new NotFoundException("category_not_found", "Category was not found.");
            }

            draft.CategoryId = categoryId;
        }

        // v0.11.0 §3.6: the global leaf is validated exactly like product creation (§1.4 leaf rules) —
        // unknown id 404 global_category_not_found, non-leaf / non-selectable leaf 422.
        if (request.GlobalCategoryId is { } globalCategoryId)
        {
            await _attributeValues.ResolveLeafAsync(globalCategoryId, cancellationToken).ConfigureAwait(false);
            draft.GlobalCategoryId = globalCategoryId;
        }

        draft.UpdatedAt = Clock.UtcNow;
        await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        return ToDto(draft);
    }

    /// <summary>Merges the source draft into the target draft; the source becomes <c>merged</c>.</summary>
    public async Task<ChannelDraftDto> MergeAsync(MergeDraftsRequest request, CancellationToken cancellationToken = default)
    {
        if (request.SourceId == request.TargetId)
        {
            throw new DomainException("merge_invalid", "A draft cannot be merged into itself.");
        }

        var source = await RequireDraftAsync(request.SourceId, cancellationToken).ConfigureAwait(false);
        var target = await RequireDraftAsync(request.TargetId, cancellationToken).ConfigureAwait(false);

        if (!_editableStatuses.Contains(source.Status, StringComparer.Ordinal) ||
            !_editableStatuses.Contains(target.Status, StringComparer.Ordinal))
        {
            throw new DomainException("draft_not_editable", "Only collecting or ready drafts can be merged.");
        }

        var targetMedia = ChannelMediaJson.Deserialize(target.MediaJson);
        var sourceMedia = ChannelMediaJson.Deserialize(source.MediaJson);

        var merged = targetMedia
            .Concat(sourceMedia)
            .Select((entry, index) => entry with { Position = index })
            .ToList();

        target.MediaJson = ChannelMediaJson.Serialize(merged);
        target.SourceMessageIds = target.SourceMessageIds
            .Concat(source.SourceMessageIds)
            .Distinct()
            .Order()
            .ToArray();
        target.FirstMessageId = target.SourceMessageIds[0];

        if (string.IsNullOrWhiteSpace(target.Caption) && !string.IsNullOrWhiteSpace(source.Caption))
        {
            target.Caption = source.Caption;
        }

        target.Title = string.IsNullOrWhiteSpace(target.Title) ? source.Title : target.Title;
        target.Price ??= source.Price;
        target.Description = string.IsNullOrWhiteSpace(target.Description) ? source.Description : target.Description;
        target.CategoryId ??= source.CategoryId;
        target.GlobalCategoryId ??= source.GlobalCategoryId;

        if (string.IsNullOrWhiteSpace(target.Title))
        {
            var parsed = ChannelCaptionParser.Parse(target.Caption);
            target.Title = parsed.Title;
            target.Price ??= parsed.Price;
            target.Description ??= parsed.Description;
        }

        var now = Clock.UtcNow;
        target.UpdatedAt = now;

        source.Status = ProductDraft.StatusMerged;
        source.UpdatedAt = now;

        await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        return ToDto(target);
    }

    /// <summary>
    /// Creates one product per ready draft. Per-draft outcomes are returned; a failed draft never rolls back
    /// the others (v0.4.0-contract §4.5).
    /// </summary>
    public async Task<CompleteDraftsResult> CompleteAsync(
        CompleteDraftsRequest request,
        CancellationToken cancellationToken = default)
    {
        var ids = (request.Ids ?? []).Distinct().ToList();

        if (ids.Count == 0 || ids.Count > MaxCompletionBatch)
        {
            throw new DomainException(
                "invalid_filter",
                $"Send between 1 and {MaxCompletionBatch} draft ids.");
        }

        var completed = new List<CompletedDraftDto>(ids.Count);
        var failed = new List<FailedDraftDto>();

        foreach (var id in ids)
        {
            var draft = await Db.ProductDrafts
                .FirstOrDefaultAsync(d => d.Id == id, cancellationToken)
                .ConfigureAwait(false);

            if (draft is null)
            {
                failed.Add(new FailedDraftDto(id, "draft_not_found"));
                continue;
            }

            // Idempotent: a draft that already produced a product must not produce a second one. Pressing Complete
            // twice (or a client retry) gets the same product id back.
            if (draft.ProductId is { } completedProductId)
            {
                completed.Add(new CompletedDraftDto(draft.Id, completedProductId));
                continue;
            }

            if (draft.Status != ProductDraft.StatusReady)
            {
                failed.Add(new FailedDraftDto(id, "draft_not_ready"));
                continue;
            }

            var title = Truncate(draft.Title ?? ChannelCaptionParser.Parse(draft.Caption).Title, 200);
            if (string.IsNullOrWhiteSpace(title))
            {
                failed.Add(new FailedDraftDto(id, "draft_title_missing"));
                continue;
            }

            // v0.11.0 §3.6: complete-requires is driven by the draft's GlobalCategoryId (§1.4 leaf rules).
            // Legacy CategoryId is still accepted/mirrored for the live legacy endpoints but is no longer
            // the source of truth: a draft that only carries the global leaf completes via the
            // server-side `other-products` default of ProductService.CreateAsync.
            if (draft.GlobalCategoryId is null && draft.CategoryId is null)
            {
                failed.Add(new FailedDraftDto(id, "draft_category_required"));
                continue;
            }

            Guid? categoryId = null;
            if (draft.CategoryId is { } legacyCategoryId)
            {
                var categoryExists = await Db.Categories
                    .AnyAsync(c => c.Id == legacyCategoryId, cancellationToken)
                    .ConfigureAwait(false);

                if (!categoryExists)
                {
                    failed.Add(new FailedDraftDto(id, "category_not_found"));
                    continue;
                }

                categoryId = legacyCategoryId;
            }

            if (draft.GlobalCategoryId is { } globalCategoryId)
            {
                try
                {
                    await _attributeValues.ResolveLeafAsync(globalCategoryId, cancellationToken).ConfigureAwait(false);
                }
                catch (DomainException exception)
                {
                    failed.Add(new FailedDraftDto(id, exception.Code));
                    continue;
                }
            }

            var description = Truncate(
                draft.Description ?? ChannelCaptionParser.Parse(draft.Caption).Description,
                4000);

            var now = Clock.UtcNow;
            var stored = ChannelMediaJson.Deserialize(draft.MediaJson)
                .Where(entry => !string.IsNullOrWhiteSpace(entry.StoragePath))
                .OrderBy(entry => entry.Position)
                .ToList();

            // Product, images and the completed status are one unit of work. Committing them separately is what
            // left a live product without images (and a draft that still looked completable) whenever anything in
            // between failed.
            var ownsTransaction = IsRelational;
            await using var transaction = ownsTransaction
                ? await Db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false)
                : null;

            try
            {
                var created = await _products.CreateAsync(
                    new CreateProductRequest(
                        Name: title!,
                        NameEn: null,
                        Description: description,
                        Price: draft.Price ?? 0m,
                        Stock: 0,
                        IsActive: true,
                        CategoryId: categoryId,
                        GlobalCategoryId: draft.GlobalCategoryId),
                    cancellationToken).ConfigureAwait(false);

                var product = await Db.Products
                    .FirstAsync(p => p.Id == created.Id, cancellationToken)
                    .ConfigureAwait(false);

                for (var index = 0; index < stored.Count; index++)
                {
                    Db.ProductImages.Add(new ProductImage
                    {
                        TenantId = TenantId,
                        ProductId = product.Id,
                        StoragePath = stored[index].StoragePath!,
                        AltText = title,
                        SortOrder = index,
                        IsPrimary = index == 0,
                        CreatedAt = now,
                        UpdatedAt = now,
                    });
                }

                draft.Status = ProductDraft.StatusCompleted;
                draft.ProductId = product.Id;
                draft.UpdatedAt = now;

                await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

                if (transaction is not null)
                {
                    await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
                }

                completed.Add(new CompletedDraftDto(draft.Id, product.Id));
            }
            catch (DomainException exception)
            {
                await RollbackAsync(transaction).ConfigureAwait(false);
                failed.Add(new FailedDraftDto(id, exception.Code));
            }
            catch (DbUpdateException)
            {
                await RollbackAsync(transaction).ConfigureAwait(false);
                failed.Add(new FailedDraftDto(id, "draft_completion_failed"));
            }
        }

        return new CompleteDraftsResult(completed, failed);
    }

    /// <summary>
    /// Rolls the unit of work back and drops its tracked entities, so the next draft of the batch cannot inherit a
    /// product or image insert that was never committed.
    /// </summary>
    private async Task RollbackAsync(IDbContextTransaction? transaction)
    {
        if (transaction is not null)
        {
            await transaction.RollbackAsync(CancellationToken.None).ConfigureAwait(false);
        }

        Db.ChangeTracker.Clear();
    }

    /// <summary>Discards a draft and removes only the media this draft owns.</summary>
    public async Task DiscardAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var draft = await RequireDraftAsync(id, cancellationToken).ConfigureAwait(false);

        if (draft.Status is ProductDraft.StatusCompleted or ProductDraft.StatusMerged or ProductDraft.StatusDiscarded)
        {
            throw new DomainException("draft_not_editable", "This draft can no longer be discarded.");
        }

        foreach (var entry in ChannelMediaJson.Deserialize(draft.MediaJson))
        {
            if (IsOwnedMediaPath(entry.StoragePath, draft))
            {
                await _storage.DeleteAsync(TenantId, entry.StoragePath!, cancellationToken).ConfigureAwait(false);
            }
        }

        draft.Status = ProductDraft.StatusDiscarded;
        draft.MediaJson = ChannelMediaJson.Empty;
        draft.UpdatedAt = Clock.UtcNow;

        await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
    }

    // ---------------------------------------------------------------- session

    /// <summary>Closes the open session and queues exactly one bot reply with the inbox button.</summary>
    public async Task<EndSessionResult> EndSessionAsync(CancellationToken cancellationToken = default)
    {
        var session = await Db.IngestionSessions
            .Where(s => s.Status == IngestionSession.StatusOpen)
            .OrderByDescending(s => s.CreatedAt)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        if (session is null)
        {
            throw new DomainException("session_not_open", "There is no open channel session.");
        }

        var tenant = await Db.Tenants
            .AsNoTracking()
            .FirstAsync(t => t.Id == TenantId, cancellationToken)
            .ConfigureAwait(false);

        var now = Clock.UtcNow;

        var isPersian = string.Equals(tenant.DefaultLanguage, "fa", StringComparison.OrdinalIgnoreCase);
        var shopLink = _miniAppLinks.BuildShopLink(tenant.Slug);
        var webAppUrl = shopLink is null
            ? null
            : shopLink + (shopLink.Contains('?', StringComparison.Ordinal) ? "&" : "?") + "mode=drafts";

        var payload = new BotReplyOutboxPayload(
            session.ChatId,
            isPersian
                ? $"جلسه دریافت محصول بسته شد. {session.DraftCount} پیش‌نویس آماده بررسی است."
                : $"The channel session is closed. {session.DraftCount} draft(s) are ready for review.",
            isPersian ? "بررسی پیش‌نویس‌ها" : "Review drafts",
            webAppUrl);

        OutboxMessage NewReply() => new()
        {
            Type = OutboxEventTypes.BotReply,
            Payload = JsonSerializer.Serialize(payload, _json),
            OccurredAt = now,
            TenantId = TenantId,
            CreatedAt = now,
            UpdatedAt = now,
        };

        if (IsRelational)
        {
            // Close conditionally so exactly one of two concurrent «end» calls can win; the loser answered 200 and
            // queued a second bot reply before. Closing, the reply and the payload are one commit here.
            await using var transaction = await Db.Database
                .BeginTransactionAsync(cancellationToken)
                .ConfigureAwait(false);

            var affected = await Db.IngestionSessions
                .Where(s => s.Id == session.Id && s.Status == IngestionSession.StatusOpen)
                .ExecuteUpdateAsync(
                    setters => setters
                        .SetProperty(s => s.Status, IngestionSession.StatusClosed)
                        .SetProperty(s => s.ClosedAt, now)
                        .SetProperty(s => s.UpdatedAt, now),
                    cancellationToken)
                .ConfigureAwait(false);

            if (affected == 0)
            {
                await transaction.RollbackAsync(CancellationToken.None).ConfigureAwait(false);
                throw new DomainException("session_not_open", "There is no open channel session.");
            }

            Db.OutboxMessages.Add(NewReply());
            await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
            await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
        }
        else
        {
            session.Status = IngestionSession.StatusClosed;
            session.ClosedAt = now;
            session.UpdatedAt = now;

            Db.OutboxMessages.Add(NewReply());
            await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }

        return new EndSessionResult(
            new ChannelSessionDto(IngestionSession.StatusClosed, session.DraftCount),
            Queued: true);
    }

    // ---------------------------------------------------------------- helpers

    private bool IsRelational =>
        Db.Database.ProviderName is not "Microsoft.EntityFrameworkCore.InMemory";

    private async Task<ProductDraft> RequireDraftAsync(Guid id, CancellationToken cancellationToken)
    {
        var draft = await Db.ProductDrafts
            .FirstOrDefaultAsync(d => d.Id == id, cancellationToken)
            .ConfigureAwait(false);

        if (draft is null)
        {
            throw new NotFoundException("draft_not_found", "Draft was not found.");
        }

        return draft;
    }

    private bool IsOwnedMediaPath(string? storagePath, ProductDraft draft)
    {
        if (string.IsNullOrWhiteSpace(storagePath))
        {
            return false;
        }

        var expected = string.Create(
            CultureInfo.InvariantCulture,
            $"/{TenantId}/{ChannelDraftFinalizer.StorageEntity}/{draft.Id}/");

        return storagePath.StartsWith(expected, StringComparison.Ordinal);
    }

    private static string EncodeCursor(long seq) => Convert.ToBase64String(
        Encoding.UTF8.GetBytes(seq.ToString(CultureInfo.InvariantCulture)));

    private static long? DecodeCursor(string cursor)
    {
        try
        {
            var raw = Encoding.UTF8.GetString(Convert.FromBase64String(cursor));
            return long.TryParse(raw, NumberStyles.None, CultureInfo.InvariantCulture, out var seq) ? seq : null;
        }
        catch (FormatException)
        {
            return null;
        }
    }

    private static bool IsUniqueViolation(DbUpdateException exception) =>
        exception.InnerException is DbException { SqlState: _uniqueViolationSqlState };

    private static string? Truncate(string? value, int max)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return null;
        }

        var trimmed = value.Trim();
        return trimmed.Length <= max ? trimmed : trimmed[..max].TrimEnd();
    }

    private static ChannelLinkDto ToDto(ChannelLink link) =>
        new(link.ChatId, link.Username, link.Title, link.IsActive);

    private static ChannelDraftListItemDto ToListItem(ProductDraft draft)
    {
        var caption = draft.Caption ?? string.Empty;
        var preview = caption.Length <= 120 ? caption : caption[..120];

        return new ChannelDraftListItemDto(
            draft.Id,
            draft.Status,
            draft.Title,
            draft.Price,
            preview,
            ChannelMediaJson.Deserialize(draft.MediaJson).Count,
            draft.DuplicateOfProductId,
            draft.FirstMessageId,
            draft.CreatedAt,
            draft.ExpiresAt);
    }

    private static ChannelDraftDto ToDto(ProductDraft draft) =>
        new(
            draft.Id,
            draft.SessionId,
            draft.Status,
            draft.MediaGroupId,
            draft.SourceChatId,
            draft.SourceMessageIds,
            draft.Caption,
            draft.Title,
            draft.Price,
            draft.Description,
            draft.CategoryId,
            draft.GlobalCategoryId,
            ChannelMediaJson.Deserialize(draft.MediaJson)
                .OrderBy(entry => entry.Position)
                .Select(entry => new ChannelDraftMediaDto(
                    entry.Kind,
                    entry.Position,
                    !string.IsNullOrWhiteSpace(entry.StoragePath),
                    entry.Error))
                .ToList(),
            draft.DuplicateOfProductId,
            draft.DuplicateOfDraftId,
            draft.ProductId,
            draft.CreatedAt,
            draft.ExpiresAt);

    [LoggerMessage(
        EventId = 2402,
        Level = LogLevel.Information,
        Message = "Channel link rejected because chat {ChatId} is already linked.")]
    private partial void LogDuplicateLink(long chatId);

    [LoggerMessage(
        EventId = 2410,
        Level = LogLevel.Warning,
        Message = "Channel lookup for '{ChatReference}' was unavailable ({Detail}).")]
    private partial void LogLookupUnavailable(string chatReference, string? detail);
}
