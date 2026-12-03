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
/// CWE-532 regression guard for the prepared-share transport: the Bot API request URI is
/// <c>https://api.telegram.org/bot{token}/savePreparedInlineMessage</c>, and the framework's HttpClient
/// logging handlers emit that URI at <see cref="LogLevel.Information"/> — the default level — so a client
/// registered without <c>RemoveAllLoggers()</c> writes the bot token to stdout on every share POST.
/// </summary>
/// <remarks>
/// <para>
/// Sink under test: <b>every <see cref="ILoggerProvider"/> registered in the container</b>. The recorder below
/// stands in for the production console/file provider, so anything it captures is exactly what an operator
/// would see in the log stream. The container is built by the real <c>AddInfrastructure</c>, i.e. the same
/// <c>AddHttpClient</c> registration the API host uses, with the primary handler swapped for a stub so no
/// request leaves the machine.
/// </para>
/// <para>
/// The second test is mutation sensitivity: with the same recorder and stub, a client registered
/// <i>without</i> the fix must log the token. If that control ever stops capturing it, the guard above has
/// stopped proving anything and must be revisited.
/// </para>
/// </remarks>
public sealed class HttpTelegramPreparedMessageSenderLoggingTests
{
    private const string _token = "987654:AAF-logging-guard-token-never-logged";

    private static readonly PreparedInlineMessageCommand _command = new(
        123456789,
        "ps_shop_0123456789abcdef0123456789abcdef_20261203",
        "Shop shop-noor",
        "<a href=\"https://t.me/Tlgrm_CRM_bot/SHOP?startapp=shop_shop-noor\">Shop shop-noor</a>");

    [Fact]
    public async Task PreparedShareThroughTheProductionTypedClient_WritesTheBotTokenOrUriToNoLogger()
    {
        var recorder = new RecordingLoggerProvider();
        var stub = new StubHttpMessageHandler(SuccessResponse);

        using var provider = BuildProductionServiceProvider(recorder, stub);
        using var scope = provider.CreateScope();

        var sender = scope.ServiceProvider.GetRequiredService<ITelegramPreparedMessageSender>();
        var result = await sender.SaveAsync(_command);

        Assert.Equal("prepared-logging-proof", result.PreparedMessageId);

        // Control on the control: the request really did flow through the typed client, and the URL it used
        // really does embed the token — so a leaking logger would have had the secret to print.
        Assert.Equal(1, stub.RequestCount);
        Assert.Contains($"bot{_token}", stub.LastUri!, StringComparison.Ordinal);

        // The sink: no captured message may carry the token, the Bot API host, or the method name that sits
        // next to the token in the URI.
        var leaked = recorder.Messages
            .Where(message =>
                message.Contains(_token, StringComparison.Ordinal) ||
                message.Contains("api.telegram.org", StringComparison.Ordinal) ||
                message.Contains("savePreparedInlineMessage", StringComparison.Ordinal))
            .ToArray();

        Assert.True(
            leaked.Length == 0,
            $"A logger wrote the prepared-share URI/secret. Leaked entries: {string.Join(" | ", leaked)}");
    }

    [Fact]
    public async Task TheRecorderCapturesTheFrameworkUriLog_WhenRemoveAllLoggersIsAbsent_SoTheGuardIsNotVacuous()
    {
        var recorder = new RecordingLoggerProvider();
        var stub = new StubHttpMessageHandler(SuccessResponse);

        var services = new ServiceCollection();
        services.AddLogging(builder =>
        {
            builder.SetMinimumLevel(LogLevel.Trace);
            builder.AddProvider(recorder);
        });
        services.AddSingleton<IHttpMessageHandlerBuilderFilter>(new PrimaryHandlerOverride(stub));

        // Deliberately the pre-fix registration shape: no RemoveAllLoggers().
        services.AddHttpClient("unredacted-probe");

        using var provider = services.BuildServiceProvider();
        var factory = provider.GetRequiredService<IHttpClientFactory>();
        using var client = factory.CreateClient("unredacted-probe");

        using var response = await client.GetAsync(
            new Uri($"https://api.telegram.org/bot{_token}/savePreparedInlineMessage"));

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

    private static HttpResponseMessage SuccessResponse(HttpRequestMessage request) =>
        new(HttpStatusCode.OK)
        {
            Content = new StringContent(
                """{"ok":true,"result":{"id":"prepared-logging-proof","expiration_date":1796337600}}""",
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
