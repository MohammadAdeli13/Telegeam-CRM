using Microsoft.Extensions.Logging.Abstractions;
using TelegramCrm.Application.Common;

namespace TelegramCrm.UnitTests.Merchant;

public sealed class StorefrontCategoryVisibilityTests
{
    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(2)]
    public void InactiveCategory_SuppressesOnlyItsSubtree_AndReactivationRestores(int inactiveLevel)
    {
        var ids = new[] { Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid() };
        var sibling = Guid.NewGuid();
        var graph = new Dictionary<Guid, StorefrontCategoryVisibility.Node>
        {
            [ids[0]] = new(null, true),
            [ids[1]] = new(ids[0], true),
            [ids[2]] = new(ids[1], true),
            [sibling] = new(null, true),
        };
        var visibility = new StorefrontCategoryVisibility(graph, NullLogger.Instance);
        Assert.Equal(4, visibility.VisibleIds().Count);
        graph[ids[inactiveLevel]] = graph[ids[inactiveLevel]] with { IsActive = false };
        for (var i = 0; i < ids.Length; i++)
        {
            Assert.Equal(i < inactiveLevel, visibility.IsStorefrontVisible(ids[i]));
        }
        Assert.True(visibility.IsStorefrontVisible(sibling));
        Assert.Empty(visibility.VisibleIds(ids[inactiveLevel]));
        graph[ids[inactiveLevel]] = graph[ids[inactiveLevel]] with { IsActive = true };
        Assert.Equal(ids.Order(), visibility.VisibleIds(ids[0]).Order());
    }

    [Theory]
    [InlineData("cycle")]
    [InlineData("depth")]
    [InlineData("missing")]
    public void CorruptChain_FailsClosed(string corruption)
    {
        var ids = Enumerable.Range(0, 4).Select(_ => Guid.NewGuid()).ToArray();
        var graph = new Dictionary<Guid, StorefrontCategoryVisibility.Node>
        {
            [ids[0]] = new(null, true),
            [ids[1]] = new(ids[0], true),
            [ids[2]] = new(ids[1], true),
            [ids[3]] = new(ids[2], true),
        };
        if (corruption == "cycle")
        {
            graph[ids[0]] = new(ids[2], true);
        }
        else if (corruption == "missing")
        {
            graph.Remove(ids[0]);
        }
        var visibility = new StorefrontCategoryVisibility(graph, NullLogger.Instance);
        Assert.False(visibility.IsStorefrontVisible(ids[3]));
        Assert.False(visibility.IsStorefrontVisible(Guid.NewGuid()));
        Assert.Empty(visibility.VisibleIds(Guid.NewGuid()));
    }
}
