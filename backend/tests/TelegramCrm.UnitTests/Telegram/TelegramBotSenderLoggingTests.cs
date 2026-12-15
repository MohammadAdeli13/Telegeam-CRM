using System.Net;
using System.Reflection;
using System.Text;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Http;
using Microsoft.Extensions.Logging;
using Telegram.Bot;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure;
using TelegramCrm.Infrastructure.Telegram;

namespace TelegramCrm.UnitTests.Telegram;

/// <summary>Guards the production DI registration against factory logging of token-bearing Bot API URLs.</summary>
public sealed class TelegramBotSenderLoggingTests
{
    private const string _token = "123456:dummy-di-transport-token";

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public async Task ProductionRegistration_UsesSdkOwnedTransport_AndDoesNotLogUpstreamSecrets(bool networkFailure, bool followupFailure)
    {
        var recorder = new RecordingLoggerProvider();
        var filter = new FactoryProbe();
        using var provider = BuildProvider(recorder, filter);
        var sender = Assert.IsType<TelegramBotSender>(provider.GetRequiredService<ITelegramBotSender>());
        var client = GetTransport(sender);

        // Inspect before substituting anything: the actual SDK-owned transport has no factory handlers.
        var handlerField = typeof(HttpMessageInvoker).GetField("_handler", BindingFlags.Instance | BindingFlags.NonPublic)!;
        var originalHandler = Assert.IsAssignableFrom<HttpMessageHandler>(handlerField.GetValue(client));
        Assert.IsNotAssignableFrom<DelegatingHandler>(originalHandler);
        Assert.Equal(0, filter.BuildCount);

        using var stub = new FailureHandler(networkFailure, followupFailure);
        // Test-only seam in the SDK-owned HttpClient; production construction is not replaced.
        handlerField.SetValue(client, stub);
        originalHandler.Dispose();
        using var photo = new MemoryStream([1, 2, 3]);
        IReadOnlyList<ChannelPhoto> photos = followupFailure ? [new("one.png", photo)] : [];
        using (client)
        {
            var error = await Assert.ThrowsAsync<DomainException>(() =>
                sender.SendChannelPostAsync("@channel", "caption", followupFailure ? "overflow" : string.Empty, photos));

            Assert.Equal(followupFailure ? "channel_partial_send_failed" : "channel_send_failed", error.Code);
            Assert.Null(error.InnerException);
            Assert.DoesNotContain(_token, error.ToString(), StringComparison.Ordinal);
            Assert.DoesNotContain("api.telegram.org", error.ToString(), StringComparison.Ordinal);
        }

        Assert.Equal(followupFailure ? 2 : 1, stub.RequestCount);
        Assert.Contains($"bot{_token}", stub.LastUri!, StringComparison.Ordinal);
        Assert.Equal(0, filter.BuildCount);
        Assert.DoesNotContain(recorder.Messages, message =>
            message.Contains(_token, StringComparison.Ordinal) ||
            message.Contains("api.telegram.org", StringComparison.Ordinal) ||
            message.Contains("sendMessage", StringComparison.Ordinal));
    }

    [Fact]
    public async Task PreFixRegistration_TraversesFactoryHandlers_AndTheRecorderDetectsTheLeak()
    {
        var recorder = new RecordingLoggerProvider();
        var filter = new FactoryProbe();
        using var provider = BuildProvider(recorder, filter, preFixRegistration: true);
        var sender = provider.GetRequiredService<ITelegramBotSender>();

        await Assert.ThrowsAsync<DomainException>(() =>
            sender.SendChannelPostAsync("@channel", "caption", string.Empty, []));

        Assert.Equal(1, filter.BuildCount);
        Assert.Contains(recorder.Messages, message => message.Contains(_token, StringComparison.Ordinal));
        Assert.Contains(recorder.Messages, message => message.Contains("api.telegram.org", StringComparison.Ordinal));
    }

    private static HttpClient GetTransport(TelegramBotSender sender)
    {
        var lazy = Assert.IsType<Lazy<TelegramBotClient>>(typeof(TelegramBotSender)
            .GetField("_client", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(sender));
        // Reflection is deliberately confined to this regression: no production test-transport hook.
        return Assert.IsType<HttpClient>(typeof(TelegramBotClient)
            .GetFields(BindingFlags.Instance | BindingFlags.NonPublic)
            .Single(field => field.FieldType == typeof(HttpClient)).GetValue(lazy.Value));
    }

    private static ServiceProvider BuildProvider(RecordingLoggerProvider recorder, FactoryProbe filter, bool preFixRegistration = false)
    {
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["TELEGRAM_BOT_TOKEN"] = _token,
        }).Build();
        var services = new ServiceCollection();
        services.AddSingleton<IConfiguration>(configuration);
        services.AddLogging(builder => builder.SetMinimumLevel(LogLevel.Trace).AddProvider(recorder));
        services.AddSingleton<IHttpMessageHandlerBuilderFilter>(filter);
        services.AddInfrastructure(configuration);
        if (preFixRegistration)
        {
            // Mutation control: the original DI shape resolves the optional factory-created HttpClient.
            services.AddSingleton<ITelegramBotSender, TelegramBotSender>();
        }
        return services.BuildServiceProvider();
    }

    private sealed class FactoryProbe : IHttpMessageHandlerBuilderFilter
    {
        public int BuildCount { get; private set; }

        public Action<HttpMessageHandlerBuilder> Configure(Action<HttpMessageHandlerBuilder> next) => builder =>
        {
            next(builder);
            BuildCount++;
            builder.PrimaryHandler = new FailureHandler(false);
        };
    }

    private sealed class FailureHandler(bool networkFailure, bool followupFailure = false) : HttpMessageHandler
    {
        public int RequestCount { get; private set; }
        public string? LastUri { get; private set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            RequestCount++;
            LastUri = request.RequestUri!.ToString();
            if (followupFailure && RequestCount == 1)
            {
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
                {
                    Content = new StringContent(
                        """{"ok":true,"result":{"message_id":11,"chat":{"id":-100123,"type":"channel","title":"shop"}}}""",
                        Encoding.UTF8, "application/json"),
                });
            }
            if (networkFailure)
            {
                throw new HttpRequestException($"Upstream failed: {LastUri}");
            }
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.BadGateway)
            {
                Content = new StringContent(
                    System.Text.Json.JsonSerializer.Serialize(new { ok = false, error_code = 502, description = $"Upstream failed: {LastUri}" }),
                    Encoding.UTF8, "application/json"),
            });
        }
    }

    private sealed class RecordingLoggerProvider : ILoggerProvider
    {
        public List<string> Messages { get; } = [];
        public ILogger CreateLogger(string categoryName) => new RecordingLogger(this);
        public void Dispose() { }

        private sealed class RecordingLogger(RecordingLoggerProvider owner) : ILogger
        {
            public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
            public bool IsEnabled(LogLevel logLevel) => logLevel != LogLevel.None;
            public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception,
                Func<TState, Exception?, string> formatter) => owner.Messages.Add($"{formatter(state, exception)} {exception}");
        }
    }
}
