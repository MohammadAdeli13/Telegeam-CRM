using Microsoft.EntityFrameworkCore;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Application.Common;

/// <summary>
/// Global taxonomy tree helpers (v0.11.0 §4): the taxonomy is a shared, non-tenant graph, so these
/// queries run on the unfiltered <see cref="GlobalCategory"/> set. The tree is bounded (root → depth 3
/// plus the depth-1 <c>other-products</c> leaf), so an in-memory walk beats a recursive CTE.
/// </summary>
public static class GlobalCategoryHierarchy
{
    /// <summary>
    /// Returns <paramref name="rootId"/> plus every descendant id, so filtering or discounting by a
    /// taxonomy node (root or group) also covers the leaves below it.
    /// </summary>
    public static async Task<IReadOnlyList<Guid>> SubtreeIdsAsync(
        IQueryable<GlobalCategory> categories,
        Guid rootId,
        CancellationToken cancellationToken = default)
    {
        var rows = await categories
            .AsNoTracking()
            .Select(c => new { c.Id, c.ParentId })
            .ToListAsync(cancellationToken)
            .ConfigureAwait(false);

        var children = new Dictionary<Guid, List<Guid>>(rows.Count);
        var known = false;
        foreach (var row in rows)
        {
            if (row.Id == rootId)
            {
                known = true;
            }

            if (row.ParentId is not { } parentId)
            {
                continue;
            }

            if (!children.TryGetValue(parentId, out var siblings))
            {
                siblings = [];
                children[parentId] = siblings;
            }

            siblings.Add(row.Id);
        }

        if (!known)
        {
            return [rootId];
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
}
