using System.Data.Common;
using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Npgsql;
using TelegramCrm.Application.Campaigns;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Entities;
using TelegramCrm.Domain.Enums;
using TelegramCrm.Infrastructure.Campaigns;
using TelegramCrm.Infrastructure.Persistence;
using TelegramCrm.IntegrationTests.Support;
using static TelegramCrm.IntegrationTests.Support.V060DigitalTestSupport;

namespace TelegramCrm.IntegrationTests.Api;

/// <summary>
/// v0.6.0 defect F4: the dispatch claim is a lease, so two worker replicas (or one replica overlapping its own ticks
/// after a long send) can never both send the same recipient. These tests prove the claim itself — one send per
/// recipient under concurrent ticks, a stale lease that is reclaimable after a crash, and a 429 that hands the lease
/// back without burning an attempt.
/// </summary>
/// <remarks>
/// Each scenario constructs its own <see cref="CampaignDispatchWorker"/> instances with their own
/// <see cref="CampaignRateLimiter"/>, exactly like two replicas would: a shared limiter would serialise the two ticks
/// and hide the race this suite exists to catch. The hosted timer stays disabled, so every tick is explicit.
/// </remarks>
public sealed class V060CampaignLeaseTests
{
    private const string _leaseMigration = "20261214121500_AddV060CampaignRecipientLease";

    [PostgresFact]
    public async Task ConcurrentTicks_OverOneQueuedCampaign_SendEachRecipientExactlyOnce()
    {
        await using var factory = new CampaignApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 93301);
        await V060CampaignTestSupport.SeedCustomersAsync(
            factory,
            merchant.TenantId,
            (95101, false, false),
            (95102, false, false));

        var campaign = await V060CampaignTestSupport.CreateCampaignAsync(merchant, "lease-93301");

        var (first, _) = CreateWorker(factory);
        var (second, _) = CreateWorker(factory);

        // Hold the first Bot API call open so the two ticks genuinely overlap: the worst case is a slow send, and that
        // is exactly the window in which the second tick used to re-read the same Pending rows.
        using var firstSendStarted = new ManualResetEventSlim(false);
        using var releaseFirstSend = new ManualResetEventSlim(false);
        var sendAttempts = 0;
        var hookTimedOut = false;

        factory.TelegramSender.MessageFailure = _ =>
        {
            if (Interlocked.Increment(ref sendAttempts) == 1)
            {
                firstSendStarted.Set();
                if (!releaseFirstSend.Wait(TimeSpan.FromSeconds(30)))
                {
                    hookTimedOut = true;
                }
            }

            return null;
        };

        var firstTick = Task.Run(() => first.DispatchOnceAsync());
        Assert.True(firstSendStarted.Wait(TimeSpan.FromSeconds(30)), "the first tick never reached the Bot API.");

        // Second replica, same instant: the rows the first tick is holding must be invisible to it.
        var secondTick = Task.Run(() => second.DispatchOnceAsync());
        var sentBySecondTick = await secondTick;
        Assert.Equal(0, sentBySecondTick);

        releaseFirstSend.Set();
        await Task.WhenAll(firstTick, secondTick);

        // Drain whatever the first tick released (it claims one per campaign first, so a slow send can leave a tail).
        await V060CampaignTestSupport.DispatchUntilQuietAsync(first);
        await V060CampaignTestSupport.DispatchUntilQuietAsync(second);

        Assert.False(hookTimedOut, "the first send was never released.");

        // The proof: one send per recipient, not one per tick.
        var messages = factory.TelegramSender.MarkupMessages;
        Assert.Equal(2, messages.Count);
        Assert.Equal(2, messages.Select(message => message.ChatId).Distinct().Count());
        Assert.All(
            messages.GroupBy(message => message.ChatId),
            group => Assert.Single(group));

        var stored = await WithDbAsync(factory, merchant.TenantId, async db => new
        {
            Recipients = await db.MerchantCampaignRecipients
                .IgnoreQueryFilters()
                .Where(r => r.CampaignId == campaign.Id)
                .ToListAsync(),
            Campaign = await db.MerchantCampaigns.IgnoreQueryFilters().SingleAsync(c => c.Id == campaign.Id),
        });

        Assert.All(stored.Recipients, recipient => Assert.Equal(RecipientStatus.Sent, recipient.Status));
        Assert.All(stored.Recipients, recipient => Assert.Null(recipient.ClaimedAtUtc));
        Assert.Equal(2, stored.Campaign.SentCount);
        Assert.Equal(CampaignStatus.Completed, stored.Campaign.Status);
    }

    [PostgresFact]
    public async Task FreshLease_IsRespected_AndAnExpiredLease_IsReclaimedOnce()
    {
        await using var factory = new CampaignApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 93302);
        await V060CampaignTestSupport.SeedCustomersAsync(factory, merchant.TenantId, (95111, false, false));
        var campaign = await V060CampaignTestSupport.CreateCampaignAsync(merchant, "lease-93302");

        var (worker, _) = CreateWorker(factory);

        // A different replica claimed this row moments ago and is still sending it.
        await AgeLeaseAsync(factory, merchant.TenantId, campaign.Id, DateTimeOffset.UtcNow);

        Assert.Equal(0, await worker.DispatchOnceAsync());
        Assert.Empty(factory.TelegramSender.MarkupMessages);

        var held = await LoadRecipientAsync(factory, merchant.TenantId, campaign.Id);
        Assert.Equal(RecipientStatus.Pending, held.Status);
        Assert.NotNull(held.ClaimedAtUtc);

        // That replica crashed. A lease older than the window must not strand the buyer.
        await AgeLeaseAsync(
            factory,
            merchant.TenantId,
            campaign.Id,
            DateTimeOffset.UtcNow - CampaignDispatchWorker.LeaseWindow - TimeSpan.FromSeconds(60));

        Assert.Equal(1, await V060CampaignTestSupport.DispatchUntilQuietAsync(worker));

        var reclaimed = await LoadRecipientAsync(factory, merchant.TenantId, campaign.Id);
        Assert.Equal(RecipientStatus.Sent, reclaimed.Status);
        Assert.NotNull(reclaimed.SentAtUtc);
        Assert.Null(reclaimed.ClaimedAtUtc);
        Assert.Equal(0, reclaimed.AttemptCount);

        // Still exactly one message: the expiry reclaim sent it once, not once per tick.
        Assert.Single(factory.TelegramSender.MarkupMessages);
        Assert.Equal(0, await worker.DispatchOnceAsync());
        Assert.Single(factory.TelegramSender.MarkupMessages);
    }

    [PostgresFact]
    public async Task RateLimitedSend_ReleasesTheLease_AndTheNextTickSendsItExactlyOnce()
    {
        await using var factory = new CampaignApiFactory();
        var merchant = await MerchantTestClient.CreateAsync(factory, 93303);
        await V060CampaignTestSupport.SeedCustomersAsync(factory, merchant.TenantId, (95121, false, false));
        var campaign = await V060CampaignTestSupport.CreateCampaignAsync(merchant, "lease-93303");

        var (worker, limiter) = CreateWorker(factory);
        factory.TelegramSender.MessageFailure = _ => new TelegramRateLimitException(4, "Too Many Requests");

        Assert.Equal(0, await worker.DispatchOnceAsync());

        var released = await LoadRecipientAsync(factory, merchant.TenantId, campaign.Id);

        // The 429 must leave nothing behind: not a status change, not an attempt, and not a lease — otherwise the
        // retry would wait out the whole lease window for a pause Telegram already told us is over.
        Assert.Equal(RecipientStatus.Pending, released.Status);
        Assert.Equal(0, released.AttemptCount);
        Assert.Null(released.ErrorCode);
        Assert.Null(released.ClaimedAtUtc);

        // A second replica must be able to claim it on its very next tick, without waiting for the window.
        var (otherReplica, _) = CreateWorker(factory);
        limiter.Reset();
        factory.TelegramSender.MessageFailure = null;

        Assert.Equal(1, await V060CampaignTestSupport.DispatchUntilQuietAsync(otherReplica));

        var sent = await LoadRecipientAsync(factory, merchant.TenantId, campaign.Id);
        Assert.Equal(RecipientStatus.Sent, sent.Status);
        Assert.Null(sent.ClaimedAtUtc);
        Assert.Single(factory.TelegramSender.MarkupMessages);
    }

    /// <summary>
    /// The lease is the one column this fix adds, so the migration has to be provably reversible on a real database and
    /// the snapshot has to agree with the entity — otherwise the next migration would silently drop the column.
    /// </summary>
    [PostgresFact]
    public async Task LeaseMigration_UpDownUp_AndTheSnapshotAgreesWithTheModel()
    {
        var (connectionString, databaseName) = await CreateThrowawayDatabaseAsync();
        try
        {
            var options = new DbContextOptionsBuilder<CrmDbContext>().UseNpgsql(connectionString).Options;
            await using var db = new CrmDbContext(options, new TenantContext());

            await db.Database.MigrateAsync();
            Assert.Equal("YES", await IsNullableAsync(db));

            var migrations = db.Database.GetMigrations().ToList();
            var position = migrations.IndexOf(_leaseMigration);
            Assert.True(position > 0, $"{_leaseMigration} missing from the migration list.");
            var previous = migrations[position - 1];

            var migrator = db.Database.GetService<IMigrator>();

            await migrator.MigrateAsync(previous);
            Assert.Equal(0, await ColumnCountAsync(db));

            await migrator.MigrateAsync(_leaseMigration);
            Assert.Equal("YES", await IsNullableAsync(db));

            Assert.False(
                db.Database.HasPendingModelChanges(),
                "CrmDbContextModelSnapshot drifted from the entity model — regenerate the snapshot.");
        }
        finally
        {
            await DropDatabaseAsync(databaseName);
        }
    }

    /// <summary>
    /// Builds an independent worker: its own scope (a second DbContext) and its own budget, the way a second API replica
    /// would look. The options are shared so the batch size and the retry ceiling match production.
    /// </summary>
    private static (CampaignDispatchWorker Worker, CampaignRateLimiter Limiter) CreateWorker(
        CampaignApiFactory factory)
    {
        var options = Options.Create(factory.Services.GetRequiredService<IOptions<CampaignOptions>>().Value);

        // Its own budget, but the host's clock: two replicas pace independently, both on the deterministic test clock.
        var limiter = new CampaignRateLimiter(factory.Services.GetRequiredService<TimeProvider>());

        var worker = new CampaignDispatchWorker(
            factory.Services.GetRequiredService<IServiceScopeFactory>(),
            limiter,
            options,
            NullLogger<CampaignDispatchWorker>.Instance);

        return (worker, limiter);
    }

    private static Task<int> AgeLeaseAsync(
        CampaignApiFactory factory,
        Guid tenantId,
        Guid campaignId,
        DateTimeOffset claimedAt) =>
        WithDbAsync(factory, tenantId, db => db.MerchantCampaignRecipients
            .IgnoreQueryFilters()
            .Where(r => r.CampaignId == campaignId)
            .ExecuteUpdateAsync(setters => setters.SetProperty(r => r.ClaimedAtUtc, (DateTimeOffset?)claimedAt)));

    private static Task<MerchantCampaignRecipient> LoadRecipientAsync(
        CampaignApiFactory factory,
        Guid tenantId,
        Guid campaignId) =>
        WithDbAsync(factory, tenantId, db => db.MerchantCampaignRecipients
            .IgnoreQueryFilters()
            .SingleAsync(r => r.CampaignId == campaignId));

    private static Task<int> ColumnCountAsync(CrmDbContext db) =>
        ScalarIntAsync(
            db,
            "SELECT count(*) FROM information_schema.columns " +
            "WHERE table_name = 'MerchantCampaignRecipients' AND column_name = 'ClaimedAtUtc'");

    private static Task<string?> IsNullableAsync(CrmDbContext db) =>
        ScalarStringAsync(
            db,
            "SELECT is_nullable FROM information_schema.columns " +
            "WHERE table_name = 'MerchantCampaignRecipients' AND column_name = 'ClaimedAtUtc'");

    private static async Task<int> ScalarIntAsync(CrmDbContext db, string sql)
    {
        await using var command = db.Database.GetDbConnection().CreateCommand();
        command.CommandText = sql;
        await db.Database.OpenConnectionAsync();
        return Convert.ToInt32(await command.ExecuteScalarAsync(), CultureInfo.InvariantCulture);
    }

    private static async Task<string?> ScalarStringAsync(CrmDbContext db, string sql)
    {
        await using var command = db.Database.GetDbConnection().CreateCommand();
        command.CommandText = sql;
        await db.Database.OpenConnectionAsync();
        var value = await command.ExecuteScalarAsync();
        return value is DBNull or null ? null : Convert.ToString(value, CultureInfo.InvariantCulture);
    }

    private static async Task<(string ConnectionString, string DatabaseName)> CreateThrowawayDatabaseAsync()
    {
        var maintenance = new DbConnectionStringBuilder
        {
            ConnectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable),
        };

        var databaseName = $"crm_v060_lease_{Guid.NewGuid():N}"[..28];

        await using (var connection = new NpgsqlConnection(maintenance.ConnectionString))
        {
            await connection.OpenAsync();
            await using var command = new NpgsqlCommand($"CREATE DATABASE \"{databaseName}\"", connection);
            await command.ExecuteNonQueryAsync();
        }

        maintenance["Database"] = databaseName;
        return (maintenance.ConnectionString!, databaseName);
    }

    private static async Task DropDatabaseAsync(string databaseName)
    {
        var maintenance = new DbConnectionStringBuilder
        {
            ConnectionString = Environment.GetEnvironmentVariable(CrmApiFactory.PostgresConnectionStringVariable),
        };

        await using var connection = new NpgsqlConnection(maintenance.ConnectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand($"DROP DATABASE IF EXISTS \"{databaseName}\" WITH (FORCE)", connection);
        await command.ExecuteNonQueryAsync();
    }
}
