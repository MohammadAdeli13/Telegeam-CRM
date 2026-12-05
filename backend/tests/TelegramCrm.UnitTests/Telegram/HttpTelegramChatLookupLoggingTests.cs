using System.Net;
using System.Text;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Http;
using Microsoft.Extensions.Logging;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Infrastructure;

namespace TelegramCrm.UnitTests.Telegram;

/// <summary>
/// CWE-532 regression guard for the W6-3 chat lookup: the Bot API request URI is
/// <c>https://api.telegram.org/bot{token}/getChat?chat_id=…</c>, and the framework's HttpClient logging
/// handlers emit that URI at <see cref="LogLevel.Information"/> — the default level — so a typed client
/// registered without <c>RemoveAllLoggers()</c> would write the bot token to the log stream on every
/// «چت مستقیم» tap that needs a live read.
/// </summary>
/// <remarks>
/// <para>
/// Sink under test: <b>every <see cref="ILoggerProvider"/> registered in the container</b>. The recorder below
/// stands in for the production console/file provider, so anything it captures is exactly what an operator
/// would see. The container is built by the real <c>AddInfrastructure</c> — the same registration the API host
/// uses — with the primary handler swapped for a stub so no request leaves the machine.
/// </para>
/// <para>
/// The second test is mutation sensitivity: with the same recorder and stub, a client registered
/// <i>without</i> the fix must log the token. If that control ever stops capturing it, the guard above has
/// stopped proving anything.
/// </para>
/// </remarks>
public sealed class HttpTelegramChatLookupLoggingTests
{
    private const string _token = "135790:AAF-chat-lookup-logging-guard-token";

    [Fact]
    public async Task ChatLookupThroughTheProductionTypedClient_WritesTheBotTokenOrUriToNoLogger()
    {
        var recorder = new RecordingLoggerProvider();
        var stub = new StubHttpMessageHandler(_ => SuccessResponse);

        using var provider = BuildProductionServiceProvider(recorder, stub);
        using var scope = provider.CreateScope();

        var lookup = scope.ServiceProvider.GetRequiredService<ITelegramChatLookup>();
        var username = await lookup.GetChatUsernameAsync(880001);

        Assert.Equal("noor_support", username);

        // Control on the control: the request really did flow through the typed client, and the URL it used
        // really does embed the token — so a leaking logger would have had the secret to print.
        Assert.Equal(1, stub.RequestCount);
        Assert.Contains($"bot{_token}", stub.LastUri!, StringComparison.Ordinal);

        var leaked = recorder.Messages
            .Where(message =>
                message.Contains(_token, StringComparison.Ordinal) ||
                message.Contains("api.telegram.org", StringComparison.Ordinal) ||
                message.Contains("getChat", StringComparison.Ordinal))
            .ToArray();

        Assert.True(
            leaked.Length == 0,
            $"A logger wrote the chat-lookup URI/secret. Leaked entries: {string.Join(" | ", leaked)}");
    }

    [Fact]
    public async Task TheRecorderCapturesTheFrameworkUriLog_WhenRemoveAllLoggersIsAbsent_SoTheGuardIsNotVacuous()
    {
        var recorder = new RecordingLoggerProvider();
        var stub = new StubHttpMessageHandler(_ => SuccessResponse);

        var services = new ServiceCollection();
        services.AddLogging(builder =>
        {
            builder.SetMinimumLevel(LogLevel.Trace);
            builder.AddProvider(recorder);
        });
        services.AddSingleton<IHttpMessageHandlerBuilderFilter>(new PrimaryHandlerOverride(stub));

        // Deliberately the pre-fix registration shape: no RemoveAllLoggers().
        services.AddHttpClient("unredacted-chat-probe");

        using var provider = services.BuildServiceProvider();
        var factory = provider.GetRequiredService<IHttpClientFactory>();
        using var client = factory.CreateClient("unredacted-chat-probe");

        using var response = await client.GetAsync(
            new Uri($"https://api.telegram.org/bot{_token}/getChat?chat_id=880001"));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Contains(recorder.Messages, message => message.Contains(_token, StringComparison.Ordinal));
    }

    private static ServiceProvider BuildProductionServiceProvider(
        RecordingLoggerProvider recorder,
        HttpMessageHandler handler)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>(StringComparer.Ordinal)
            {
                ["TELEGRAM_BOT_TOKEN"] = _token,
            })
            .Build();

        var services = new ServiceCollection();
        services.AddSingleton<IConfiguration>(configuration);
        services.AddLogging(builder =>
        {
            // Everything, so a suppressed Information entry is a deliberate decision rather than a filter.
            builder.SetMinimumLevel(LogLevel.Trace);
            builder.AddProvider(recorder);
        });

        // Keeps the test off the network without re-registering the typed client (which would re-add the
        // logging handlers that the production registration removes).
        services.AddSingleton<IHttpMessageHandlerBuilderFilter>(new PrimaryHandlerOverride(handler));

        services.AddInfrastructure(configuration);

        return services.BuildServiceProvider();
    }

    private static HttpResponseMessage SuccessResponse =>
        new(HttpStatusCode.OK)
        {
            Content = new StringContent(
                """{"ok":true,"result":{"id":880001,"type":"private","username":"noor_support"}}""",
                Encoding.UTF8,
                "application/json"),
        };

    /// <summary>Replaces the primary handler of every client built from this container.</summary>
    private sealed class PrimaryHandlerOverride(HttpMessageHandler handler) : IHttpMessageHandlerBuilderFilter
    {
        public Action<HttpMessageHandlerBuilder> Configure(Action<HttpMessageHandlerBuilder> next) =>
            builder =>
            {
                next(builder);
                builder.PrimaryHandler = handler;
            };
    }

    private sealed class StubHttpMessageHandler(Func<HttpRequestMessage, HttpResponseMessage> responder)
        : HttpMessageHandler
    {
        public int RequestCount { get; private set; }

        public string? LastUri { get; private set; }

        protected override Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            CancellationToken cancellationToken)
        {
            RequestCount++;
            LastUri = request.RequestUri?.ToString();
            return Task.FromResult(responder(request));
        }
    }

    /// <summary>Captures every formatted log message from every category, at every level >= Trace.</summary>
    private sealed class RecordingLoggerProvider : ILoggerProvider
    {
        private readonly List<string> _messages = [];

        public IReadOnlyList<string> Messages
        {
            get
            {
                lock (_messages)
                {
                    return _messages.ToArray();
                }
            }
        }

        public ILogger CreateLogger(string categoryName) => new RecordingLogger(categoryName, this);

        public void Add(string categoryName, LogLevel level, string message)
        {
            lock (_messages)
            {
                _messages.Add($"[{level}] {categoryName}: {message}");
            }
        }

        public void Dispose()
        {
        }

        private sealed class RecordingLogger(string categoryName, RecordingLoggerProvider owner) : ILogger
        {
            public IDisposable? BeginScope<TState>(TState state)
                where TState : notnull => null;

            public bool IsEnabled(LogLevel logLevel) => logLevel != LogLevel.None;

            public void Log<TState>(
                LogLevel logLevel,
                EventId eventId,
                TState state,
                Exception? exception,
                Func<TState, Exception?, string> formatter)
            {
                if (!IsEnabled(logLevel))
                {
                    return;
                }

                var message = formatter(state, exception);
                owner.Add(categoryName, logLevel, exception is null ? message : $"{message} {exception}");
            }
        }
    }
}
