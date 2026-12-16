using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Inventory;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Digital;

/// <summary>
/// The code pool (v0.6.0 §8.2 endpoints 13–15): bulk import, masked listing and deletion of unclaimed codes.
/// </summary>
/// <remarks>
/// <para>
/// Stock coupling (§4.1): when the product's config has <c>SyncStockWithCodePool</c>, every imported code raises
/// <c>Product.Stock</c> by one and writes one <see cref="StockMovement"/> with
/// <see cref="StockMovementSource.DigitalCodeAdded"/>; deleting an unclaimed code moves it back down. Claiming never
/// touches stock — the pool *is* the stock.
/// </para>
/// <para>
/// The whole import is one transaction, and the v0.6.0 stock lifecycle hook runs inside it before
/// <c>SaveChangesAsync</c> so a 0 → &gt;0 transition fires the back-in-stock trigger and the low-stock machine sees the
/// new level.
/// </para>
/// </remarks>
public sealed class DigitalCodeService : MerchantServiceBase
{
    /// <summary>Maximum codes accepted by one import call (contract §8.2 endpoint 13).</summary>
    public const int MaxCodesPerImport = 5000;

    /// <summary>Code values longer than this are rejected as invalid rather than truncated.</summary>
    public const int MaxCodeLength = 2000;

    private const int _defaultPageSize = 50;
    private const int _maxPageSize = 200;

    private readonly IStockLifecycleService _stockLifecycle;

    public DigitalCodeService(
        IAppDbContext db,
        ITenantContext tenantContext,
        IClock clock,
        IStockLifecycleService stockLifecycle)
        : base(db, tenantContext, clock)
    {
        _stockLifecycle = stockLifecycle;
    }

    /// <summary>
    /// Endpoint 13. Deduplicates ordinally (case-sensitive, matching the unique index), skips blank/oversized values as
    /// invalid, and ignores values that already exist for the product as duplicates.
    /// </summary>
    public async Task<AddDigitalCodesResult> AddAsync(
        Guid productId,
        AddDigitalCodesRequest request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        var product = await FindProductAsync(productId, cancellationToken).ConfigureAwait(false);

        // v0.7.0: importing codes syncs Product.Stock — a write path that must never run for a
        // variant-managed product (digital × variants are mutually exclusive, §2.6).
        await EnsureNoVariantsAsync(product.Id, cancellationToken).ConfigureAwait(false);

        if (request.Codes is null || request.Codes.Count == 0)
        {
            throw Invalid("At least one code is required.");
        }

        if (request.Codes.Count > MaxCodesPerImport)
        {
            throw Invalid($"At most {MaxCodesPerImport} codes can be imported at once.");
        }

        var seen = new HashSet<string>(StringComparer.Ordinal);
        var candidates = new List<string>(request.Codes.Count);
        var invalid = 0;

        foreach (var raw in request.Codes)
        {
            var value = raw?.Trim();
            if (string.IsNullOrEmpty(value) || value.Length > MaxCodeLength)
            {
                invalid++;
                continue;
            }

            if (!seen.Add(value))
            {
                // Same code twice in one file is an input mistake, not a duplicate against the pool.
                invalid++;
            }
            else
            {
                candidates.Add(value);
            }
        }

        if (candidates.Count == 0)
        {
            throw Invalid("None of the submitted codes is usable.");
        }

        var config = await Db.ProductDigitalConfigs
            .AsNoTracking()
            .FirstOrDefaultAsync(c => c.ProductId == product.Id, cancellationToken)
            .ConfigureAwait(false);

        var existing = await Db.ProductDigitalCodes
            .AsNoTracking()
            .Where(c => c.ProductId == product.Id && candidates.Contains(c.CodeValue))
            .Select(c => c.CodeValue)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var existingSet = new HashSet<string>(existing, StringComparer.Ordinal);
        var toInsert = candidates.Where(value => !existingSet.Contains(value)).ToList();
        // Two sources of "duplicate": a value repeated inside the file, and a value already in the pool.
        var duplicates = request.Codes.Count - invalid - toInsert.Count;

        var now = Clock.UtcNow;
        var isInMemory = Db.Database.ProviderName?.Contains("InMemory", StringComparison.Ordinal) == true;
        var transaction = isInMemory
            ? null
            : await Db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);

        try
        {
            foreach (var value in toInsert)
            {
                Db.ProductDigitalCodes.Add(new ProductDigitalCode
                {
                    Id = Guid.NewGuid(),
                    TenantId = TenantId,
                    ProductId = product.Id,
                    CodeValue = value,
                    IsClaimed = false,
                    CreatedAtUtc = now,
                    CreatedAt = now,
                    UpdatedAt = now,
                });
            }

            var stockBefore = product.Stock;

            if (config?.SyncStockWithCodePool == true && toInsert.Count > 0)
            {
                for (var index = 0; index < toInsert.Count; index++)
                {
                    StockLedger.Add(
                        Db,
                        StockLedger.Record(
                            TenantId,
                            product.Id,
                            1,
                            stockBefore + index + 1,
                            StockMovementSource.DigitalCodeAdded,
                            now,
                            "Digital code added to the pool."));
                }

                ApplyStock(product, toInsert.Count);

                // 0 → >0 must fire the back-in-stock trigger, and the low-stock machine must see the new level.
                await _stockLifecycle
                    .TrackChangeAsync(product.Id, stockBefore, stockBefore + toInsert.Count, StockMovementSource.DigitalCodeAdded, cancellationToken)
                    .ConfigureAwait(false);
            }

            await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

            if (transaction is not null)
            {
                await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
            }

            var freeCodeCount = await Db.ProductDigitalCodes
                .CountAsync(c => c.ProductId == product.Id && !c.IsClaimed, cancellationToken)
                .ConfigureAwait(false);

            return new AddDigitalCodesResult(toInsert.Count, duplicates, invalid, freeCodeCount);
        }
        catch
        {
            if (transaction is not null)
            {
                await transaction.RollbackAsync(cancellationToken).ConfigureAwait(false);
            }

            throw;
        }
        finally
        {
            if (transaction is not null)
            {
                await transaction.DisposeAsync().ConfigureAwait(false);
            }
        }
    }

    /// <summary>Endpoint 14. Values are masked (<c>••••1234</c>) unless <paramref name="reveal"/> is explicitly true.</summary>
    public async Task<DigitalCodePageDto> ListAsync(
        Guid productId,
        int page,
        int pageSize,
        bool? claimed,
        bool reveal,
        CancellationToken cancellationToken = default)
    {
        var product = await FindProductAsync(productId, cancellationToken).ConfigureAwait(false);

        page = page < 1 ? 1 : page;
        pageSize = pageSize < 1 ? _defaultPageSize : Math.Min(pageSize, _maxPageSize);

        var query = Db.ProductDigitalCodes
            .AsNoTracking()
            .Where(c => c.ProductId == product.Id);

        if (claimed.HasValue)
        {
            query = query.Where(c => c.IsClaimed == claimed.Value);
        }

        var total = await query.CountAsync(cancellationToken).ConfigureAwait(false);

        var rows = await query
            .OrderByDescending(c => c.CreatedAtUtc)
            .ThenBy(c => c.Id)
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .Select(c => new
            {
                c.Id,
                c.CodeValue,
                c.IsClaimed,
                c.ClaimedOrderId,
                c.ClaimedAtUtc,
                c.CreatedAtUtc,
            })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var freeCount = await Db.ProductDigitalCodes
            .CountAsync(c => c.ProductId == product.Id && !c.IsClaimed, cancellationToken)
            .ConfigureAwait(false);

        var items = rows
            .Select(row => new DigitalCodeDto(
                row.Id,
                reveal ? row.CodeValue : Mask(row.CodeValue),
                row.IsClaimed,
                row.ClaimedOrderId,
                row.ClaimedAtUtc,
                row.CreatedAtUtc))
            .ToArray();

        return new DigitalCodePageDto(items, total, freeCount, total - freeCount);
    }

    /// <summary>
    /// Endpoint 15. Only an unclaimed code can be deleted: a claimed one is part of an order's history
    /// (<c>409 digital_code_claimed</c>).
    /// </summary>
    public async Task DeleteAsync(Guid productId, Guid codeId, CancellationToken cancellationToken = default)
    {
        var product = await FindProductAsync(productId, cancellationToken).ConfigureAwait(false);

        // v0.7.0: deleting a pool code syncs Product.Stock — rejected for variant-managed products.
        await EnsureNoVariantsAsync(product.Id, cancellationToken).ConfigureAwait(false);

        var code = await Db.ProductDigitalCodes
            .FirstOrDefaultAsync(c => c.Id == codeId && c.ProductId == product.Id, cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("digital_code_not_found", $"Code '{codeId}' was not found.");

        if (code.IsClaimed)
        {
            throw new DomainException(
                "digital_code_claimed",
                "This code has already been delivered with an order and cannot be deleted.");
        }

        var config = await Db.ProductDigitalConfigs
            .AsNoTracking()
            .FirstOrDefaultAsync(c => c.ProductId == product.Id, cancellationToken)
            .ConfigureAwait(false);

        var now = Clock.UtcNow;
        var isInMemory = Db.Database.ProviderName?.Contains("InMemory", StringComparison.Ordinal) == true;
        var transaction = isInMemory
            ? null
            : await Db.Database.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);

        try
        {
            Db.ProductDigitalCodes.Remove(code);

            if (config?.SyncStockWithCodePool == true)
            {
                // Deliberately not clamped at 0: a pool that outran its stock must surface as a data problem, not a
                // silently inconsistent ledger. The clamp case is covered by the same conditional update as ProductService.
                var stockBefore = product.Stock;
                if (stockBefore > 0)
                {
                    StockLedger.Add(
                        Db,
                        StockLedger.Record(
                            TenantId,
                            product.Id,
                            -1,
                            stockBefore - 1,
                            StockMovementSource.DigitalCodeRemoved,
                            now,
                            "Digital code deleted from the pool."));

                    ApplyStock(product, -1);

                    await _stockLifecycle
                        .TrackChangeAsync(product.Id, stockBefore, stockBefore - 1, StockMovementSource.DigitalCodeRemoved, cancellationToken)
                        .ConfigureAwait(false);
                }
            }

            await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

            if (transaction is not null)
            {
                await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
            }
        }
        catch
        {
            if (transaction is not null)
            {
                await transaction.RollbackAsync(cancellationToken).ConfigureAwait(false);
            }

            throw;
        }
        finally
        {
            if (transaction is not null)
            {
                await transaction.DisposeAsync().ConfigureAwait(false);
            }
        }
    }

    /// <summary>
    /// Applies <paramref name="delta"/> to <c>Products.Stock</c> through the tracked entity, with the same conditional
    /// guard ProductService uses.
    /// </summary>
    /// <remarks>
    /// Deliberately not <c>ExecuteUpdate</c>: the set-based form replaces the row (and its <c>xmin</c>) behind the change
    /// tracker, so the very next tracked write in the same request — the v0.6.0 low-stock/back-in-stock hook — would be
    /// rejected as an optimistic-concurrency violation. Mutating the tracked entity keeps the whole request to a single
    /// UPDATE per product, and that UPDATE still carries the row-version guard.
    /// </remarks>
    private void ApplyStock(Product product, int delta)
    {
        if (product.Stock + delta < 0)
        {
            return;
        }

        product.Stock += delta;
        product.ChannelRevision += 1;
        product.UpdatedAt = Clock.UtcNow;
    }

    /// <summary>v0.7.0: pool import/delete are product-level stock writes, so a product with variants is
    /// refused outright (<c>422 variant_stock_managed</c>) before any code row or stock value can move.</summary>
    private async Task EnsureNoVariantsAsync(Guid productId, CancellationToken cancellationToken)
    {
        var hasVariants = await Db.ProductVariants
            .AnyAsync(v => v.ProductId == productId, cancellationToken)
            .ConfigureAwait(false);
        if (hasVariants)
        {
            throw new DomainException(
                "variant_stock_managed",
                "This product's stock is managed by its variants; digital code pools cannot change it.");
        }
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

    /// <summary>«••••1234»: last four characters, so a seller can still tell two codes apart without seeing them.</summary>
    internal static string Mask(string value) =>
        value.Length <= 4 ? "••••" : "••••" + value[^4..];

    private static DomainException Invalid(string message) => new("digital_codes_invalid", message);
}
