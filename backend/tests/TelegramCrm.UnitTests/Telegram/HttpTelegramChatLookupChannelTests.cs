using System.Net;
using System.Text;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Infrastructure.Telegram;

namespace TelegramCrm.UnitTests.Telegram;

/// <summary>
/// v0.5.0 item 2C — <see cref="HttpTelegramChatLookup.GetChannelInfoAsync"/> reports <em>which</em> of four things
/// happened instead of collapsing every failure into <c>null</c>, so <c>POST /merchant/channel/connect</c> can answer
/// <c>channel_not_found</c> (404) for a bad handle and <c>channel_permission_denied</c> (403) for «the bot may not
/// post there» — the two production failures that used to arrive as the same <c>400 channel_invalid</c>.
/// </summary>
public sealed class HttpTelegramChatLookupChannelTests
{
    private const string _token = "424242:AAF-channel-lookup-token";
    private const string _handle = "@jarasapp_official";

    private const string _channelOk = """
        {"ok":true,"result":{"id":-1001234567890,"type":"channel","username":"jarasapp_official","title":"Jaras"}}
        """;

    [Theory]
    [InlineData("""{"ok":true,"result":{"status":"creator","can_post_messages":true}}""")]
    [InlineData("""{"ok":true,"result":{"status":"administrator","can_post_messages":true}}""")]
    public async Task GetChannelInfoAsync_WithAPostingBot_ReturnsFound(string memberBody)
    {
        var lookup = Build(Routing(_channelOk, memberBody));

        var result = await lookup.GetChannelInfoAsync(_handle);

        Assert.Equal(TelegramChannelLookupStatus.Found, result.Status);
        Assert.True(result.IsFound);
        Assert.Null(result.Detail);
        Assert.Equal(-1001234567890L, result.Channel!.ChatId);
        Assert.Equal("jarasapp_official", result.Channel.Username);
        Assert.Equal("Jaras", result.Channel.Title);
        Assert.True(result.Channel.CanPostMessages);
    }

    [Theory]
    // Administrator without the posting right, a plain member, and the 403 the Bot API returns when the bot was
    // never added: all three are «the channel exists, the bot may not post», never «no such channel».
    [InlineData("""{"ok":true,"result":{"status":"administrator","can_post_messages":false}}""", null)]
    [InlineData("""{"ok":true,"result":{"status":"member"}}""", null)]
    [InlineData("""{"ok":false,"error_code":403,"description":"Forbidden: bot is not a member of the channel chat"}""", HttpStatusCode.Forbidden)]
    [InlineData("""{"ok":false,"error_code":400,"description":"Bad Request: member list is inaccessible"}""", HttpStatusCode.BadRequest)]
    public async Task GetChannelInfoAsync_WhenTheBotMayNotPost_ReturnsNotAdmin(string memberBody, HttpStatusCode? memberStatus)
    {
        var lookup = Build(Routing(_channelOk, memberBody, memberStatus: memberStatus));

        var result = await lookup.GetChannelInfoAsync(_handle);

        Assert.Equal(TelegramChannelLookupStatus.NotAdmin, result.Status);
        Assert.Null(result.Channel);
    }

    [Theory]
    [InlineData("""{"ok":false,"error_code":400,"description":"Bad Request: chat not found"}""", HttpStatusCode.BadRequest)]
    [InlineData("""{"ok":false,"error_code":404,"description":"Not Found"}""", HttpStatusCode.NotFound)]
    public async Task GetChannelInfoAsync_WhenTelegramHasNoSuchChat_ReturnsNotFound(string chatBody, HttpStatusCode chatStatus)
    {
        var lookup = Build(Routing(chatBody, null, chatStatus));

        var result = await lookup.GetChannelInfoAsync(_handle);

        Assert.Equal(TelegramChannelLookupStatus.NotFound, result.Status);
        Assert.Null(result.Channel);
        Assert.Equal($"getChat:{(int)chatStatus}", result.Detail);
    }

    [Fact]
    public async Task GetChannelInfoAsync_WhenTheChatIsAGroup_ReturnsNotFound()
    {
        var lookup = Build(Routing(
            """{"ok":true,"result":{"id":-1001234567890,"type":"supergroup","title":"Not a channel"}}""",
            """{"ok":true,"result":{"status":"creator","can_post_messages":true}}"""));

        var result = await lookup.GetChannelInfoAsync(_handle);

        Assert.Equal(TelegramChannelLookupStatus.NotFound, result.Status);
        Assert.Equal("getChat:type_supergroup", result.Detail);
    }

    [Theory]
    [InlineData(HttpStatusCode.InternalServerError)]
    [InlineData(HttpStatusCode.TooManyRequests)]
    public async Task GetChannelInfoAsync_WhenTheApiRefusesForAnotherReason_IsUnavailable(HttpStatusCode status)
    {
        // Not the merchant's fault and not "no such channel": the connect endpoint must answer 503, not 404/400.
        var lookup = Build(Routing("""{"ok":false,"error_code":500}""", null, status));

        var result = await lookup.GetChannelInfoAsync(_handle);

        Assert.Equal(TelegramChannelLookupStatus.Unavailable, result.Status);
        Assert.NotNull(result.Detail);
    }

    [Fact]
    public async Task GetChannelInfoAsync_WhenTheTransportFails_IsUnavailableAndNeverThrows()
    {
        var lookup = Build(new StubHandler((_, _) => throw new HttpRequestException("connection reset")));

        var result = await lookup.GetChannelInfoAsync(_handle);

        Assert.Equal(TelegramChannelLookupStatus.Unavailable, result.Status);
        Assert.Equal("HttpRequestException", result.Detail);
    }

    [Fact]
    public async Task GetChannelInfoAsync_WhenTheCallerAborts_IsUnavailableAndNeverThrows()
    {
        var handler = new StubHandler(async (_, cancellationToken) =>
        {
            await Task.Delay(TimeSpan.FromSeconds(30), cancellationToken);
            return Json(HttpStatusCode.OK, _channelOk);
        });
        var lookup = Build(handler);
        using var cts = new CancellationTokenSource();
        await cts.CancelAsync();

        var result = await lookup.GetChannelInfoAsync(_handle, cts.Token);

        Assert.Equal(TelegramChannelLookupStatus.Unavailable, result.Status);
    }

    [Fact]
    public async Task GetChannelInfoAsync_WithoutAToken_IsUnavailableWithoutCallingTheApi()
    {
        var handler = Routing(_channelOk, """{"ok":true,"result":{"status":"creator"}}""");
        var lookup = Build(handler, token: null);

        var result = await lookup.GetChannelInfoAsync(_handle);

        Assert.Equal(TelegramChannelLookupStatus.Unavailable, result.Status);
        Assert.Equal("token_missing", result.Detail);
        Assert.Equal(0, handler.RequestCount);
    }

    [Fact]
    public async Task GetChannelInfoAsync_WithABlankReference_IsNotFoundWithoutCallingTheApi()
    {
        var handler = Routing(_channelOk, """{"ok":true,"result":{"status":"creator"}}""");
        var lookup = Build(handler);

        var result = await lookup.GetChannelInfoAsync("   ");

        Assert.Equal(TelegramChannelLookupStatus.NotFound, result.Status);
        Assert.Equal("empty_reference", result.Detail);
        Assert.Equal(0, handler.RequestCount);
    }

    [Fact]
    public async Task GetChannelInfoAsync_EscapesTheReferenceAndChecksTheBotById()
    {
        var handler = Routing(_channelOk, """{"ok":true,"result":{"status":"creator"}}""");
        var lookup = Build(handler);

        await lookup.GetChannelInfoAsync(_handle);

        Assert.Contains("chat_id=%40jarasapp_official", handler.Uris[0], StringComparison.Ordinal);
        Assert.Contains("chat_id=-1001234567890", handler.Uris[1], StringComparison.Ordinal);
        Assert.Contains("user_id=424242", handler.Uris[1], StringComparison.Ordinal);
    }

    [Fact]
    public async Task GetChannelInfoAsync_LogsNoSecretOnAnyOutcome()
    {
        var recorder = new RecordingLoggerProvider();
        var lookup = Build(
            Routing("""{"ok":false,"error_code":400,"description":"Bad Request: chat not found"}""", null, HttpStatusCode.BadRequest),
            recorder: recorder);

        await lookup.GetChannelInfoAsync(_handle);

        Assert.DoesNotContain(recorder.Messages, message => message.Contains(_token, StringComparison.Ordinal));
        Assert.DoesNotContain(recorder.Messages, message => message.Contains("api.telegram.org", StringComparison.Ordinal));
    }

    private static StubHandler Routing(
        string chatBody,
        string? memberBody,
        HttpStatusCode? chatStatus = null,
        HttpStatusCode? memberStatus = null) =>
        new((uri, _) => Task.FromResult(uri.AbsoluteUri.Contains("/getChatMember", StringComparison.Ordinal)
            ? Json(memberStatus ?? HttpStatusCode.OK, memberBody ?? """{"ok":false,"error_code":403}""")
            : Json(chatStatus ?? HttpStatusCode.OK, chatBody)));

    private static HttpTelegramChatLookup Build(
        StubHandler handler,
        string? token = _token,
        RecordingLoggerProvider? recorder = null)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>(StringComparer.Ordinal)
            {
                ["TELEGRAM_BOT_TOKEN"] = token,
            })
            .Build();

        var client = new HttpClient(handler) { Timeout = HttpTelegramChatLookup.RequestTimeout };
        ILogger<HttpTelegramChatLookup> logger = recorder is null
            ? NullLogger<HttpTelegramChatLookup>.Instance
            : new TypedLogger(recorder.CreateLogger(nameof(HttpTelegramChatLookup)));

        return new HttpTelegramChatLookup(
            client,
            configuration,
            Options.Create(new TelegramBotOptions()),
            logger);
    }

    private static HttpResponseMessage Json(HttpStatusCode status, string body) =>
        new(status) { Content = new StringContent(body, Encoding.UTF8, "application/json") };

    private sealed class StubHandler : HttpMessageHandler
    {
        private readonly Func<Uri, CancellationToken, Task<HttpResponseMessage>> _responder;

        public StubHandler(Func<Uri, CancellationToken, Task<HttpResponseMessage>> responder) => _responder = responder;

        public int RequestCount { get; private set; }

        public List<string> Uris { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            CancellationToken cancellationToken)
        {
            RequestCount++;
            Uris.Add(request.RequestUri?.ToString() ?? string.Empty);
            return await _responder(request.RequestUri!, cancellationToken).ConfigureAwait(false);
        }
    }

    /// <summary>
    /// FluentValidation needs <c>ILogger&lt;TCategory&gt;</c>; the provider only hands out untyped loggers, so this
    /// forwards every entry (category and level included) to the recorder unchanged.
    /// </summary>
    private sealed class TypedLogger(ILogger inner) : ILogger<HttpTelegramChatLookup>
    {
        public IDisposable? BeginScope<TState>(TState state)
            where TState : notnull => inner.BeginScope(state);

        public bool IsEnabled(LogLevel logLevel) => inner.IsEnabled(logLevel);

        public void Log<TState>(
            LogLevel logLevel,
            EventId eventId,
            TState state,
            Exception? exception,
            Func<TState, Exception?, string> formatter) =>
            inner.Log(logLevel, eventId, state, exception, formatter);
    }

    /// <summary>Captures every formatted log entry, so a token leak cannot hide behind a log level.</summary>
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

        public void Add(string message)
        {
            lock (_messages)
            {
                _messages.Add(message);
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
                Func<TState, Exception?, string> formatter) =>
                owner.Add($"[{logLevel}] {categoryName}: {formatter(state, exception)}");
        }
    }
}
