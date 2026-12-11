using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// Manages the active merchant shop's profile, branding assets, order approval mode, and
/// payment configuration. Strictly scoped to <see cref="MerchantServiceBase.TenantId"/>.
/// </summary>
public sealed class MerchantShopService : MerchantServiceBase
{
    private readonly IFileStorageService _storage;
    private readonly MiniAppLinkBuilder _miniAppLinks;

    public MerchantShopService(
        IAppDbContext db,
        ITenantContext tenantContext,
        IClock clock,
        IFileStorageService storage,
        MiniAppLinkBuilder miniAppLinks)
        : base(db, tenantContext, clock)
    {
        _storage = storage;
        _miniAppLinks = miniAppLinks;
    }

    public async Task<MerchantShopDto> GetAsync(CancellationToken cancellationToken = default)
    {
        var tenant = await FindActiveTenantAsync(asNoTracking: true, cancellationToken).ConfigureAwait(false);
        return ToDto(tenant);
    }

    public async Task<MerchantShopDto> UpdateAsync(
        UpdateMerchantShopRequest request,
        CancellationToken cancellationToken = default)
    {
        var tenant = await FindActiveTenantAsync(asNoTracking: false, cancellationToken).ConfigureAwait(false);

        // A currency change rewrites every price in the shop, so it must go through the
        // preview → apply endpoints (ADR-0002 §3.8). The same value is a no-op, not an error.
        if (request.Currency is not null)
        {
            if (string.Equals(request.Currency, tenant.Currency, StringComparison.Ordinal))
            {
                request = request with { Currency = null };
            }
            else
            {
                throw new DomainException(
                    "currency_change_requires_conversion_endpoint",
                    "Changing the shop currency requires POST /api/v1/merchant/shop/change-currency.");
            }
        }

        var changed = false;

        if (request.Name is not null)
        {
            tenant.Name = request.Name.Trim();
            changed = true;
        }

        if (request.DefaultLanguage is not null)
        {
            tenant.DefaultLanguage = request.DefaultLanguage;
            changed = true;
        }

        if (request.RequireOrderApproval.HasValue)
        {
            tenant.RequireOrderApproval = request.RequireOrderApproval.Value;
            changed = true;
        }

        if (request.ShowStockCount.HasValue)
        {
            tenant.ShowStockCount = request.ShowStockCount.Value;
            changed = true;
        }

        if (request.LowStockThreshold.HasValue)
        {
            tenant.LowStockThreshold = request.LowStockThreshold.Value;
            changed = true;
        }

        if (request.PaymentExpiryMinutes.HasValue)
        {
            tenant.PaymentExpiryMinutes = request.PaymentExpiryMinutes.Value;
            changed = true;
        }

        if (request.EnableCardToCard.HasValue)
        {
            tenant.EnableCardToCard = request.EnableCardToCard.Value;
            changed = true;
        }

        if (request.TelegramChannelSpecified)
        {
            tenant.TelegramChannel = TelegramChannelSetting.Normalize(request.TelegramChannel);
            changed = true;
        }

        if (request.EnablePayOnDelivery.HasValue)
        {
            tenant.EnablePayOnDelivery = request.EnablePayOnDelivery.Value;
            changed = true;
        }

        // Opt-in public web catalog (ADR-0015 §3.2): a pure toggle, no side effects on existing links.
        if (request.AllowPublicWebCatalog.HasValue)
        {
            tenant.AllowPublicWebCatalog = request.AllowPublicWebCatalog.Value;
            changed = true;
        }

        if (request.CardNumber is not null)
        {
            var cleaned = request.CardNumber.Trim();
            tenant.CardNumber = string.IsNullOrWhiteSpace(cleaned) ? null : cleaned;
            changed = true;
        }

        if (request.CardHolderName is not null)
        {
            var cleaned = request.CardHolderName.Trim();
            tenant.CardHolderName = string.IsNullOrWhiteSpace(cleaned) ? null : cleaned;
            changed = true;
        }

        if (request.BankName is not null)
        {
            var cleaned = request.BankName.Trim();
            tenant.BankName = string.IsNullOrWhiteSpace(cleaned) ? null : cleaned;
            changed = true;
        }

        if (tenant.EnableCardToCard && string.IsNullOrWhiteSpace(tenant.CardNumber))
        {
            throw new DomainException(
                "card_number_required",
                "A bank card number is required when card-to-card payment is enabled.");
        }

        if (!changed)
        {
            return ToDto(tenant);
        }

        tenant.UpdatedAt = Clock.UtcNow;
        await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        return ToDto(tenant);
    }

    public Task<MerchantShopDto> UploadLogoAsync(
        string? contentType,
        long length,
        Stream content,
        CancellationToken cancellationToken = default) =>
        UploadBrandingImageAsync(
            assetPrefix: "logo",
            getCurrentPath: t => t.LogoStoragePath,
            setPath: (t, path) => t.LogoStoragePath = path,
            contentType,
            length,
            content,
            cancellationToken);

    public Task<MerchantShopDto> DeleteLogoAsync(CancellationToken cancellationToken = default) =>
        DeleteBrandingImageAsync(
            getCurrentPath: t => t.LogoStoragePath,
            setPath: (t, path) => t.LogoStoragePath = path,
            cancellationToken);

    public Task<MerchantShopDto> UploadDefaultProductImageAsync(
        string? contentType,
        long length,
        Stream content,
        CancellationToken cancellationToken = default) =>
        UploadBrandingImageAsync(
            assetPrefix: "default-product",
            getCurrentPath: t => t.DefaultProductImageStoragePath,
            setPath: (t, path) => t.DefaultProductImageStoragePath = path,
            contentType,
            length,
            content,
            cancellationToken);

    public Task<MerchantShopDto> DeleteDefaultProductImageAsync(CancellationToken cancellationToken = default) =>
        DeleteBrandingImageAsync(
            getCurrentPath: t => t.DefaultProductImageStoragePath,
            setPath: (t, path) => t.DefaultProductImageStoragePath = path,
            cancellationToken);

    private async Task<MerchantShopDto> UploadBrandingImageAsync(
        string assetPrefix,
        Func<Tenant, string?> getCurrentPath,
        Action<Tenant, string?> setPath,
        string? contentType,
        long length,
        Stream content,
        CancellationToken cancellationToken)
    {
        var tenant = await FindActiveTenantAsync(asNoTracking: false, cancellationToken).ConfigureAwait(false);

        using var buffer = await ImageUploadValidator
            .ValidateAndBufferAsync(contentType, length, content, cancellationToken)
            .ConfigureAwait(false);

        var extension = ImageUploadValidator.GetExtensionForContentType(contentType!);
        var safeName = $"{assetPrefix}{extension}";
        var tenantId = TenantId;

        var newPath = await _storage
            .SaveAsync(tenantId, "branding", Guid.NewGuid(), safeName, buffer, cancellationToken)
            .ConfigureAwait(false);

        var previousPath = getCurrentPath(tenant);

        try
        {
            setPath(tenant, newPath);
            tenant.UpdatedAt = Clock.UtcNow;
            await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch
        {
            await _storage.DeleteAsync(tenantId, newPath, CancellationToken.None).ConfigureAwait(false);
            throw;
        }

        if (!string.IsNullOrWhiteSpace(previousPath))
        {
            await _storage.DeleteAsync(tenantId, previousPath, cancellationToken).ConfigureAwait(false);
        }

        return ToDto(tenant);
    }

    private async Task<MerchantShopDto> DeleteBrandingImageAsync(
        Func<Tenant, string?> getCurrentPath,
        Action<Tenant, string?> setPath,
        CancellationToken cancellationToken)
    {
        var tenant = await FindActiveTenantAsync(asNoTracking: false, cancellationToken).ConfigureAwait(false);
        var previousPath = getCurrentPath(tenant);

        if (!string.IsNullOrWhiteSpace(previousPath))
        {
            setPath(tenant, null);
            tenant.UpdatedAt = Clock.UtcNow;
            await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

            await _storage.DeleteAsync(TenantId, previousPath, cancellationToken).ConfigureAwait(false);
        }

        return ToDto(tenant);
    }

    private async Task<Tenant> FindActiveTenantAsync(bool asNoTracking, CancellationToken cancellationToken)
    {
        var tenantId = TenantId;
        var query = asNoTracking ? Db.Tenants.AsNoTracking() : Db.Tenants;

        return await query
            .FirstOrDefaultAsync(t => t.Id == tenantId, cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("shop_not_found", $"Shop '{tenantId}' was not found.");
    }

    private MerchantShopDto ToDto(Tenant t) =>
        new(
            t.Id,
            t.Slug,
            t.Name,
            t.DefaultLanguage,
            t.Currency,
            t.IsActive,
            string.IsNullOrWhiteSpace(t.LogoStoragePath) ? null : _storage.GetPublicUrl(t.LogoStoragePath),
            string.IsNullOrWhiteSpace(t.DefaultProductImageStoragePath)
                ? null
                : _storage.GetPublicUrl(t.DefaultProductImageStoragePath),
            t.RequireOrderApproval,
            t.ShowStockCount,
            t.LowStockThreshold,
            t.PaymentExpiryMinutes,
            t.EnableCardToCard,
            t.EnablePayOnDelivery,
            t.CardNumber,
            t.CardHolderName,
            t.BankName,
            t.CreatedAt,
            t.UpdatedAt,
            _miniAppLinks.BuildShopLink(t.Slug),
            t.TelegramChannel,
            t.AllowPublicWebCatalog);
}
