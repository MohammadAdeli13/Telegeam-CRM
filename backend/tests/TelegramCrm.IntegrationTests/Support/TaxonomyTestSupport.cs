using System.Collections.Concurrent;
using Microsoft.Extensions.DependencyInjection;
using TelegramCrm.Infrastructure.Persistence.Seeding;

namespace TelegramCrm.IntegrationTests.Support;

/// <summary>
/// Ensures a <see cref="CrmApiFactory"/>'s freshly-migrated test database carries the locked v4.0.4
/// global taxonomy dataset. The production host seeds only when <c>Database:AutoMigrate=true</c>
/// (Program.cs), but the test harness migrates the database itself and never flips that switch, so
/// the reference rows would otherwise be absent. This drives the real <see cref="IGlobalTaxonomySeeder"/>
/// once per factory (idempotent — a second trip is a single SELECT), exactly the identity the read
/// endpoints and PDP projection consume.
/// </summary>
internal static class TaxonomyTestSupport
{
    private static readonly ConcurrentDictionary<CrmApiFactory, Task> _seedTasks = new();

    internal static Task EnsureSeededAsync(CrmApiFactory factory) =>
        _seedTasks.GetOrAdd(factory, static f => Task.Run(async () =>
        {
            using var scope = f.Services.CreateScope();
            var seeder = scope.ServiceProvider.GetRequiredService<IGlobalTaxonomySeeder>();
            await seeder.SeedAsync().ConfigureAwait(false);
        }));
}
