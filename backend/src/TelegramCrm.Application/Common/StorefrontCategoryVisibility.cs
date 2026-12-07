using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.Application.Common;

/// <summary>
/// One tenant-local eligibility projection shared by catalogue, PDP, cart, checkout and share.
/// Missing ancestors, cycles and chains longer than three levels fail closed.
/// </summary>
public sealed partial class StorefrontCategoryVisibility
{
    public sealed record Node(Guid? ParentCategoryId, bool IsActive);

    private readonly IReadOnlyDictionary<Guid, Node> _graph;
    private readonly ILogger _logger;

    public StorefrontCategoryVisibility(IReadOnlyDictionary<Guid, Node> graph, ILogger logger)
    {
        _graph = graph;
        _logger = logger;
    }

    public static async Task<StorefrontCategoryVisibility> LoadAsync(
        IQueryable<Category> categories,
        Guid tenantId,
        ILogger logger,
        CancellationToken cancellationToken)
    {
        var graph = await categories.AsNoTracking()
            .Where(c => c.TenantId == tenantId)
            .Select(c => new { c.Id, c.ParentCategoryId, c.IsActive })
            .ToDictionaryAsync(c => c.Id, c => new Node(c.ParentCategoryId, c.IsActive), cancellationToken)
            .ConfigureAwait(false);
        return new StorefrontCategoryVisibility(graph, logger);
    }

    public bool IsStorefrontVisible(Guid categoryId)
    {
        var seen = new HashSet<Guid>();
        var current = categoryId;
        for (var depth = 1; depth <= CategoryHierarchy.MaxDepth; depth++)
        {
            if (!seen.Add(current) || !_graph.TryGetValue(current, out var node))
            {
                LogInvalidChain(_logger, categoryId);
                return false;
            }

            if (!node.IsActive)
            {
                return false;
            }

            if (node.ParentCategoryId is not { } parent)
            {
                return true;
            }

            current = parent;
        }

        LogInvalidChain(_logger, categoryId);
        return false;
    }

    /// <summary>SQL-ready category ids; apply before filters, count and pagination.</summary>
    public IReadOnlyList<Guid> VisibleIds(Guid? subtreeRoot = null) =>
        _graph.Keys.Where(id => IsStorefrontVisible(id) &&
            (!subtreeRoot.HasValue || IsInSubtree(id, subtreeRoot.Value))).ToArray();

    private bool IsInSubtree(Guid id, Guid root)
    {
        for (var depth = 1; depth <= CategoryHierarchy.MaxDepth; depth++)
        {
            if (id == root)
            {
                return true;
            }

            if (!_graph.TryGetValue(id, out var node) || node.ParentCategoryId is not { } parent)
            {
                return false;
            }

            id = parent;
        }

        return false;
    }

    [LoggerMessage(EventId = 3100, Level = LogLevel.Warning,
        Message = "Storefront category {CategoryId} has a missing, cyclic or over-depth ancestor chain; hidden.")]
    private static partial void LogInvalidChain(ILogger logger, Guid categoryId);
}
