using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// Customer and tag management for the merchant back-office (contract v1.2 §4.3).
/// Uniqueness is tenant-scoped — <c>(TenantId, TelegramUserId)</c> and <c>(TenantId, Name)</c> —
/// so two shops may legitimately hold the same customer or tag name.
/// </summary>
public sealed class CustomerService : MerchantServiceBase
{
    private readonly ITelegramChatLookup _chatLookup;
    private readonly TelegramChatRefreshCooldown _refreshCooldown;

    public CustomerService(
        IAppDbContext db,
        ITenantContext tenantContext,
        IClock clock,
        ITelegramChatLookup chatLookup,
        TelegramChatRefreshCooldown refreshCooldown)
        : base(db, tenantContext, clock)
    {
        _chatLookup = chatLookup;
        _refreshCooldown = refreshCooldown;
    }

    public async Task<PagedResult<CustomerDto>> ListAsync(
        int? page,
        int? pageSize,
        string? q,
        Guid? tagId,
        CancellationToken cancellationToken = default)
    {
        var (normalizedPage, normalizedSize) = Paging.Normalize(page, pageSize);

        var query = Db.Customers.AsNoTracking();

        if (!string.IsNullOrWhiteSpace(q))
        {
            var pattern = SearchPattern.Contains(q);
#pragma warning disable CA1304, CA1311
            query = query.Where(c =>
                (c.DisplayName != null && EF.Functions.Like(c.DisplayName.ToLower(), pattern, SearchPattern.EscapeChar)) ||
                (c.Phone != null && EF.Functions.Like(c.Phone.ToLower(), pattern, SearchPattern.EscapeChar)) ||
                (c.TelegramUsername != null && EF.Functions.Like(c.TelegramUsername.ToLower(), pattern, SearchPattern.EscapeChar)));
#pragma warning restore CA1304, CA1311
        }

        if (tagId.HasValue)
        {
            query = query.Where(c => c.Tags.Any(t => t.TagId == tagId.Value));
        }

        var total = await query.CountAsync(cancellationToken).ConfigureAwait(false);
        var customers = await query
            .OrderBy(c => c.DisplayName)
            .ThenBy(c => c.TelegramUserId)
            .Skip((normalizedPage - 1) * normalizedSize)
            .Take(normalizedSize)
            .Include(c => c.Tags)
            .ThenInclude(t => t.Tag)
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        // One grouped query for the whole page — never one stats query per customer.
        var stats = await LoadStatsForCustomersAsync(
                customers.ConvertAll(c => c.Id),
                cancellationToken)
            .ConfigureAwait(false);

        return new PagedResult<CustomerDto>(
            customers.ConvertAll(c => ToDto(c, stats.For(c.Id))),
            total,
            normalizedPage,
            normalizedSize);
    }

    public async Task<CustomerDto> GetAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var customer = await Db.Customers
            .AsNoTracking()
            .Include(c => c.Tags)
            .ThenInclude(t => t.Tag)
            .FirstOrDefaultAsync(c => c.Id == id, cancellationToken)
            .ConfigureAwait(false)
            ?? throw NotFound(id);

        return ToDto(customer, await LoadStatsAsync(customer.Id, cancellationToken).ConfigureAwait(false));
    }

    public async Task<CustomerDto> CreateAsync(
        CreateCustomerRequest request,
        CancellationToken cancellationToken = default)
    {
        var duplicate = await Db.Customers
            .AnyAsync(c => c.TelegramUserId == request.TelegramUserId, cancellationToken)
            .ConfigureAwait(false);

        if (duplicate)
        {
            throw new DomainException(
                "customer_exists",
                $"A customer with Telegram user id {request.TelegramUserId} already exists in this shop.");
        }

        var username = TelegramUsernameHelper.Normalize(request.TelegramUsername);
        if (username is null)
        {
            var platformUsername = await Db.Users
                .AsNoTracking()
                .Where(u => u.TelegramUserId == request.TelegramUserId)
                .Select(u => u.Username)
                .FirstOrDefaultAsync(cancellationToken)
                .ConfigureAwait(false);

            username = TelegramUsernameHelper.Normalize(platformUsername);
        }

        var now = Clock.UtcNow;
        var customer = new Customer
        {
            TenantId = TenantId,
            TelegramUserId = request.TelegramUserId,
            TelegramUsername = username,
            DisplayName = request.DisplayName?.Trim(),
            Phone = request.Phone?.Trim(),
            Notes = request.Notes,
            CreatedAt = now,
            UpdatedAt = now,
        };

        Db.Customers.Add(customer);
        await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        return ToDto(customer, await LoadStatsAsync(customer.Id, cancellationToken).ConfigureAwait(false));
    }

    public async Task<CustomerDto> UpdateAsync(
        Guid id,
        UpdateCustomerRequest request,
        CancellationToken cancellationToken = default)
    {
        var customer = await Db.Customers
            .Include(c => c.Tags)
            .ThenInclude(t => t.Tag)
            .FirstOrDefaultAsync(c => c.Id == id, cancellationToken)
            .ConfigureAwait(false)
            ?? throw NotFound(id);

        if (request.TelegramUsername is not null)
        {
            customer.TelegramUsername = TelegramUsernameHelper.Normalize(request.TelegramUsername);
        }

        if (request.DisplayName is not null)
        {
            customer.DisplayName = request.DisplayName.Trim();
        }

        if (request.Phone is not null)
        {
            customer.Phone = request.Phone.Trim();
        }

        if (request.Notes is not null)
        {
            customer.Notes = request.Notes;
        }

        customer.UpdatedAt = Clock.UtcNow;
        await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        return ToDto(customer, await LoadStatsAsync(customer.Id, cancellationToken).ConfigureAwait(false));
    }

    /// <summary>
    /// On-demand Telegram-handle refresh for one customer (W6-3). The merchant taps «چت مستقیم» on a customer
    /// whose card only shows the numeric id; this reads <c>getChat</c> once, so the next tap can open
    /// <c>https://t.me/{username}</c>. There is no background job: the cooldown, not a schedule, bounds the reads.
    /// </summary>
    /// <remarks>
    /// A customer outside the caller's tenant is indistinguishable from a missing one — the tenant filter simply
    /// returns no row, so both produce <c>404 customer_not_found</c>. Inside the cooldown window the database
    /// value is returned untouched with <c>Synced = false</c> and the Bot API is not called at all.
    /// </remarks>
    public async Task<CustomerTelegramRefreshDto> RefreshTelegramAsync(
        Guid id,
        CancellationToken cancellationToken = default)
    {
        var customer = await Db.Customers
            .FirstOrDefaultAsync(c => c.Id == id, cancellationToken)
            .ConfigureAwait(false)
            ?? throw NotFound(id);

        if (!_refreshCooldown.TryAcquire(TenantId, customer.Id))
        {
            return new CustomerTelegramRefreshDto(customer.TelegramUsername, Synced: false);
        }

        var liveUsername = TelegramUsernameHelper.Normalize(
            await _chatLookup.GetChatUsernameAsync(customer.TelegramUserId, cancellationToken).ConfigureAwait(false));

        // The caller aborted (WebView closed, tap superseded): give the slot back so the next tap is not
        // silently answered from the cache for the next five minutes.
        if (cancellationToken.IsCancellationRequested)
        {
            _refreshCooldown.Release(TenantId, customer.Id);
            return new CustomerTelegramRefreshDto(customer.TelegramUsername, Synced: false);
        }

        // A handle that does not match the Bot API's own username grammar is treated like "no answer": the
        // column is rendered directly as a t.me link, so it must never receive an unvalidated string.
        if (!TelegramUsernameHelper.IsValid(liveUsername))
        {
            return new CustomerTelegramRefreshDto(customer.TelegramUsername, Synced: false);
        }

        if (!string.Equals(liveUsername, customer.TelegramUsername, StringComparison.Ordinal))
        {
            customer.TelegramUsername = liveUsername;
            customer.UpdatedAt = Clock.UtcNow;
            await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }

        return new CustomerTelegramRefreshDto(customer.TelegramUsername, Synced: true);
    }

    /// <summary>A customer's order history, newest first.</summary>
    public async Task<PagedResult<CustomerOrderDto>> ListOrdersAsync(
        Guid customerId,
        int? page,
        int? pageSize,
        CancellationToken cancellationToken = default)
    {
        var exists = await Db.Customers
            .AnyAsync(c => c.Id == customerId, cancellationToken)
            .ConfigureAwait(false);

        if (!exists)
        {
            throw NotFound(customerId);
        }

        var (normalizedPage, normalizedSize) = Paging.Normalize(page, pageSize);

        var query = Db.Orders
            .AsNoTracking()
            .Where(o => o.CustomerId == customerId);

        var total = await query.CountAsync(cancellationToken).ConfigureAwait(false);
        var items = await query
            .OrderByDescending(o => o.PlacedAt)
            .Skip((normalizedPage - 1) * normalizedSize)
            .Take(normalizedSize)
            .Select(o => new CustomerOrderDto(o.Id, o.OrderNumber, o.Status.ToString(), o.TotalAmount, o.Currency, o.Note, o.PlacedAt))
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        return new PagedResult<CustomerOrderDto>(items, total, normalizedPage, normalizedSize);
    }

    public async Task<IReadOnlyList<TagDto>> ListTagsAsync(CancellationToken cancellationToken = default)
    {
        return await Db.Tags
            .AsNoTracking()
            .OrderBy(t => t.Name)
            .Select(t => new TagDto(t.Id, t.Name, t.CreatedAt))
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);
    }

    public async Task<TagDto> CreateTagAsync(
        CreateTagRequest request,
        CancellationToken cancellationToken = default)
    {
        var name = request.Name.Trim();

        var duplicate = await Db.Tags
            .AnyAsync(t => t.Name == name, cancellationToken)
            .ConfigureAwait(false);

        if (duplicate)
        {
            throw new DomainException("tag_exists", $"The tag '{name}' already exists in this shop.");
        }

        var now = Clock.UtcNow;
        var tag = new Tag
        {
            TenantId = TenantId,
            Name = name,
            CreatedAt = now,
            UpdatedAt = now,
        };

        Db.Tags.Add(tag);
        await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        return new TagDto(tag.Id, tag.Name, tag.CreatedAt);
    }

    public async Task DeleteTagAsync(Guid tagId, CancellationToken cancellationToken = default)
    {
        var tag = await Db.Tags
            .FirstOrDefaultAsync(t => t.Id == tagId, cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("tag_not_found", $"Tag '{tagId}' was not found.");

        Db.Tags.Remove(tag);
        await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
    }

    public async Task<CustomerDto> AttachTagAsync(
        Guid customerId,
        AttachTagRequest request,
        CancellationToken cancellationToken = default)
    {
        var customer = await Db.Customers
            .Include(c => c.Tags)
            .ThenInclude(t => t.Tag)
            .FirstOrDefaultAsync(c => c.Id == customerId, cancellationToken)
            .ConfigureAwait(false)
            ?? throw NotFound(customerId);

        var tag = await Db.Tags
            .FirstOrDefaultAsync(t => t.Id == request.TagId, cancellationToken)
            .ConfigureAwait(false)
            ?? throw new NotFoundException("tag_not_found", $"Tag '{request.TagId}' was not found.");

        if (customer.Tags.All(t => t.TagId != tag.Id))
        {
            customer.Tags.Add(new CustomerTag
            {
                TenantId = TenantId,
                CustomerId = customer.Id,
                TagId = tag.Id,
            });

            customer.UpdatedAt = Clock.UtcNow;
            await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }

        return ToDto(customer, await LoadStatsAsync(customer.Id, cancellationToken).ConfigureAwait(false));
    }

    public async Task<CustomerDto> DetachTagAsync(
        Guid customerId,
        Guid tagId,
        CancellationToken cancellationToken = default)
    {
        var customer = await Db.Customers
            .Include(c => c.Tags)
            .ThenInclude(t => t.Tag)
            .FirstOrDefaultAsync(c => c.Id == customerId, cancellationToken)
            .ConfigureAwait(false)
            ?? throw NotFound(customerId);

        var link = customer.Tags.FirstOrDefault(t => t.TagId == tagId);
        if (link is not null)
        {
            customer.Tags.Remove(link);
            customer.UpdatedAt = Clock.UtcNow;
            await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }

        return ToDto(customer, await LoadStatsAsync(customer.Id, cancellationToken).ConfigureAwait(false));
    }

    private static NotFoundException NotFound(Guid id) =>
        new("customer_not_found", $"Customer '{id}' was not found.");

    private static CustomerDto ToDto(Customer c, CustomerStatsDto stats) =>
        new(
            c.Id,
            c.TelegramUserId,
            c.TelegramUsername,
            c.DisplayName,
            c.Phone,
            c.Notes,
            c.Tags
                .Where(t => t.Tag is not null)
                .Select(t => new TagDto(t.Tag!.Id, t.Tag.Name, t.Tag.CreatedAt))
                .OrderBy(t => t.Name)
                .ToList(),
            c.CreatedAt,
            c.UpdatedAt,
            stats);

    /// <summary>Stats of a single customer — the shape every write response reuses.</summary>
    private async Task<CustomerStatsDto> LoadStatsAsync(Guid customerId, CancellationToken cancellationToken)
    {
        var lookup = await LoadStatsForCustomersAsync([customerId], cancellationToken).ConfigureAwait(false);
        return lookup.For(customerId);
    }

    /// <summary>
    /// Loads the stats of every customer in <paramref name="customerIds"/> with exactly one grouped query plus the
    /// shop-currency scalar. Grouping by <c>(CustomerId, Currency)</c> is what makes the per-currency exclusion and
    /// the IRR ⇄ IRT normalisation possible without N+1 reads.
    /// </summary>
    private async Task<CustomerStatsLookup> LoadStatsForCustomersAsync(
        List<Guid> customerIds,
        CancellationToken cancellationToken)
    {
        var shopCurrency = await Db.Tenants
            .AsNoTracking()
            .Where(t => t.Id == TenantId)
            .Select(t => t.Currency)
            .FirstAsync(cancellationToken)
            .ConfigureAwait(false);

        if (customerIds.Count == 0)
        {
            return new CustomerStatsLookup(shopCurrency, new Dictionary<Guid, CustomerStatsDto>());
        }

        var groups = await Db.Orders
            .AsNoTracking()
            .Where(o => customerIds.Contains(o.CustomerId) && o.Status != OrderStatus.Cancelled)
            .GroupBy(o => new { o.CustomerId, o.Currency })
            .Select(g => new
            {
                g.Key.CustomerId,
                g.Key.Currency,
                OrderCount = g.Count(),
                TotalAmount = g.Sum(o => o.TotalAmount),
                LastOrderAt = g.Max(o => (DateTimeOffset?)o.PlacedAt),
            })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var byCustomerId = groups
            .GroupBy(g => g.CustomerId)
            .ToDictionary(
                customerGroup => customerGroup.Key,
                customerGroup => CustomerStatsCalculator.Aggregate(
                    shopCurrency,
                    customerGroup.Select(g => new CustomerStatsCalculator.CurrencyGroup(
                        g.Currency,
                        g.OrderCount,
                        g.TotalAmount,
                        g.LastOrderAt))));

        return new CustomerStatsLookup(shopCurrency, byCustomerId);
    }

    /// <summary>The shop currency plus the stats rows found for this page of customers.</summary>
    private sealed record CustomerStatsLookup(
        string ShopCurrency,
        IReadOnlyDictionary<Guid, CustomerStatsDto> ByCustomerId)
    {
        /// <summary>A customer with no orders: <c>0 / 0 / shopCurrency / null / 0</c> — never <c>null</c>.</summary>
        public CustomerStatsDto For(Guid customerId) =>
            ByCustomerId.TryGetValue(customerId, out var stats)
                ? stats
                : new CustomerStatsDto(0, 0m, ShopCurrency, null, 0);
    }
}
