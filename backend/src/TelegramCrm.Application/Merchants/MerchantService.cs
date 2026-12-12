using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Features;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Merchants;

/// <summary>
/// Merchant onboarding. Creating a shop and the caller's <c>MerchantOwner</c> membership
/// happen in one transaction so a shop can never exist without an owner.
/// </summary>
public sealed class MerchantService
{
    /// <summary>How many shops a single Telegram account may own (not merely belong to).</summary>
    internal const int MaxShopsPerUser = 10;

    private readonly IAppDbContext _db;
    private readonly IClock _clock;
    private readonly IFileStorageService _storage;
    private readonly MiniAppLinkBuilder _miniAppLinks;

    public MerchantService(
        IAppDbContext db,
        IClock clock,
        IFileStorageService storage,
        MiniAppLinkBuilder miniAppLinks)
    {
        _db = db;
        _clock = clock;
        _storage = storage;
        _miniAppLinks = miniAppLinks;
    }

    public async Task<MerchantDto> CreateAsync(
        Guid userId,
        CreateMerchantRequest request,
        CancellationToken cancellationToken = default)
    {
        var slug = request.Slug.Trim().ToLowerInvariant();

        // Ownership, not membership: a staff member of ten shops may still open their own.
        // TenantMember is tenant-owned, so the global filter is bypassed explicitly — otherwise this
        // would count only the active tenant (and nothing at all for a tenant-less caller).
        var ownedShops = await _db.TenantMembers
            .IgnoreQueryFilters()
            .CountAsync(
                m => m.UserId == userId && m.Role == MemberRole.MerchantOwner,
                cancellationToken)
            .ConfigureAwait(false);

        if (ownedShops >= MaxShopsPerUser)
        {
            throw new DomainException(
                "shop_limit_reached",
                $"A Telegram account may own at most {MaxShopsPerUser} shops.");
        }

        var slugTaken = await _db.Tenants
            .IgnoreQueryFilters()
            .AnyAsync(t => t.Slug == slug, cancellationToken)
            .ConfigureAwait(false);

        if (slugTaken)
        {
            throw new DomainException("slug_taken", $"The slug '{slug}' is already in use.");
        }

        var now = _clock.UtcNow;
        var tenant = new Tenant
        {
            Slug = slug,
            Name = request.Name.Trim(),
            DefaultLanguage = request.DefaultLanguage ?? "fa",
            Currency = request.Currency ?? ShopCurrencies.Default,
            IsActive = true,
            // v0.5.0: every shop starts with the full feature set on (explicit write, never an EF column default,
            // so the value is correct even on an in-memory provider or a schema that predates the 0.5.0 default).
            FeatureFlags = TenantFeatureFlags.DefaultJson,
            CreatedAt = now,
            UpdatedAt = now,
        };

        _db.Tenants.Add(tenant);

        _db.TenantMembers.Add(new TenantMember
        {
            TenantId = tenant.Id,
            UserId = userId,
            Role = MemberRole.MerchantOwner,
            CreatedAt = now,
            UpdatedAt = now,
        });

        try
        {
            await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (DbUpdateException ex) when (IsTenantsSlugRace(ex))
        {
            // The pre-check above is not atomic: a concurrent create can insert this slug between the
            // probe and the insert, and the global unique index makes this one the loser.
            throw new DomainException("slug_taken", $"The slug '{slug}' is already in use.", ex);
        }

        return new MerchantDto(
            tenant.Id,
            tenant.Slug,
            tenant.Name,
            tenant.DefaultLanguage,
            tenant.Currency,
            tenant.IsActive,
            MemberRole.MerchantOwner.ToString(),
            LogoUrl: null,
            DefaultProductImageUrl: null,
            MiniAppUrl: _miniAppLinks.BuildShopLink(tenant.Slug));
    }

    public async Task<IReadOnlyList<MerchantDto>> GetMineAsync(
        Guid userId,
        CancellationToken cancellationToken = default)
    {
        var rows = await _db.TenantMembers
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(m => m.UserId == userId)
            .Join(
                _db.Tenants.IgnoreQueryFilters().AsNoTracking(),
                m => m.TenantId,
                t => t.Id,
                (m, t) => new { Member = m, Tenant = t })
            .OrderBy(x => x.Tenant.Name)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        return rows
            .Select(x => new MerchantDto(
                x.Tenant.Id,
                x.Tenant.Slug,
                x.Tenant.Name,
                x.Tenant.DefaultLanguage,
                x.Tenant.Currency,
                x.Tenant.IsActive,
                x.Member.Role.ToString(),
                ToPublicUrl(x.Tenant.LogoStoragePath),
                ToPublicUrl(x.Tenant.DefaultProductImageStoragePath),
                _miniAppLinks.BuildShopLink(x.Tenant.Slug)))
            .ToList();
    }

    private string? ToPublicUrl(string? storagePath) =>
        string.IsNullOrWhiteSpace(storagePath) ? null : _storage.GetPublicUrl(storagePath);

    /// <summary>
    /// True only for the slug race: PostgreSQL <c>unique_violation</c> (SQLSTATE 23505) raised while an
    /// inserted <see cref="Tenant"/> is pending. The check constraint on the same column reports
    /// <c>check_violation</c> (23514) and every other <see cref="DbUpdateException"/> must keep
    /// surfacing as an unhandled error rather than being relabelled as a duplicate slug.
    /// </summary>
    private static bool IsTenantsSlugRace(DbUpdateException exception) =>
        exception.InnerException is DbException { SqlState: "23505" }
        && exception.Entries.Any(e => e.State == EntityState.Added && e.Entity is Tenant);
}
