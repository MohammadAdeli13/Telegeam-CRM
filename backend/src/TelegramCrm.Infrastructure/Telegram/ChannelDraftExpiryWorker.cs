using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Telegram;

namespace TelegramCrm.Infrastructure.Telegram;

/// <summary>
/// Periodic driver for <see cref="ChannelDraftExpiryProcessor"/> (v0.4.0-contract §4.3).
/// </summary>
/// <remarks>
/// Enabled by <c>ChannelIngestion:EnableSweeperWorker</c> (default <c>true</c>) and disabled by the test host
/// so tests can invoke the processor deterministically. Failures are logged and the loop continues — a sweep
/// must never take the process down.
/// </remarks>
public sealed partial class ChannelDraftExpiryWorker : BackgroundService
{
    /// <summary>How often the sweeper runs.</summary>
    public static readonly TimeSpan Interval = TimeSpan.FromMinutes(10);

    private readonly IServiceScopeFactory _scopeFactory;
    private readonly IConfiguration _configuration;
    private readonly ILogger<ChannelDraftExpiryWorker> _logger;

    public ChannelDraftExpiryWorker(
        IServiceScopeFactory scopeFactory,
        IConfiguration configuration,
        ILogger<ChannelDraftExpiryWorker> logger)
    {
        _scopeFactory = scopeFactory;
        _configuration = configuration;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!_configuration.GetValue("ChannelIngestion:EnableSweeperWorker", defaultValue: true))
        {
            LogDisabled();
            return;
        }

        using var timer = new PeriodicTimer(Interval);
        do
        {
            try
            {
                using var scope = _scopeFactory.CreateScope();
                var processor = scope.ServiceProvider.GetRequiredService<ChannelDraftExpiryProcessor>();
                await processor.ProcessBatchAsync(stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
#pragma warning disable CA1031
            catch (Exception exception)
#pragma warning restore CA1031
            {
                LogSweepFailed(exception);
            }
        }
        while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false));
    }

    [LoggerMessage(
        EventId = 2404,
        Level = LogLevel.Information,
        Message = "Channel draft expiry worker is disabled by configuration.")]
    private partial void LogDisabled();

    [LoggerMessage(
        EventId = 2405,
        Level = LogLevel.Error,
        Message = "Channel draft expiry sweep failed; the loop will retry on the next tick.")]
    private partial void LogSweepFailed(Exception exception);
}
