using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Digital;

/// <summary>
/// Merchant-side digital delivery configuration (v0.6.0 §8.2 endpoints 11, 12 and 16): read/update the per-product config
/// and upload its file asset.
/// </summary>
/// <remarks>
/// Ownership failures are always <c>404 product_not_found</c>, never 403 (§5.2) — a foreign product id and a
/// non-existent one must be indistinguishable.
/// </remarks>
public sealed class DigitalConfigService : MerchantServiceBase
{
    private readonly IFileStorageService _storage;

    public DigitalConfigService(IAppDbContext db, ITenantContext tenantContext, IClock clock, IFileStorageService storage)
        : base(db, tenantContext, clock)
    {
        _storage = storage;
    }

    public async Task<DigitalDeliveryConfigDto> GetAsync(Guid productId, Guid? variantId = null, CancellationToken cancellationToken = default)
    {
        var product = await FindProductAsync(productId, cancellationToken).ConfigureAwait(false);
        await EnsureVariantBelongsToProductAsync(product.Id, variantId, cancellationToken).ConfigureAwait(false);
        var config = await Db.ProductDigitalConfigs
            .FirstOrDefaultAsync(c => c.ProductId == product.Id && c.VariantId == variantId, cancellationToken)
            .ConfigureAwait(false);

        return await ToDtoAsync(product, config, variantId, cancellationToken).ConfigureAwait(false);
    }

    public async Task<DigitalDeliveryConfigDto> UpdateAsync(
        Guid productId,
        Guid? variantId,
        UpdateDigitalDeliveryRequest request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        var product = await FindProductAsync(productId, cancellationToken).ConfigureAwait(false);
        await EnsureVariantBelongsToProductAsync(product.Id, variantId, cancellationToken).ConfigureAwait(false);

        var config = await Db.ProductDigitalConfigs
            .FirstOrDefaultAsync(c => c.ProductId == product.Id && c.VariantId == variantId, cancellationToken)
            .ConfigureAwait(false);

        var deliveryType = ParseDeliveryType(request.DeliveryType);
        var staticContent = Trim(request.StaticContentText, 4000);
        var deliveryNote = Trim(request.DeliveryNote, 1000);

        if (request.Enabled && deliveryType == DigitalDeliveryType.None)
        {
            throw Invalid("A delivery type is required when digital delivery is enabled.");
        }

        if (deliveryType == DigitalDeliveryType.StaticContent && string.IsNullOrWhiteSpace(staticContent))
        {
            throw Invalid("Static content delivery needs the text that is sent to the buyer.");
        }

        if (deliveryType == DigitalDeliveryType.FileAsset
            && (config is null || string.IsNullOrWhiteSpace(config.FileStoragePath)))
        {
            throw Invalid("File delivery needs an uploaded file; upload it first or pick another delivery type.");
        }

        if (config is null)
        {
            config = new ProductDigitalConfig
            {
                ProductId = product.Id,
                TenantId = TenantId,
                VariantId = variantId,
                CreatedAt = Clock.UtcNow,
                UpdatedAt = Clock.UtcNow,
            };
            Db.ProductDigitalConfigs.Add(config);
        }

        config.Enabled = request.Enabled;
        config.DeliveryType = deliveryType;
        config.StaticContentText = deliveryType == DigitalDeliveryType.StaticContent ? staticContent : null;
        config.DeliveryNote = deliveryNote;
        config.SyncStockWithCodePool = request.SyncStockWithCodePool;
        config.UpdatedAt = Clock.UtcNow;

        await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        return await ToDtoAsync(product, config, variantId, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Endpoint 16: stores the file and switches the product to file delivery in one step. The validated bytes are the
    /// only thing written — the declared content type is ignored in favour of the canonical one.
    /// </summary>
    public async Task<DigitalDeliveryConfigDto> UploadFileAsync(
        Guid productId,
        Guid? variantId,
        string? fileName,
        string? contentType,
        long declaredLength,
        Stream content,
        CancellationToken cancellationToken = default)
    {
        var product = await FindProductAsync(productId, cancellationToken).ConfigureAwait(false);
        await EnsureVariantBelongsToProductAsync(product.Id, variantId, cancellationToken).ConfigureAwait(false);

        await using var buffer = await DigitalAssetValidator
            .ValidateAndBufferAsync(fileName, contentType, declaredLength, content, cancellationToken)
            .ConfigureAwait(false);

        var canonicalContentType = DigitalAssetValidator.GetContentType(fileName);
        var safeName = BuildStoredFileName(fileName, SafeBaseName(fileName));

        var storagePath = await _storage
            .SaveAsync(TenantId, "digital", product.Id, safeName, buffer, cancellationToken)
            .ConfigureAwait(false);

        var config = await Db.ProductDigitalConfigs
            .FirstOrDefaultAsync(c => c.ProductId == product.Id && c.VariantId == variantId, cancellationToken)
            .ConfigureAwait(false);

        var previousPath = config?.FileStoragePath;

        if (config is null)
        {
            config = new ProductDigitalConfig
            {
                ProductId = product.Id,
                TenantId = TenantId,
                VariantId = variantId,
                CreatedAt = Clock.UtcNow,
            };
            Db.ProductDigitalConfigs.Add(config);
        }

        config.Enabled = true;
        config.DeliveryType = DigitalDeliveryType.FileAsset;
        config.FileStoragePath = storagePath;
        config.FileName = SafeOriginalName(fileName);
        config.FileContentType = canonicalContentType;
        config.FileSizeBytes = buffer.Length;
        config.UpdatedAt = Clock.UtcNow;

        await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        if (!string.IsNullOrWhiteSpace(previousPath) && !string.Equals(previousPath, storagePath, StringComparison.Ordinal))
        {
            // Old file is no longer reachable: replace, never accumulate.
            await _storage.DeleteAsync(TenantId, previousPath, cancellationToken).ConfigureAwait(false);
        }

        return await ToDtoAsync(product, config, variantId, cancellationToken).ConfigureAwait(false);
    }

    private async Task<Product> FindProductAsync(Guid productId, CancellationToken cancellationToken)
    {
        var product = await Db.Products
            .FirstOrDefaultAsync(p => p.Id == productId, cancellationToken)
            .ConfigureAwait(false);

        return product ?? throw new NotFoundException(
            "product_not_found",
            $"Product '{productId}' was not found.");
    }

    /// <summary>
    /// Validates that <paramref name="variantId"/>, when present, names a variant of this product in this tenant
    /// (v0.9.0 Axis 1 §1.7): omitted = product level, provided = must belong to the same product+tenant,
    /// else <c>404 variant_not_found</c> (no existence oracle for another product's or tenant's variant).
    /// </summary>
    private async Task EnsureVariantBelongsToProductAsync(
        Guid productId,
        Guid? variantId,
        CancellationToken cancellationToken)
    {
        if (variantId is not { } id)
        {
            return;
        }

        var exists = await Db.ProductVariants
            .AsNoTracking()
            .AnyAsync(v => v.Id == id && v.ProductId == productId, cancellationToken)
            .ConfigureAwait(false);
        if (!exists)
        {
            throw new NotFoundException("variant_not_found", $"Variant '{variantId}' was not found.");
        }
    }

    private async Task<DigitalDeliveryConfigDto> ToDtoAsync(
        Product product,
        ProductDigitalConfig? config,
        Guid? variantId,
        CancellationToken cancellationToken)
    {
        var freeCount = await Db.ProductDigitalCodes
            .CountAsync(c => c.ProductId == product.Id && c.VariantId == variantId && !c.IsClaimed, cancellationToken)
            .ConfigureAwait(false);

        var claimedCount = await Db.ProductDigitalCodes
            .CountAsync(c => c.ProductId == product.Id && c.VariantId == variantId && c.IsClaimed, cancellationToken)
            .ConfigureAwait(false);

        var file = config is null || string.IsNullOrWhiteSpace(config.FileName)
            ? null
            : new DigitalDeliveryFileDto(config.FileName, config.FileSizeBytes ?? 0, config.FileContentType ?? "application/octet-stream");

        return new DigitalDeliveryConfigDto(
            config?.Enabled ?? false,
            (config?.DeliveryType ?? DigitalDeliveryType.None).ToString(),
            config?.StaticContentText,
            config?.DeliveryNote,
            config?.SyncStockWithCodePool ?? true,
            file,
            freeCount,
            claimedCount);
    }

    /// <summary>
    /// Accepts the enum name in either casing style (<c>code_pool</c>, <c>CodePool</c>, <c>codePool</c>) or the numeric
    /// value; anything else is 422 <c>digital_config_invalid</c>.
    /// </summary>
    private static DigitalDeliveryType ParseDeliveryType(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return DigitalDeliveryType.None;
        }

        var normalized = value.Trim()
            .Replace("_", string.Empty, StringComparison.Ordinal)
            .Replace("-", string.Empty, StringComparison.Ordinal);

        if (int.TryParse(normalized, out var numeric) && Enum.IsDefined(typeof(DigitalDeliveryType), numeric))
        {
            return (DigitalDeliveryType)numeric;
        }

        return normalized.ToLowerInvariant() switch
        {
            "none" => DigitalDeliveryType.None,
            "codepool" => DigitalDeliveryType.CodePool,
            "staticcontent" => DigitalDeliveryType.StaticContent,
            "fileasset" or "file" => DigitalDeliveryType.FileAsset,
            _ => throw Invalid(
                "DeliveryType must be one of: none, code_pool, static_content, file_asset."),
        };
    }

    private static string? Trim(string? value, int max)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return null;
        }

        var trimmed = value.Trim();
        return trimmed.Length <= max ? trimmed : trimmed[..max];
    }

    private static string SafeOriginalName(string? fileName)
    {
        var name = (fileName ?? "file").Replace('\\', '/').Split('/').Last();
        return name.Length > 260 ? name[..260] : name;
    }

    private static string SafeBaseName(string? fileName)
    {
        var extension = DigitalAssetValidator.GetExtension(fileName);
        var name = SafeOriginalName(fileName);
        var dot = name.LastIndexOf('.');
        var baseName = dot > 0 ? name[..dot] : name;
        baseName = new string(baseName.Where(c => char.IsLetterOrDigit(c) || c is '-' or '_').ToArray());

        return string.IsNullOrEmpty(baseName) ? $"file{extension}" : baseName;
    }

    private static string BuildStoredFileName(string? fileName, string baseName) => baseName + DigitalAssetValidator.GetExtension(fileName);

    private static DomainException Invalid(string message) => new("digital_config_invalid", message);
}
