using System.Data.Common;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Common;
using TelegramCrm.Infrastructure.Persistence;

namespace TelegramCrm.IntegrationTests.Support;

/// <summary>
/// Boots the real API host with the persistence layer swapped for a test database.
/// </summary>
public class CrmApiFactory : WebApplicationFactory<Program>
{
    public const string PostgresConnectionStringVariable = "TEST_POSTGRES_CONNECTION_STRING";

    public const string WebhookSecret = "test-webhook-secret-value-12345";

    private readonly string _databaseName = $"crm-tests-{Guid.NewGuid()}";
    private readonly string _postgresDatabaseName = $"crm_test_{Guid.NewGuid():N}";
    private readonly string? _postgresConnectionString;
    private readonly IReadOnlyDictionary<string, string?>? _extraConfiguration;

    public CrmApiFactory()
        : this(extraConfiguration: null)
    {
    }

    /// <summary>
    /// Boots the host with additional configuration, e.g.
    /// <c>AppAccess:EnforceTelegramMiniAppOnly = true</c> for the Mini App gate tests.
    /// Internal so xUnit still sees exactly one public constructor for class fixtures.
    /// </summary>
    internal CrmApiFactory(IReadOnlyDictionary<string, string?>? extraConfiguration)
    {
        _postgresConnectionString = Environment.GetEnvironmentVariable(PostgresConnectionStringVariable);
        _extraConfiguration = extraConfiguration;
    }

    public bool UsesPostgres => !string.IsNullOrWhiteSpace(_postgresConnectionString);

    internal string PostgresConnectionStringForTests => BuildTestDatabaseConnectionString();

    public FakeTelegramBotSender TelegramSender { get; } = new();

    public FakeTelegramPreparedMessageSender PreparedMessageSender { get; } = new();

    public FakeTelegramChatLookup ChatLookup { get; } = new();

    public FakeTelegramMediaFetcher MediaFetcher { get; } = new();

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Development");

        builder.ConfigureAppConfiguration((_, config) =>
        {
            var settings = new Dictionary<string, string?>(StringComparer.Ordinal)
            {
                ["Jwt:Issuer"] = "telegram-crm-tests",
                ["Jwt:Audience"] = "telegram-crm-tests-web",
                ["Jwt:Secret"] = "test-signing-key-at-least-32-bytes-long-0123456789",
                ["Auth:InitDataMaxAgeSeconds"] = "86400",
                ["Auth:JwtLifetimeMinutes"] = "60",
                ["Auth:AllowDevBypass"] = "false",
                ["TELEGRAM_BOT_TOKEN"] = InitDataBuilder.BotToken,
                ["TELEGRAM_WEBHOOK_SECRET"] = WebhookSecret,
                ["Telegram:MiniAppBaseUrl"] = "https://miniapp.test.local",
                ["Telegram:EnableOutboxWorker"] = "false",
                ["ChannelIngestion:EnableSweeperWorker"] = "false",
                ["Orders:EnableExpiryWorker"] = "false",

                // A live tick claims recipients and sends them a few hundred milliseconds after a campaign is created, so a
                // test that asserts on Pending/Cancelled counts is racing this worker: it saw three recipients already Sent
                // and a cancel that matched no row. Every test that wants dispatch drives DispatchOnceAsync itself.
                ["Campaigns:EnableDispatchWorker"] = "false",
                ["FileStorage:RootPath"] = Path.Combine(Path.GetTempPath(), "crm-test-storage"),
                ["FileStorage:PublicBaseUrl"] = "/files",
            };

            if (_extraConfiguration is not null)
            {
                foreach (var (key, value) in _extraConfiguration)
                {
                    settings[key] = value;
                }
            }

            config.AddInMemoryCollection(settings);
        });

        builder.ConfigureServices(services =>
        {
            var descriptorsToRemove = services
                .Where(d =>
                    d.ServiceType == typeof(CrmDbContext) ||
                    d.ServiceType == typeof(IAppDbContext) ||
                    d.ServiceType == typeof(DbContextOptions<CrmDbContext>) ||
                    d.ServiceType == typeof(ITelegramBotSender) ||
                    d.ServiceType == typeof(ITelegramPreparedMessageSender) ||
                    d.ServiceType == typeof(ITelegramChatLookup) ||
                    d.ServiceType == typeof(ITelegramMediaFetcher))
                .ToList();

            foreach (var descriptor in descriptorsToRemove)
            {
                services.Remove(descriptor);
            }

            services.AddSingleton<ITelegramBotSender>(TelegramSender);
            services.AddSingleton<ITelegramPreparedMessageSender>(PreparedMessageSender);
            services.AddSingleton<ITelegramChatLookup>(ChatLookup);
            services.AddSingleton<ITelegramMediaFetcher>(MediaFetcher);

            services.AddScoped(sp =>
            {
                var tenantContext = sp.GetRequiredService<ITenantContext>();
                var optionsBuilder = new DbContextOptionsBuilder<CrmDbContext>();

                if (UsesPostgres)
                {
                    optionsBuilder.UseNpgsql(BuildTestDatabaseConnectionString());
                }
                else
                {
                    optionsBuilder.UseInMemoryDatabase(_databaseName);
                }

                optionsBuilder.AddInterceptors(new TenantGuardInterceptor(tenantContext));

                return new CrmDbContext(optionsBuilder.Options, tenantContext);
            });

            services.AddScoped<IAppDbContext>(sp => sp.GetRequiredService<CrmDbContext>());
        });
    }

    protected override IHost CreateHost(IHostBuilder builder)
    {
        var host = base.CreateHost(builder);
        EnsureDatabaseReady(host.Services);
        return host;
    }

    public async Task ResetAsync()
    {
        using var scope = Services.CreateScope();
        var context = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        if (UsesPostgres)
        {
            await context.Database
                .ExecuteSqlAsync($"DROP SCHEMA IF EXISTS public CASCADE")
                .ConfigureAwait(false);
            await context.Database
                .ExecuteSqlAsync($"CREATE SCHEMA public")
                .ConfigureAwait(false);
            await context.Database.MigrateAsync().ConfigureAwait(false);
        }
        else
        {
            await context.Database.EnsureDeletedAsync().ConfigureAwait(false);
            await context.Database.EnsureCreatedAsync().ConfigureAwait(false);
        }
    }

    private void EnsureDatabaseReady(IServiceProvider services)
    {
        if (UsesPostgres)
        {
            CreateDatabaseIfMissing();
        }

        using var scope = services.CreateScope();
        var context = scope.ServiceProvider.GetRequiredService<CrmDbContext>();

        if (UsesPostgres)
        {
            context.Database.Migrate();
        }
        else
        {
            context.Database.EnsureCreated();
        }
    }

    private void CreateDatabaseIfMissing()
    {
        var maintenance = new DbConnectionStringBuilder
        {
            ConnectionString = _postgresConnectionString!,
        };
        maintenance["Database"] = "postgres";

        using var connection = new Npgsql.NpgsqlConnection(maintenance.ConnectionString);
        connection.Open();

        using var command = connection.CreateCommand();
        command.CommandText = $"CREATE DATABASE \"{_postgresDatabaseName}\"";
        command.ExecuteNonQuery();
    }

    private string BuildTestDatabaseConnectionString()
    {
        var builder = new DbConnectionStringBuilder
        {
            ConnectionString = _postgresConnectionString!,
        };

        builder["Database"] = _postgresDatabaseName;
        return builder.ConnectionString;
    }
}
