using Microsoft.EntityFrameworkCore;
using TelegramCrm.Application.Common;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Application.Merchant;

/// <summary>
/// Category CRUD for the merchant back-office (contract v1.2 §4.3). Every query runs
/// through the global tenant filter, so another tenant's category is simply not found
/// (404, never 403 — §6.4).
/// </summary>
/// <remarks>
/// Categories form a tenant-local tree of at most <see cref="CategoryHierarchy.MaxDepth"/> levels.
/// A parent is resolved inside the caller's tenant, a self-reference and a descendant move are both
/// conflicts, and a category that still has children cannot be deleted.
/// </remarks>
public sealed class CategoryService : MerchantServiceBase
{
    public CategoryService(IAppDbContext db, ITenantContext tenantContext, IClock clock)
        : base(db, tenantContext, clock)
    {
    }

    public async Task<PagedResult<CategoryDto>> ListAsync(
        int? page,
        int? pageSize,
        bool? isActive,
        CancellationToken cancellationToken = default)
    {
        var (normalizedPage, normalizedSize) = Paging.Normalize(page, pageSize);

        var query = Db.Categories.AsNoTracking();
        if (isActive.HasValue)
        {
            query = query.Where(c => c.IsActive == isActive.Value);
        }

        var total = await query.CountAsync(cancellationToken).ConfigureAwait(false);
        var hierarchy = await Db.Categories.AsNoTracking().ToListAsync(cancellationToken).ConfigureAwait(false);
        var items = await query
            .OrderBy(c => c.SortOrder)
            .ThenBy(c => c.Name)
            .Skip((normalizedPage - 1) * normalizedSize)
            .Take(normalizedSize)
            .ToListAsync(cancellationToken).ConfigureAwait(false);

        return new PagedResult<CategoryDto>(items.Select(c => ToDto(c, hierarchy)).ToList(), total, normalizedPage, normalizedSize);
    }

    public async Task<CategoryDto> GetAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var category = await Db.Categories
            .AsNoTracking()
            .FirstOrDefaultAsync(c => c.Id == id, cancellationToken)
            .ConfigureAwait(false)
            ?? throw NotFound(id);

        var hierarchy = await Db.Categories.AsNoTracking().ToListAsync(cancellationToken).ConfigureAwait(false);
        return ToDto(category, hierarchy);
    }

    public async Task<CategoryDto> CreateAsync(
        CreateCategoryRequest request,
        CancellationToken cancellationToken = default)
    {
        var templateJson = CategorySpecificationTemplate.Serialize(request.SpecificationTemplate);
        var slug = request.Slug.Trim().ToLowerInvariant();
        await EnsureSlugIsFreeAsync(slug, excludingId: null, cancellationToken).ConfigureAwait(false);

        // A brand-new category has nothing below it, so only the ancestor chain matters here.
        var graph = request.ParentCategoryId.HasValue
            ? await CategoryHierarchy.LoadGraphAsync(Db.Categories, cancellationToken).ConfigureAwait(false)
            : null;

        var parentCategoryId = graph is null
            ? (Guid?)null
            : await EnsureParentIsUsableAsync(graph, request.ParentCategoryId!.Value, categoryId: null, cancellationToken)
                .ConfigureAwait(false);

        var now = Clock.UtcNow;
        var category = new Category
        {
            TenantId = TenantId,
            Name = request.Name.Trim(),
            NameEn = request.NameEn?.Trim(),
            Slug = slug,
            SortOrder = request.SortOrder ?? 0,
            IsActive = request.IsActive ?? true,
            ParentCategoryId = parentCategoryId,
            SpecificationTemplateJson = templateJson,
            CreatedAt = now,
            UpdatedAt = now,
        };

        Db.Categories.Add(category);
        await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        var hierarchy = await Db.Categories.AsNoTracking().ToListAsync(cancellationToken).ConfigureAwait(false);
        return ToDto(category, hierarchy);
    }

    public async Task<CategoryDto> UpdateAsync(
        Guid id,
        UpdateCategoryRequest request,
        CancellationToken cancellationToken = default)
    {
        var category = await Db.Categories
            .FirstOrDefaultAsync(c => c.Id == id, cancellationToken)
            .ConfigureAwait(false)
            ?? throw NotFound(id);

        var templateJson = request.SpecificationTemplate is null
            ? category.SpecificationTemplateJson
            : CategorySpecificationTemplate.Serialize(request.SpecificationTemplate);

        if (request.Slug is not null)
        {
            var slug = request.Slug.Trim().ToLowerInvariant();
            if (!string.Equals(slug, category.Slug, StringComparison.Ordinal))
            {
                await EnsureSlugIsFreeAsync(slug, id, cancellationToken).ConfigureAwait(false);
                category.Slug = slug;
            }
        }

        // Validate the move before mutating anything: the request either re-parents (and the whole
        // subtree must still fit) or explicitly detaches the category to the root.
        if (request.ClearParentCategory == true)
        {
            category.ParentCategoryId = null;
        }
        else if (request.ParentCategoryId.HasValue)
        {
            var graph = await CategoryHierarchy.LoadGraphAsync(Db.Categories, cancellationToken).ConfigureAwait(false);

            category.ParentCategoryId = await EnsureParentIsUsableAsync(
                    graph,
                    request.ParentCategoryId.Value,
                    id,
                    cancellationToken)
                .ConfigureAwait(false);
        }

        if (request.Name is not null)
        {
            category.Name = request.Name.Trim();
        }

        if (request.NameEn is not null)
        {
            category.NameEn = request.NameEn.Trim();
        }

        if (request.SortOrder.HasValue)
        {
            category.SortOrder = request.SortOrder.Value;
        }

        if (request.IsActive.HasValue)
        {
            category.IsActive = request.IsActive.Value;
        }

        category.SpecificationTemplateJson = templateJson;
        category.UpdatedAt = Clock.UtcNow;
        await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);

        var hierarchy = await Db.Categories.AsNoTracking().ToListAsync(cancellationToken).ConfigureAwait(false);
        return ToDto(category, hierarchy);
    }

    public async Task DeleteAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var category = await Db.Categories
            .FirstOrDefaultAsync(c => c.Id == id, cancellationToken)
            .ConfigureAwait(false)
            ?? throw NotFound(id);

        // The self-reference is ON DELETE RESTRICT: a parent must be emptied before it can go.
        var hasChildren = await Db.Categories
            .AnyAsync(c => c.ParentCategoryId == id, cancellationToken)
            .ConfigureAwait(false);

        if (hasChildren)
        {
            throw new DomainException(
                "category_has_children",
                "The category still has child categories; move or delete them first.");
        }

        // Products reference the category with ON DELETE RESTRICT: deleting a category that
        // still has products would orphan them, so it is a business-rule conflict.
        var hasProducts = await Db.Products
            .AnyAsync(p => p.CategoryId == id, cancellationToken)
            .ConfigureAwait(false);

        if (hasProducts)
        {
            throw new DomainException(
                "category_in_use",
                "The category still has products; move or delete them first.");
        }

        Db.Categories.Remove(category);
        await Db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// Resolves and validates <paramref name="parentCategoryId"/> against the tenant's own category
    /// graph. Returns the parent id to store.
    /// </summary>
    /// <remarks>
    /// The parent is read through the tenant filter, so another shop's category is a 404
    /// <c>category_not_found</c> — never a 403. Moving a category under itself or under one of its
    /// own descendants is a 409 <c>category_parent_invalid</c> / <c>category_cycle_detected</c>, and
    /// a placement that would exceed <see cref="CategoryHierarchy.MaxDepth"/> levels (for the moved
    /// category or for any existing descendant) is a 409 <c>category_depth_exceeded</c>.
    /// </remarks>
    private static Task<Guid> EnsureParentIsUsableAsync(
        IReadOnlyDictionary<Guid, Guid?> graph,
        Guid parentCategoryId,
        Guid? categoryId,
        CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();

        if (!graph.ContainsKey(parentCategoryId))
        {
            throw new NotFoundException(
                "category_not_found",
                $"Category '{parentCategoryId}' was not found.");
        }

        if (categoryId is { } id && parentCategoryId == id)
        {
            throw new DomainException(
                "category_parent_invalid",
                "A category cannot be its own parent.");
        }

        // Walking up from the proposed parent must never reach the category being moved.
        var cursor = graph[parentCategoryId];
        var guard = 0;
        while (cursor is { } current && guard <= CategoryHierarchy.MaxDepth)
        {
            if (categoryId is { } moved && current == moved)
            {
                throw new DomainException(
                    "category_cycle_detected",
                    "A category cannot be moved under one of its own descendants.");
            }

            cursor = graph.TryGetValue(current, out var next) ? next : null;
            guard++;
        }

        var parentDepth = CategoryHierarchy.DepthOf(graph, parentCategoryId);
        if (parentDepth is null)
        {
            throw new DomainException(
                "category_depth_exceeded",
                $"Categories cannot be nested deeper than {CategoryHierarchy.MaxDepth} levels.");
        }

        var newDepth = parentDepth.Value + 1;
        if (newDepth > CategoryHierarchy.MaxDepth)
        {
            throw new DomainException(
                "category_depth_exceeded",
                $"Categories cannot be nested deeper than {CategoryHierarchy.MaxDepth} levels.");
        }

        // A move drags the whole subtree along: no existing descendant may end up too deep either.
        if (categoryId is { } moving &&
            newDepth + CategoryHierarchy.SubtreeHeight(graph, moving) - 1 > CategoryHierarchy.MaxDepth)
        {
            throw new DomainException(
                "category_depth_exceeded",
                $"Moving this category would push one of its subcategories past {CategoryHierarchy.MaxDepth} levels.");
        }

        return Task.FromResult(parentCategoryId);
    }

    private async Task EnsureSlugIsFreeAsync(string slug, Guid? excludingId, CancellationToken cancellationToken)
    {
        var taken = await Db.Categories
            .AnyAsync(c => c.Slug == slug && (excludingId == null || c.Id != excludingId), cancellationToken)
            .ConfigureAwait(false);

        if (taken)
        {
            throw new DomainException("slug_taken", $"The category slug '{slug}' is already in use.");
        }
    }

    private static NotFoundException NotFound(Guid id) =>
        new("category_not_found", $"Category '{id}' was not found.");

    private static CategoryDto ToDto(Category c, IReadOnlyList<Category> categories)
    {
        var own = CategorySpecificationTemplate.Deserialize(c.SpecificationTemplateJson);
        var byId = categories.ToDictionary(x => x.Id);
        var chain = new List<IReadOnlyList<CategorySpecificationDefinitionDto>> { own };
        var visited = new HashSet<Guid> { c.Id };
        var parentId = c.ParentCategoryId;
        for (var hops = 0; parentId.HasValue && hops < 8; hops++)
        {
            if (!visited.Add(parentId.Value) || !byId.TryGetValue(parentId.Value, out var parent))
            {
                break;
            }

            chain.Add(CategorySpecificationTemplate.Deserialize(parent.SpecificationTemplateJson));
            parentId = parent.ParentCategoryId;
        }
        chain.Reverse();
        var effective = CategorySpecificationTemplate.Merge(chain);
        return new CategoryDto(c.Id, c.Name, c.NameEn, c.Slug, c.SortOrder, c.IsActive, c.CreatedAt, c.UpdatedAt,
            c.ParentCategoryId, own, effective);
    }
}
