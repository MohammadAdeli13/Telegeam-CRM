using Microsoft.EntityFrameworkCore;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Application.Common;

/// <summary>
/// Tenant-local category tree helpers. Categories form a tree of at most
/// <see cref="MaxDepth"/> levels (root → child → grandchild); every query here runs through the
/// caller's tenant-filtered <see cref="Category"/> set, so a foreign category is simply absent.
/// </summary>
public static class CategoryHierarchy
{
    /// <summary>
    /// Maximum number of levels a category may sit below the root (root = 1). Four levels are
    /// rejected with <c>409 category_depth_exceeded</c>.
    /// </summary>
    internal const int MaxDepth = 3;

    /// <summary>
    /// Loads the whole tenant's <c>(Id, ParentCategoryId)</c> graph in one query. The tree is tiny
    /// per shop and bounded to three levels, so an in-memory walk beats a recursive CTE here.
    /// </summary>
    public static async Task<IReadOnlyDictionary<Guid, Guid?>> LoadGraphAsync(
        IQueryable<Category> categories,
        CancellationToken cancellationToken)
    {
        var rows = await categories
            .AsNoTracking()
            .Select(c => new { c.Id, c.ParentCategoryId })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var graph = new Dictionary<Guid, Guid?>(rows.Count);
        foreach (var row in rows)
        {
            graph[row.Id] = row.ParentCategoryId;
        }

        return graph;
    }

    /// <summary>
    /// Returns <paramref name="rootId"/> plus every descendant id, so filtering the catalogue by a
    /// parent category also returns the products filed under its children.
    /// </summary>
    public static async Task<IReadOnlyList<Guid>> CollectSubtreeIdsAsync(
        IQueryable<Category> categories,
        Guid rootId,
        CancellationToken cancellationToken)
    {
        var graph = await LoadGraphAsync(categories, cancellationToken).ConfigureAwait(false);

        if (!graph.ContainsKey(rootId))
        {
            return [rootId];
        }

        var children = new Dictionary<Guid, List<Guid>>(graph.Count);
        foreach (var (id, parentId) in graph)
        {
            if (parentId is not { } parent)
            {
                continue;
            }

            if (!children.TryGetValue(parent, out var siblings))
            {
                siblings = [];
                children[parent] = siblings;
            }

            siblings.Add(id);
        }

        var collected = new List<Guid> { rootId };
        var queue = new Queue<Guid>();
        queue.Enqueue(rootId);

        while (queue.Count > 0)
        {
            if (!children.TryGetValue(queue.Dequeue(), out var descendants))
            {
                continue;
            }

            foreach (var child in descendants)
            {
                collected.Add(child);
                queue.Enqueue(child);
            }
        }

        return collected;
    }

    /// <summary>
    /// Depth of a category below the root (root = 1), or <c>null</c> when the id is not in the
    /// tenant's graph (a cross-tenant parent is therefore indistinguishable from a missing one).
    /// </summary>
    public static int? DepthOf(IReadOnlyDictionary<Guid, Guid?> graph, Guid categoryId)
    {
        var depth = 1;
        var current = categoryId;

        while (depth <= MaxDepth)
        {
            if (!graph.TryGetValue(current, out var parentId) || parentId is not { } parent)
            {
                return depth;
            }

            current = parent;
            depth++;
        }

        // A chain longer than MaxDepth can only come from data written before the invariant existed.
        return null;
    }

    /// <summary>
    /// Height of the subtree rooted at <paramref name="categoryId"/> relative to that category
    /// (a leaf = 1). Used to prove that a move does not push an existing descendant past the cap.
    /// </summary>
    public static int SubtreeHeight(IReadOnlyDictionary<Guid, Guid?> graph, Guid categoryId)
    {
        var children = new Dictionary<Guid, List<Guid>>(graph.Count);
        foreach (var (id, parentId) in graph)
        {
            if (parentId is not { } parent)
            {
                continue;
            }

            if (!children.TryGetValue(parent, out var siblings))
            {
                siblings = [];
                children[parent] = siblings;
            }

            siblings.Add(id);
        }

        var height = 1;
        var level = new List<Guid> { categoryId };

        while (level.Count > 0)
        {
            var next = new List<Guid>();
            foreach (var id in level)
            {
                if (children.TryGetValue(id, out var descendants))
                {
                    next.AddRange(descendants);
                }
            }

            if (next.Count == 0)
            {
                return height;
            }

            height++;
            level = next;
        }

        return height;
    }
}
