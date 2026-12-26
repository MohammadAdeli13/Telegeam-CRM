using TelegramCrm.Infrastructure.Persistence.Seeding;

namespace TelegramCrm.IntegrationTests.Support;

internal static class TestLeaves
{
    internal static Guid Id(string slug) => UuidV5.Create(UuidV5.GlobalTaxonomyNamespace, $"category:{slug}");

    internal static readonly Guid Other = Id("other-products");
}
