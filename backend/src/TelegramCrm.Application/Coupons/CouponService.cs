using System.Data.Common;
using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Coupons;

/// <summary>Tenant-scoped merchant coupon management.</summary>
public sealed class CouponService
{
    private const string _uniqueViolationSqlState = "23505";
    private readonly IAppDbContext _db;
    private readonly ITenantContext _tenantContext;
    private readonly IClock _clock;

    public CouponService(IAppDbContext db, ITenantContext tenantContext, IClock clock)
    {
        _db = db;
        _tenantContext = tenantContext;
        _clock = clock;
    }

    public async Task<PagedResult<CouponDto>> ListAsync(int? page, int? pageSize, bool? isActive, string? q, CancellationToken cancellationToken = default)
    {
        var (currentPage, size) = Paging.Normalize(page, pageSize);
        var query = _db.Coupons.AsNoTracking();
        if (isActive.HasValue)
        {
            query = query.Where(c => c.IsActive == isActive.Value);
        }
        if (!string.IsNullOrWhiteSpace(q))
        {
            query = query.Where(c => c.Code.Contains(q));
        }
        var total = await query.CountAsync(cancellationToken).ConfigureAwait(false);
        var items = await query.OrderByDescending(c => c.CreatedAt).ThenByDescending(c => c.Id)
            .Skip((currentPage - 1) * size).Take(size)
            .Select(c => new CouponDto(
                c.Id, c.Code, c.Type == CouponType.Percent ? "percent" : "fixed", c.Value, c.MinOrderAmount,
                c.MaxDiscountAmount, c.UsageLimit, c.UsedCount, c.StartsAt, c.ExpiresAt, c.IsActive, c.CreatedAt,
                c.UpdatedAt, c.ApplicableTagId,
                c.ApplicableTagId == null
                    ? null
                    : _db.Tags.Where(t => t.Id == c.ApplicableTagId).Select(t => t.Name).FirstOrDefault(),
                c.AllowOnDiscountedProducts))
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        return new PagedResult<CouponDto>(items, total, currentPage, size);
    }

    public async Task<CouponDto> GetAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var row = await _db.Coupons.AsNoTracking()
            .Where(c => c.Id == id)
            .Select(c => new
            {
                Coupon = c,
                TagName = c.ApplicableTagId == null
                    ? null
                    : _db.Tags.Where(t => t.Id == c.ApplicableTagId).Select(t => t.Name).FirstOrDefault(),
            })
            .FirstOrDefaultAsync(cancellationToken).ConfigureAwait(false)
            ?? throw NotFound(id);
        return Map(row.Coupon, row.TagName);
    }

    public async Task<CouponDto> CreateAsync(CreateCouponRequest request, CancellationToken cancellationToken = default)
    {
        var now = _clock.UtcNow;
        CouponRequestRules.EnsureCodeHasNoWhitespace(request.Code);
        var tagName = await ResolveTagNameOrThrowAsync(request.ApplicableTagId, cancellationToken).ConfigureAwait(false);
        var coupon = new Coupon
        {
            TenantId = RequireTenantId(),
            Code = request.Code,
            Type = ParseType(request.Type),
            Value = request.Value,
            MinOrderAmount = request.MinOrderAmount,
            MaxDiscountAmount = request.MaxDiscountAmount,
            UsageLimit = request.UsageLimit,
            StartsAt = CouponWindow.ToUtc(request.StartsAt),
            ExpiresAt = CouponWindow.ToUtc(request.ExpiresAt),
            IsActive = request.IsActive,
            ApplicableTagId = request.ApplicableTagId is { } tagId && tagId != Guid.Empty ? tagId : null,
            AllowOnDiscountedProducts = request.AllowOnDiscountedProducts,
            UsedCount = 0,
            CreatedAt = now,
            UpdatedAt = now,
        };
        _db.Coupons.Add(coupon);
        try { await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false); }
        catch (DbUpdateException exception) when (IsCodeConflict(exception)) { throw CodeTaken(); }
        return Map(coupon, tagName);
    }

    public async Task<CouponDto> UpdateAsync(Guid id, UpdateCouponRequest request, CancellationToken cancellationToken = default)
    {
        var coupon = await _db.Coupons.FirstOrDefaultAsync(c => c.Id == id, cancellationToken).ConfigureAwait(false) ?? throw NotFound(id);
        if (request.Code is not null)
        {
            CouponRequestRules.EnsureCodeHasNoWhitespace(request.Code);
            coupon.Code = request.Code;
        }

        if (request.Type is not null)
        {
            coupon.Type = ParseType(request.Type);
        }

        if (request.Value.HasValue)
        {
            coupon.Value = request.Value.Value;
        }

        if (request.MinOrderAmount.HasValue)
        {
            coupon.MinOrderAmount = request.MinOrderAmount;
        }

        if (request.MaxDiscountAmount.HasValue)
        {
            coupon.MaxDiscountAmount = request.MaxDiscountAmount;
        }

        if (request.UsageLimit.HasValue)
        {
            coupon.UsageLimit = request.UsageLimit;
        }

        if (request.StartsAt.HasValue)
        {
            coupon.StartsAt = CouponWindow.ToUtc(request.StartsAt);
        }

        if (request.ExpiresAt.HasValue)
        {
            coupon.ExpiresAt = CouponWindow.ToUtc(request.ExpiresAt);
        }

        if (request.IsActive.HasValue)
        {
            coupon.IsActive = request.IsActive.Value;
        }

        string? tagName = null;
        if (request.ApplicableTagId.HasValue)
        {
            // null = unchanged; Guid.Empty = clear the restriction; a real id must belong to this tenant.
            if (request.ApplicableTagId.Value == Guid.Empty)
            {
                coupon.ApplicableTagId = null;
            }
            else
            {
                tagName = await ResolveTagNameOrThrowAsync(request.ApplicableTagId, cancellationToken).ConfigureAwait(false);
                coupon.ApplicableTagId = request.ApplicableTagId.Value;
            }
        }

        if (request.AllowOnDiscountedProducts.HasValue)
        {
            coupon.AllowOnDiscountedProducts = request.AllowOnDiscountedProducts.Value;
        }

        coupon.UpdatedAt = _clock.UtcNow;
        CouponRequestRules.EnsureMergedStateIsValid(coupon);
        try { await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false); }
        catch (DbUpdateException exception) when (IsCodeConflict(exception)) { throw CodeTaken(); }
        tagName ??= await ResolveTagNameOrThrowAsync(coupon.ApplicableTagId, cancellationToken).ConfigureAwait(false);
        return Map(coupon, tagName);
    }

    public async Task DeleteAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var coupon = await _db.Coupons.FirstOrDefaultAsync(c => c.Id == id, cancellationToken).ConfigureAwait(false) ?? throw NotFound(id);
        _db.Coupons.Remove(coupon);
        await _db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
    }

    internal static CouponType ParseType(string value) => CouponRequestRules.TryParseType(value, out var type)
        ? type
        : throw new DomainException("coupon_invalid_value", "Coupon type is invalid.");

    private Guid RequireTenantId() => _tenantContext.TenantId is { } tenantId && tenantId != Guid.Empty
        ? tenantId : throw new InvalidOperationException("CouponService ran without a resolved tenant.");

    /// <summary>
    /// Resolves the display name of a tag restriction, failing closed with 404 <c>coupon_tag_not_found</c>
    /// when the id is not a tag of the current tenant. A foreign tenant's tag is indistinguishable from a
    /// missing one, so the response is never an existence oracle.
    /// </summary>
    private async Task<string?> ResolveTagNameOrThrowAsync(Guid? tagId, CancellationToken cancellationToken)
    {
        if (tagId is not { } id || id == Guid.Empty)
        {
            return null;
        }

        var tenantId = RequireTenantId();
        var name = await _db.Tags
            .AsNoTracking()
            .Where(t => t.Id == id && t.TenantId == tenantId)
            .Select(t => t.Name)
            .FirstOrDefaultAsync(cancellationToken)
            .ConfigureAwait(false);

        return name ?? throw new NotFoundException("coupon_tag_not_found", "Customer tag was not found.");
    }

    private static CouponDto Map(Coupon c, string? applicableTagName = null) => new(c.Id, c.Code, c.Type == CouponType.Percent ? "percent" : "fixed", c.Value, c.MinOrderAmount, c.MaxDiscountAmount, c.UsageLimit, c.UsedCount, c.StartsAt, c.ExpiresAt, c.IsActive, c.CreatedAt, c.UpdatedAt, c.ApplicableTagId, applicableTagName, c.AllowOnDiscountedProducts);
    private static NotFoundException NotFound(Guid id) => new("coupon_not_found", $"Coupon '{id}' was not found.");
    private static DomainException CodeTaken() => new("coupon_code_taken", "A coupon with this code already exists.");
    private static bool IsCodeConflict(DbUpdateException exception) =>
        exception.InnerException is DbException { SqlState: _uniqueViolationSqlState } dbException &&
        string.Equals(dbException.GetType().GetProperty("ConstraintName")?.GetValue(dbException) as string,
            "UX_Coupons_TenantId_Code", StringComparison.Ordinal);
}
