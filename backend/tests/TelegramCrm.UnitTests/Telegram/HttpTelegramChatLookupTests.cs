using System.Net;
using System.Text;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using TelegramCrm.Infrastructure.Telegram;

namespace TelegramCrm.UnitTests.Telegram;

/// <summary>
/// W6-3 — <see cref="HttpTelegramChatLookup"/> reports every unusable outcome as <c>null</c> instead of throwing,
/// because the endpoint behind it answers <c>200 synced:false</c> and the Mini App silently falls back to
/// <c>tg://user?id=…</c>.
/// </summary>
public sealed class HttpTelegramChatLookupTests
{
    private const string _token = "424242:AAF-chat-lookup-token";

    [Fact]
    public async Task GetChatUsernameAsync_ReturnsTheBareHandleFromAResult()
    {
        var handler = StubHandler.Responding(Ok("""
            {"ok":true,"result":{"id":770001,"type":"private","username":"noor_support"}}
            """));
        var lookup = Build(handler);

        var username = await lookup.GetChatUsernameAsync(770001);

        Assert.Equal("noor_support", username);
        Assert.Contains("/bot" + _token + "/getChat", handler.LastUri, StringComparison.Ordinal);
        Assert.Contains("chat_id=770001", handler.LastUri, StringComparison.Ordinal);
    }

    [Fact]
    public async Task GetChatUsernameAsync_StripsADefensiveLeadingAtSign()
    {
        var handler = StubHandler.Responding(Ok("""
            {"ok":true,"result":{"id":770001,"type":"private","username":"@noor_support"}}
            """));
        var lookup = Build(handler);

        Assert.Equal("noor_support", await lookup.GetChatUsernameAsync(770001));
    }

    [Theory]
    [InlineData(HttpStatusCode.BadRequest, """{"ok":false,"error_code":400,"description":"Bad Request: chat not found"}""")]
    [InlineData(HttpStatusCode.Forbidden, """{"ok":false,"error_code":403,"description":"Forbidden: bot was blocked by the user"}""")]
    [InlineData(HttpStatusCode.InternalServerError, """{"ok":false,"error_code":500,"description":"Internal Server Error"}""")]
    public async Task GetChatUsernameAsync_WithANonSuccessAnswer_ReturnsNull(HttpStatusCode status, string body)
    {
        var lookup = Build(StubHandler.Responding(Json(status, body)));

        Assert.Null(await lookup.GetChatUsernameAsync(770001));
    }

    [Theory]
    [InlineData("""{"ok":true,"result":{"id":770001,"type":"private"}}""")]
    [InlineData("""{"ok":true,"result":{"id":770001,"type":"private","username":"   "}}""")]
    [InlineData("""{"ok":false,"error_code":400,"description":"chat not found"}""")]
    [InlineData("not json at all")]
    [InlineData("")]
    public async Task GetChatUsernameAsync_WithoutAUsername_ReturnsNull(string body)
    {
        var lookup = Build(StubHandler.Responding(Ok(body)));

        Assert.Null(await lookup.GetChatUsernameAsync(770001));
    }

    [Fact]
    public async Task GetChatUsernameAsync_WithoutAToken_ReturnsNullWithoutCallingTheApi()
    {
        var handler = StubHandler.Responding(Ok("""{"ok":true,"result":{"username":"noor_support"}}"""));
        var lookup = Build(handler, token: null);

        Assert.Null(await lookup.GetChatUsernameAsync(770001));
        Assert.Equal(0, handler.RequestCount);
    }

    [Fact]
    public async Task GetChatUsernameAsync_WhenTheTransportFails_ReturnsNull()
    {
        var lookup = Build(StubHandler.Failing(new HttpRequestException("connection reset")));

        Assert.Null(await lookup.GetChatUsernameAsync(770001));
    }

    [Fact]
    public async Task GetChatUsernameAsync_WhenTheApiExceedsTheBudget_ReturnsNullAfterTheTwoPointFiveSecondTimeout()
    {
        // A handler that never answers inside the budget: only HttpClient.Timeout can end this call.
        var handler = StubHandler.Delaying(TimeSpan.FromSeconds(30), Ok("""{"ok":true,"result":{"username":"late"}}"""));
        var lookup = Build(handler);

        var startedAt = DateTimeOffset.UtcNow;
        var username = await lookup.GetChatUsernameAsync(770001);
        var elapsed = DateTimeOffset.UtcNow - startedAt;

        Assert.Null(username);
        Assert.Equal(1, handler.RequestCount);
        Assert.True(
            elapsed < TimeSpan.FromSeconds(10),
            $"The lookup waited {elapsed.TotalSeconds:N1}s; the 2.5 s budget did not apply.");
    }

    [Fact]
    public async Task GetChatUsernameAsync_WhenTheCallerAborts_ReturnsNullInsteadOfThrowing()
    {
        // The endpoint's own request token fired (WebView closed / tap superseded). HttpClient surfaces that
        // as an OperationCanceledException; the interface promises `null` for it, so the caller can release the
        // cooldown slot and answer 200 with the stored value instead of a 5xx.
        var handler = StubHandler.Delaying(TimeSpan.FromSeconds(30), Ok("""{"ok":true,"result":{"username":"late"}}"""));
        var lookup = Build(handler);
        using var cts = new CancellationTokenSource();
        await cts.CancelAsync();

        Assert.Null(await lookup.GetChatUsernameAsync(770001, cts.Token));
    }

    private static HttpTelegramChatLookup Build(StubHandler handler, string? token = _token)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>(StringComparer.Ordinal)
            {
                ["TELEGRAM_BOT_TOKEN"] = token,
            })
            .Build();

        var client = new HttpClient(handler) { Timeout = HttpTelegramChatLookup.RequestTimeout };

        return new HttpTelegramChatLookup(
            client,
            configuration,
            Options.Create(new TelegramBotOptions()),
            NullLogger<HttpTelegramChatLookup>.Instance);
    }

    private static HttpResponseMessage Ok(string body) => Json(HttpStatusCode.OK, body);

    private static HttpResponseMessage Json(HttpStatusCode status, string body) =>
        new(status) { Content = new StringContent(body, Encoding.UTF8, "application/json") };

    private sealed class StubHandler : HttpMessageHandler
    {
        private readonly Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> _responder;

        private StubHandler(Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> responder) =>
            _responder = responder;

        public int RequestCount { get; private set; }

        public string? LastUri { get; private set; }

        public static StubHandler Responding(HttpResponseMessage response) =>
            new((_, _) => Task.FromResult(response));

        public static StubHandler Failing(Exception exception) =>
            new((_, _) => Task.FromException<HttpResponseMessage>(exception));

        public static StubHandler Delaying(TimeSpan delay, HttpResponseMessage response) =>
            new(async (_, cancellationToken) =>
            {
                await Task.Delay(delay, cancellationToken).ConfigureAwait(false);
                return response;
            });

        protected override async Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            CancellationToken cancellationToken)
        {
            RequestCount++;
            LastUri = request.RequestUri?.ToString();
            return await _responder(request, cancellationToken).ConfigureAwait(false);
        }
    }
}
