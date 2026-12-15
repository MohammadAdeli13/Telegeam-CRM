using Npgsql;

namespace TelegramCrm.IntegrationTests.Support;

/// <summary>
/// Guards the harness itself. Every <see cref="CrmApiFactory"/> creates a throwaway <c>crm_test_*</c> database, and
/// nothing used to drop them: two full suite runs took the shared instance from 12 to 244 databases, exhausted
/// <c>max_connections</c>, and made the tail of the run fail wholesale (each class still passed in isolation).
/// The drops live in <see cref="CrmApiFactory"/>; these tests are the tripwire against re-introducing the leak.
/// </summary>
public sealed class CrmApiFactoryLifetimeTests
{
    private static readonly TimeSpan _dropTimeout = TimeSpan.FromSeconds(5);

    [PostgresFact]
    public async Task Dispose_DropsTheFactoryDatabase_AndReturnsTheInstanceToItsBaseline()
    {
        var connectionString = RequireConnectionString();
        var baseline = await CountDatabasesAsync(connectionString);

        string databaseName;
        using (var factory = new CrmApiFactory())
        {
            using var client = factory.CreateClient();
            databaseName = TestDatabaseNameOf(factory);

            // Sanity check on the harness contract: the factory really did create its own database.
            Assert.Equal(baseline + 1, await CountDatabasesAsync(connectionString));
        }

        await PollUntilDroppedAsync(connectionString, databaseName);

        Assert.False(
            await DatabaseExistsAsync(connectionString, databaseName),
            $"CrmApiFactory.Dispose left \"{databaseName}\" behind");
        Assert.Equal(baseline, await CountDatabasesAsync(connectionString));
    }

    [PostgresFact]
    public async Task DisposeAsync_DropsTheFactoryDatabase_AndReturnsTheInstanceToItsBaseline()
    {
        var connectionString = RequireConnectionString();
        var baseline = await CountDatabasesAsync(connectionString);

        string databaseName;
        await using (var factory = new CrmApiFactory())
        {
            using var client = factory.CreateClient();
            databaseName = TestDatabaseNameOf(factory);

            Assert.Equal(baseline + 1, await CountDatabasesAsync(connectionString));
        }

        await PollUntilDroppedAsync(connectionString, databaseName);

        Assert.False(
            await DatabaseExistsAsync(connectionString, databaseName),
            $"CrmApiFactory.DisposeAsync left \"{databaseName}\" behind");
        Assert.Equal(baseline, await CountDatabasesAsync(connectionString));
    }

    private static string RequireConnectionString()
    {
        var connectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable);
        Assert.False(string.IsNullOrWhiteSpace(connectionString));
        return connectionString!;
    }

    /// <summary>
    /// The factory's database name, read off its own connection string — the field is private on purpose.
    /// </summary>
    private static string TestDatabaseNameOf(CrmApiFactory factory)
    {
        var databaseName = new NpgsqlConnectionStringBuilder(factory.PostgresConnectionStringForTests).Database;
        Assert.False(string.IsNullOrEmpty(databaseName));
        Assert.True(
            databaseName!.StartsWith("crm_test_", StringComparison.Ordinal),
            $"unexpected test database name \"{databaseName}\"");
        return databaseName;
    }

    /// <summary>
    /// The drop happens during disposal; in practice it is already done, but a server that has to terminate a
    /// connection first can take a moment. Keep it bounded rather than asserting on the first read.
    /// </summary>
    private static async Task PollUntilDroppedAsync(string connectionString, string databaseName)
    {
        var deadline = DateTime.UtcNow.Add(_dropTimeout);

        while (DateTime.UtcNow < deadline)
        {
            if (!await DatabaseExistsAsync(connectionString, databaseName))
            {
                return;
            }

            await Task.Delay(100);
        }
    }

    private static async Task<long> CountDatabasesAsync(string connectionString)
    {
        await using var connection = new NpgsqlConnection(WithMaintenanceDatabase(connectionString));
        await connection.OpenAsync();

        await using var command = connection.CreateCommand();
        command.CommandText = "SELECT count(*) FROM pg_database";
        return (long)(await command.ExecuteScalarAsync())!;
    }

    private static async Task<bool> DatabaseExistsAsync(string connectionString, string databaseName)
    {
        await using var connection = new NpgsqlConnection(WithMaintenanceDatabase(connectionString));
        await connection.OpenAsync();

        await using var command = connection.CreateCommand();
        command.CommandText = "SELECT count(*) FROM pg_database WHERE datname = @database";
        command.Parameters.AddWithValue("database", databaseName);
        return (long)(await command.ExecuteScalarAsync())! > 0;
    }

    private static string WithMaintenanceDatabase(string connectionString) =>
        new NpgsqlConnectionStringBuilder(connectionString) { Database = "postgres" }.ConnectionString;
}
