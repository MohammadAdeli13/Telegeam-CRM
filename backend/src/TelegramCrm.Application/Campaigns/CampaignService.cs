using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Campaigns;

/// <summary>
/// Merchant-side campaign use cases (v0.6.0-contract §8.3 routes 22–27): preview an audience, test-send to yourself,
/// create a broadcast, read the history, and stop one mid-flight.
/// </summary>
/// <remarks>
/// <para>
/// <b>Quotas are checked before anything is written.</b> Three campaigns per rolling 24 hours, 5,000 recipients per
/// campaign, five test sends per hour — all three answer <c>429 campaign_rate_limited</c> with a
/// <c>retryAfterSeconds</c> the Mini App can count down. A merchant who hits the cap must never discover it after the
/// recipients were snapshotted.
/// </para>
/// <para>
/// <b>Create is one unit of work.</b> The campaign row, its recipient snapshot and its counters are saved together (inside
/// the <c>Idempotency-Key</c> transaction), so a duplicate recipient — the only way
/// <c>UX_MerchantCampaignRecipients_CampaignCustomer</c> can fire — rolls back the whole campaign instead of shipping a
/// half-populated one.
/// </para>
/// <para>
/// Sending itself is not here: it lives in <c>CampaignDispatchWorker</c> (Infrastructure) because it must never share a
/// queue, a retry budget or a transaction with the transactional outbox.
/// </para>
/// </remarks>
public sealed partial class CampaignService
{
    /// <summary>Idempotency scope of <c>POST /merchant/campaigns</c> (v0.6.0-contract §3.4).</summary>
    public const string IdempotencyScope = Idempotency.IdempotencyService.ScopeCampaignsCreate;

    private const string _rateLimitedCode = "campaign_rate_limited";

    private readonly IAppDbContext _db;
    private readonly CampaignAudienceQuery _audience;
    private readonly CampaignMessageBuilder _messages;
    private readonly CampaignOptions _options;
    private readonly IClock _clock;
    private readonly ICurrentUser _currentUser;
    private readonly ITenantContext _tenantContext;
    private readonly ITelegramBotSender _sender;
    private readonly IMemoryCache _cache;
    private readonly ILogger<CampaignService> _logger;

    public CampaignService(
        IAppDbContext db,
        CampaignAudienceQuery audience,
        CampaignMessageBuilder messages,
        IOptions<CampaignOptions> options,
        IClock clock,
        ICurrentUser currentUser,
        ITenantContext tenantContext,
        ITelegramBotSender sender,
        IMemoryCache cache,
        ILogger<CampaignService> logger)
    {
        _db = db;
        _audience = audience;
        _messages = messages;
        _options = options.Value;
        _clock = clock;
        _currentUser = currentUser;
        _tenantContext = tenantContext;
        _sender = sender;
        _cache = cache;
        _logger = logger;
    }

    /// <summary>Route 22: what the audience looks like right now, plus how many campaigns the shop may still create today.</summary>
    public async Task<CampaignPreviewDto> PreviewAsync(CampaignAudienceRequest? request, CancellationToken cancellationToken)
    {
        var now = _clock.UtcNow;
        var spec = await ValidateAudienceAsync(request ?? new CampaignAudienceRequest(null, null, null), cancellationToken)
            .ConfigureAwait(false);
        var counts = await _audience.CountAsync(spec, now, cancellationToken).ConfigureAwait(false);
        var remaining = await GetRemainingDailyQuotaAsync(now, cancellationToken).ConfigureAwait(false);

        return new CampaignPreviewDto(
            counts.TotalMatched,
            counts.EligibleCount,
            counts.SkippedOptOutCount,
            counts.SkippedBlockedCount,
            remaining);
    }

    /// <summary>
    /// Route 23: sends the exact message the campaign would deliver, to the merchant's own chat. Never consumes the daily
    /// campaign quota, so a merchant can proofread six variants before sending one.
    /// </summary>
    public async Task TestSendAsync(CampaignDraftRequest request, CancellationToken cancellationToken)
    {
        var now = _clock.UtcNow;
        var tenant = await GetTenantAsync(cancellationToken).ConfigureAwait(false);
        var telegramUserId = _currentUser.TelegramUserId
            ?? throw new UnauthorizedAccessException("The caller has no Telegram identity to test-send to.");

        var draft = await ValidateDraftAsync(request, cancellationToken).ConfigureAwait(false);
        ReserveTestSend(tenant.Id, now);

        var message = _messages.Build(
            draft.MessageBody,
            draft.Cta,
            draft.CtaProductId,
            ToSnapshot(tenant),
            customerName: null);

        await _sender
            .SendMessageWithMarkupAsync(telegramUserId, message.Html, message.ReplyMarkupJson, cancellationToken)
            .ConfigureAwait(false);

        LogTestSendDelivered(tenant.Id, telegramUserId);
    }

    /// <summary>
    /// Route 24: writes the campaign and its frozen audience. Must be called inside the idempotency transaction so a
    /// replay cannot create a second campaign and a duplicate recipient cannot leave a half-populated one.
    /// </summary>
    public async Task<CampaignDto> CreateAsync(CampaignDraftRequest request, CancellationToken cancellationToken)
    {
        var now = _clock.UtcNow;
        await EnsureDailyQuotaAsync(now, cancellationToken).ConfigureAwait(false);

        var tenant = await GetTenantAsync(cancellationToken).ConfigureAwait(false);
        var draft = await ValidateDraftAsync(request, cancellationToken).ConfigureAwait(false);
        var counts = await _audience.CountAsync(draft.Audience, now, cancellationToken).ConfigureAwait(false);

        // One extra row is fetched on purpose: it proves the audience exceeded the cap without trusting a count that a
        // concurrent insert could have invalidated a millisecond later.
        var candidates = await _audience
            .LoadEligibleAsync(draft.Audience, now, _options.MaxRecipientsPerCampaign + 1, cancellationToken)
            .ConfigureAwait(false);

        if (candidates.Count > _options.MaxRecipientsPerCampaign)
        {
            throw new DomainException(
                _rateLimitedCode,
                "This audience is larger than one campaign may address.",
                new Dictionary<string, object?>
                {
                    ["limit"] = "recipients",
                    ["cap"] = _options.MaxRecipientsPerCampaign,
                    ["retryAfterSeconds"] = 86_400,
                });
        }

        var snapshot = candidates.Take(_options.MaxRecipientsPerCampaign).ToList();

        var campaign = new MerchantCampaign
        {
            TenantId = tenant.Id,
            Title = draft.Title,
            MessageBody = draft.MessageBody,
            AudienceType = draft.Audience.Audience,
            FilterTagId = draft.Audience.FilterTagId,
            InactiveDays = draft.Audience.InactiveDays,
            CtaType = draft.Cta,
            CtaProductId = draft.CtaProductId,
            Status = snapshot.Count == 0 ? CampaignStatus.Completed : CampaignStatus.Queued,
            CompletedAtUtc = snapshot.Count == 0 ? now : null,
            TotalMatched = snapshot.Count + counts.SkippedOptOutCount + counts.SkippedBlockedCount,
            EligibleCount = snapshot.Count,
            SkippedOptOutCount = counts.SkippedOptOutCount,
            SkippedBlockedCount = counts.SkippedBlockedCount,
            CreatedByUserId = _currentUser.UserId ?? throw new UnauthorizedAccessException("The caller has no user identity."),
            CreatedAt = now,
            UpdatedAt = now,
        };

        _db.MerchantCampaigns.Add(campaign);

        _db.MerchantCampaignRecipients.AddRange(snapshot.Select(candidate => new MerchantCampaignRecipient
        {
            TenantId = tenant.Id,
            CampaignId = campaign.Id,
            CustomerId = candidate.CustomerId,
            TelegramUserId = candidate.TelegramUserId,
            Status = RecipientStatus.Pending,
            CreatedAt = now,
            UpdatedAt = now,
        }));

        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        LogCampaignQueued(
            campaign.Id,
            tenant.Id,
            campaign.EligibleCount,
            campaign.SkippedOptOutCount,
            campaign.SkippedBlockedCount);

        return ToDto(campaign, new CampaignProgressDto(campaign.EligibleCount, 0, 0, 0, 0, campaign.EligibleCount));
    }

    /// <summary>Route 25: newest first, without per-campaign progress (the list is a summary, the detail is route 26).</summary>
    public async Task<CampaignPageDto> ListAsync(int page, int pageSize, CancellationToken cancellationToken)
    {
        var safePage = page < 1 ? 1 : page;
        var safeSize = pageSize is < 1 or > 100 ? 20 : pageSize;

        var query = _db.MerchantCampaigns.AsNoTracking();
        var total = await query.CountAsync(cancellationToken).ConfigureAwait(false);
        var rows = await query
            .OrderByDescending(c => c.CreatedAt)
            .ThenByDescending(c => c.Id)
            .Skip((safePage - 1) * safeSize)
            .Take(safeSize)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        return new CampaignPageDto(rows.Select(c => ToDto(c, null)).ToList(), total);
    }

    /// <summary>Route 26: one campaign with its live per-status progress.</summary>
    public async Task<CampaignDto> GetAsync(Guid id, CancellationToken cancellationToken)
    {
        var campaign = await _db.MerchantCampaigns
            .AsNoTracking()
            .FirstOrDefaultAsync(c => c.Id == id, cancellationToken)
            .ConfigureAwait(false)
            ?? throw CampaignNotFound();

        var progress = await LoadProgressAsync(id, cancellationToken).ConfigureAwait(false);
        return ToDto(campaign, progress);
    }

    /// <summary>
    /// Route 27: stops the broadcast. Every still-pending recipient becomes <c>Cancelled</c> in a single statement, so the
    /// worker — which may be mid-tick — can no longer claim them.
    /// </summary>
    public async Task<CampaignDto> CancelAsync(Guid id, CancellationToken cancellationToken)
    {
        var now = _clock.UtcNow;
        var campaign = await _db.MerchantCampaigns
            .FirstOrDefaultAsync(c => c.Id == id, cancellationToken)
            .ConfigureAwait(false)
            ?? throw CampaignNotFound();

        if (campaign.Status is CampaignStatus.Completed or CampaignStatus.Cancelled or CampaignStatus.Failed)
        {
            throw new DomainException(
                "campaign_not_cancellable",
                "Only a queued or sending campaign can be cancelled.");
        }

        await using var transaction = await _db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);

        var cancelled = await _db.MerchantCampaignRecipients
            .Where(r => r.CampaignId == id && r.Status == RecipientStatus.Pending)
            .ExecuteUpdateAsync(
                setters => setters
                    .SetProperty(r => r.Status, RecipientStatus.Cancelled)
                    .SetProperty(r => r.UpdatedAt, now),
                cancellationToken)
            .ConfigureAwait(false);

        campaign.Status = CampaignStatus.Cancelled;
        campaign.CompletedAtUtc = now;
        campaign.UpdatedAt = now;

        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);

        LogCampaignCancelled(campaign.Id, cancelled);

        var progress = await LoadProgressAsync(id, cancellationToken).ConfigureAwait(false);
        return ToDto(campaign, progress);
    }

    /// <summary>Number of campaigns the shop may still create in the current rolling window.</summary>
    private async Task<int> GetRemainingDailyQuotaAsync(DateTimeOffset now, CancellationToken cancellationToken)
    {
        if (_options.MaxCampaignsPer24Hours <= 0)
        {
            return int.MaxValue;
        }

        var created = await CountRecentAsync(now, cancellationToken).ConfigureAwait(false);
        return Math.Max(0, _options.MaxCampaignsPer24Hours - created);
    }

    private async Task EnsureDailyQuotaAsync(DateTimeOffset now, CancellationToken cancellationToken)
    {
        if (_options.MaxCampaignsPer24Hours <= 0)
        {
            return;
        }

        var windowStart = now.AddHours(-24);
        var oldest = await _db.MerchantCampaigns
            .AsNoTracking()
            .Where(c => c.CreatedAt >= windowStart && c.Status != CampaignStatus.Cancelled)
            .OrderBy(c => c.CreatedAt)
            .Select(c => c.CreatedAt)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        if (oldest.Count < _options.MaxCampaignsPer24Hours)
        {
            return;
        }

        // The cap frees up when the oldest campaign inside the window drops out of it.
        var freesAt = oldest[0].AddHours(24);
        var retryAfter = (int)Math.Ceiling((freesAt - now).TotalSeconds);

        throw new DomainException(
            _rateLimitedCode,
            "This shop has reached its campaign limit for the last 24 hours.",
            new Dictionary<string, object?>
            {
                ["limit"] = "daily",
                ["cap"] = _options.MaxCampaignsPer24Hours,
                ["retryAfterSeconds"] = Math.Max(1, retryAfter),
            });
    }

    private async Task<int> CountRecentAsync(DateTimeOffset now, CancellationToken cancellationToken)
    {
        var windowStart = now.AddHours(-24);
        return await _db.MerchantCampaigns
            .AsNoTracking()
            .CountAsync(c => c.CreatedAt >= windowStart && c.Status != CampaignStatus.Cancelled, cancellationToken)
            .ConfigureAwait(false);
    }

    /// <summary>Reserves one of the five hourly test sends, in memory: it is a UI guard, not a billing record.</summary>
    private void ReserveTestSend(Guid tenantId, DateTimeOffset now)
    {
        if (_options.TestSendsPerHour <= 0)
        {
            return;
        }

        var key = $"v060:campaign-test-send:{tenantId:N}";
        var window = _cache.Get<TestSendWindow>(key);

        if (window is null || now - window.WindowStart >= TimeSpan.FromHours(1))
        {
            window = new TestSendWindow(now, 0);
        }

        if (window.Count >= _options.TestSendsPerHour)
        {
            var retryAfter = (int)Math.Ceiling((window.WindowStart.AddHours(1) - now).TotalSeconds);
            throw new DomainException(
                _rateLimitedCode,
                "Too many test sends in the last hour.",
                new Dictionary<string, object?>
                {
                    ["limit"] = "test_send",
                    ["cap"] = _options.TestSendsPerHour,
                    ["retryAfterSeconds"] = Math.Max(1, retryAfter),
                });
        }

        _cache.Set(
            key,
            new TestSendWindow(window.WindowStart, window.Count + 1),
            new MemoryCacheEntryOptions
            {
                AbsoluteExpirationRelativeToNow = TimeSpan.FromHours(1),
                // The shared cache has a byte SizeLimit, so every entry must declare one.
                Size = 1,
            });
    }

    /// <summary>
    /// Validates the message half of a draft: title, body, placeholders and CTA. Everything it rejects answers
    /// <c>campaign_body_invalid</c> (422), never a generic validation problem.
    /// </summary>
    private async Task<CampaignDraft> ValidateDraftAsync(CampaignDraftRequest request, CancellationToken cancellationToken)
    {
        var title = request.Title?.Trim() ?? string.Empty;
        if (title.Length == 0)
        {
            throw BodyInvalid("The campaign title is required.");
        }

        if (title.Length > MerchantCampaign.MaxTitleLength)
        {
            throw BodyInvalid($"The campaign title exceeds {MerchantCampaign.MaxTitleLength} characters.");
        }

        var body = request.MessageBody?.Trim() ?? string.Empty;
        if (body.Length == 0)
        {
            throw BodyInvalid("The campaign body is required.");
        }

        if (body.Length > MerchantCampaign.MaxBodyLength)
        {
            throw BodyInvalid($"The campaign body exceeds {MerchantCampaign.MaxBodyLength} characters.");
        }

        var unknown = CampaignMessageBuilder.FindUnknownTokens(body);
        if (unknown.Count > 0)
        {
            throw new DomainException(
                "campaign_body_invalid",
                $"The campaign body contains unsupported placeholders: {string.Join(", ", unknown)}.",
                new Dictionary<string, object?> { ["tokens"] = unknown });
        }

        var audience = await ValidateAudienceAsync(
                request.Audience ?? new CampaignAudienceRequest(null, null, null),
                cancellationToken)
            .ConfigureAwait(false);
        var (cta, ctaProductId) = await ValidateCtaAsync(request.CtaType, request.CtaProductId, cancellationToken)
            .ConfigureAwait(false);

        return new CampaignDraft(title, body, audience, cta, ctaProductId);
    }

    private async Task<CampaignAudienceSpec> ValidateAudienceAsync(
        CampaignAudienceRequest request,
        CancellationToken cancellationToken)
    {
        var audience = ParseAudience(request.AudienceType);

        switch (audience)
        {
            case CampaignAudience.ByTag:
                if (request.FilterTagId is not { } tagId)
                {
                    throw AudienceInvalid("A tag is required for the by-tag audience.");
                }

                var tagExists = await _db.Tags
                    .AsNoTracking()
                    .AnyAsync(t => t.Id == tagId, cancellationToken)
                    .ConfigureAwait(false);

                if (!tagExists)
                {
                    throw AudienceInvalid("The selected tag does not exist in this shop.");
                }

                return new CampaignAudienceSpec(audience, tagId, null);

            case CampaignAudience.InactiveDays:
                if (request.InactiveDays is not { } days || days < 1 || days > MerchantCampaign.MaxInactiveDays)
                {
                    throw AudienceInvalid($"Inactive days must be between 1 and {MerchantCampaign.MaxInactiveDays}.");
                }

                return new CampaignAudienceSpec(audience, null, days);

            default:
                // Extraneous filters are dropped, not rejected: the UI keeps the last selection when the merchant switches
                // audience type, and a stale tag must not block an «all customers» send.
                return new CampaignAudienceSpec(audience, null, null);
        }
    }

    private async Task<(CampaignCta Cta, Guid? ProductId)> ValidateCtaAsync(
        string? ctaType,
        Guid? ctaProductId,
        CancellationToken cancellationToken)
    {
        var cta = ParseCta(ctaType);

        if (cta != CampaignCta.Product)
        {
            return (cta, null);
        }

        if (ctaProductId is not { } productId)
        {
            throw BodyInvalid("A product is required for a product button.");
        }

        var productExists = await _db.Products
            .AsNoTracking()
            .AnyAsync(p => p.Id == productId, cancellationToken)
            .ConfigureAwait(false);

        if (!productExists)
        {
            throw BodyInvalid("The selected product does not exist in this shop.");
        }

        return (cta, productId);
    }

    private static CampaignAudience ParseAudience(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return CampaignAudience.All;
        }

        return value.Trim().ToLowerInvariant() switch
        {
            "all" => CampaignAudience.All,
            "bytag" or "by_tag" => CampaignAudience.ByTag,
            "inactivedays" or "inactive_days" => CampaignAudience.InactiveDays,
            "paidbuyers" or "paid_buyers" => CampaignAudience.PaidBuyers,
            _ => throw AudienceInvalid("The campaign audience is not supported."),
        };
    }

    private static CampaignCta ParseCta(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return CampaignCta.None;
        }

        return value.Trim().ToLowerInvariant() switch
        {
            "none" => CampaignCta.None,
            "storefront" or "shop" => CampaignCta.Storefront,
            "product" => CampaignCta.Product,
            _ => throw BodyInvalid("The campaign button type is not supported."),
        };
    }

    private async Task<Tenant> GetTenantAsync(CancellationToken cancellationToken)
    {
        var tenantId = _tenantContext.TenantId
            ?? throw new UnauthorizedAccessException("The request has no resolved tenant.");

        return await _db.Tenants
            .AsNoTracking()
            .IgnoreQueryFilters()
            .FirstOrDefaultAsync(t => t.Id == tenantId && t.IsActive, cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("tenant_not_found", "The shop does not exist.");
    }

    private async Task<CampaignProgressDto> LoadProgressAsync(Guid campaignId, CancellationToken cancellationToken)
    {
        var counts = await _db.MerchantCampaignRecipients
            .AsNoTracking()
            .Where(r => r.CampaignId == campaignId)
            .GroupBy(r => r.Status)
            .Select(g => new { Status = g.Key, Count = g.Count() })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        int Count(RecipientStatus status) => counts.FirstOrDefault(c => c.Status == status)?.Count ?? 0;

        return new CampaignProgressDto(
            Count(RecipientStatus.Pending),
            Count(RecipientStatus.Sent),
            Count(RecipientStatus.Blocked),
            Count(RecipientStatus.Failed),
            Count(RecipientStatus.Cancelled),
            counts.Sum(c => c.Count));
    }

    private static CampaignShopSnapshot ToSnapshot(Tenant tenant) =>
        new(tenant.Id, tenant.Slug, tenant.Name, tenant.DefaultLanguage);

    private static CampaignDto ToDto(MerchantCampaign campaign, CampaignProgressDto? progress) => new(
        campaign.Id,
        campaign.Title,
        campaign.MessageBody,
        campaign.AudienceType.ToString(),
        campaign.FilterTagId,
        campaign.InactiveDays,
        campaign.CtaType.ToString(),
        campaign.CtaProductId,
        campaign.Status.ToString(),
        campaign.TotalMatched,
        campaign.EligibleCount,
        campaign.SkippedOptOutCount,
        campaign.SkippedBlockedCount,
        campaign.SentCount,
        campaign.FailedCount,
        campaign.BlockedCount,
        campaign.CreatedAt,
        campaign.StartedAtUtc,
        campaign.CompletedAtUtc,
        progress);

    private static NotFoundException CampaignNotFound() => new("campaign_not_found", "The campaign does not exist.");

    private static DomainException AudienceInvalid(string message) => new("campaign_audience_invalid", message);

    private static DomainException BodyInvalid(string message) => new("campaign_body_invalid", message);

    private sealed record TestSendWindow(DateTimeOffset WindowStart, int Count);

    [LoggerMessage(
        EventId = 2200,
        Level = LogLevel.Information,
        Message = "Campaign test send delivered for tenant {TenantId} to {TelegramUserId}.")]
    private partial void LogTestSendDelivered(Guid tenantId, long telegramUserId);

    [LoggerMessage(
        EventId = 2201,
        Level = LogLevel.Information,
        Message = "Campaign {CampaignId} queued for tenant {TenantId}: {Eligible} eligible, {OptOut} opted out, {Blocked} blocked.")]
    private partial void LogCampaignQueued(Guid campaignId, Guid tenantId, int eligible, int optOut, int blocked);

    [LoggerMessage(
        EventId = 2202,
        Level = LogLevel.Information,
        Message = "Campaign {CampaignId} cancelled by merchant: {Cancelled} pending recipients stopped.")]
    private partial void LogCampaignCancelled(Guid campaignId, int cancelled);
}

/// <summary>Normalised, validated draft: everything <see cref="CampaignService.CreateAsync"/> writes lives here.</summary>
public sealed record CampaignDraft(
    string Title,
    string MessageBody,
    CampaignAudienceSpec Audience,
    CampaignCta Cta,
    Guid? CtaProductId);
