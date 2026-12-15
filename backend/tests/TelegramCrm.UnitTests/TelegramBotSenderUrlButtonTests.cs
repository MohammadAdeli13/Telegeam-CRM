using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Telegram.Bot.Types;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Telegram;

namespace TelegramCrm.UnitTests;

/// <summary>
/// Pins the <em>wire</em> shape of the single-button direct message (v0.6.2 §1).
/// </summary>
/// <remarks>
/// Production dropped every reminder, stock alert and digital delivery because the sender wrapped a
/// <c>https://t.me/{bot}/{short}?startapp=…</c> Mini App deep link in <c>web_app.url</c>, which the Bot API refuses with
/// <c>400 Bad Request: BUTTON_URL_INVALID</c> — and the outbox recorded only the stable code, so the cause was invisible
/// for weeks. These tests read the actual JSON body the SDK puts on the wire: the link must be a <c>url</c> button, the
/// word <c>web_app</c> must not appear, and a refusal must leave a token-free reason in the log.
/// </remarks>
public sealed class TelegramBotSenderUrlButtonTests
{
    private const string _token = "987654:url-button-wire-token";

    [Theory]
    [InlineData("https://t.me/jarasapp_bot/shop?startapp=shop_ali")]
    [InlineData("https://telegram.me/jarasapp_bot/shop?startapp=shop_ali")]
    [InlineData("https://t.me/jarasapp_bot/shop?startapp=shop_ali__p_ab12cd")]
    [InlineData("https://shop.example.com/s/ali")]
    public async Task SingleButton_IsSentAsAUrlButton_AndNeverAsAWebAppButton(string url)
    {
        var handler = new RecordingHandler((_, _) => Json(HttpStatusCode.OK, Message(71)));
        var sender = CreateSender(handler);

        await sender.SendUrlButtonAsync(950202, "سلام", "مشاهده محصول", url);

        var body = Assert.Single(handler.Requests).Body;
        using var document = JsonDocument.Parse(body);
        var button = document.RootElement
            .GetProperty("reply_markup")
            .GetProperty("inline_keyboard")[0][0];

        Assert.Equal("مشاهده محصول", button.GetProperty("text").GetString());
        Assert.Equal(url, button.GetProperty("url").GetString());

        // The whole defect in one assertion: a Telegram-owned URL inside web_app.url is «400 BUTTON_URL_INVALID».
        Assert.False(button.TryGetProperty("web_app", out _), "a link button must never be a web_app button");
        Assert.DoesNotContain("web_app", body, StringComparison.Ordinal);
        Assert.DoesNotContain("parse_mode", body, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("shop_ali")]
    [InlineData("http://t.me/jarasapp_bot/shop?startapp=shop_ali")]
    [InlineData("/s/ali")]
    public async Task UnusableUrl_StillDeliversTheText_WithoutADeadButton(string url)
    {
        var handler = new RecordingHandler((_, _) => Json(HttpStatusCode.OK, Message(71)));
        var recorder = new RecordingLoggerProvider();
        using var factory = LoggerFactory.Create(builder => builder.SetMinimumLevel(LogLevel.Trace).AddProvider(recorder));
        var sender = CreateSender(handler, factory.CreateLogger<TelegramBotSender>());

        await sender.SendUrlButtonAsync(950202, "متن اعلان", "مشاهده محصول", url);

        var body = Assert.Single(handler.Requests).Body;
        using var document = JsonDocument.Parse(body);
        Assert.Equal("متن اعلان", document.RootElement.GetProperty("text").GetString());
        Assert.False(document.RootElement.TryGetProperty("reply_markup", out _), "a dead button must not be sent");
        Assert.Contains(recorder.Messages, message => message.Contains("no absolute https URL", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Refused400_KeepsTheStableCode_AndLogsTheReasonWithoutTheToken()
    {
        var recorder = new RecordingLoggerProvider();
        using var factory = LoggerFactory.Create(builder => builder.SetMinimumLevel(LogLevel.Trace).AddProvider(recorder));
        var handler = new RecordingHandler((request, _) => Json(HttpStatusCode.BadRequest, JsonSerializer.Serialize(new
        {
            ok = false,
            error_code = 400,
            // The SDK's message carries the request URL, i.e. the bot token — the exact string that must never be logged.
            description = $"{request.RequestUri} -> Bad Request: BUTTON_URL_INVALID",
        })));
        var sender = CreateSender(handler, factory.CreateLogger<TelegramBotSender>());

        var error = await Assert.ThrowsAsync<DomainException>(() =>
            sender.SendUrlButtonAsync(950202, "سلام", "مشاهده محصول", "https://t.me/jarasapp_bot/shop?startapp=shop_ali"));

        Assert.Equal("telegram_bad_request", error.Code);

        var reason = Assert.Single(recorder.Messages, message => message.Contains("BUTTON_URL_INVALID", StringComparison.Ordinal));
        Assert.Contains("The Bot API refused", reason, StringComparison.Ordinal);
        Assert.DoesNotContain(_token, reason, StringComparison.Ordinal);
        Assert.DoesNotContain("api.telegram.org", reason, StringComparison.Ordinal);
        Assert.DoesNotContain("t.me/jarasapp_bot", reason, StringComparison.Ordinal);
        Assert.DoesNotContain(recorder.Messages, message => message.Contains(_token, StringComparison.Ordinal));
        Assert.DoesNotContain(_token, error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void ErrorSummary_StripsTokensAndUrls_AndCapsTheLength()
    {
        var summary = TelegramErrorSummary.Sanitize(
            $"Bad Request: BUTTON_URL_INVALID https://api.telegram.org/bot{_token}/sendMessage and 123456:bare-secret-value");

        Assert.Contains("BUTTON_URL_INVALID", summary, StringComparison.Ordinal);
        Assert.DoesNotContain(_token, summary, StringComparison.Ordinal);
        Assert.DoesNotContain("api.telegram.org", summary, StringComparison.Ordinal);
        Assert.DoesNotContain("bare-secret-value", summary, StringComparison.Ordinal);
        Assert.DoesNotContain("https://", summary, StringComparison.Ordinal);
        Assert.True(summary.Length <= 201, "a hostile upstream must not be able to flood the log");

        Assert.Equal("no reason given", TelegramErrorSummary.Sanitize(null));
        Assert.Equal("no reason given", TelegramErrorSummary.Sanitize("  "));
        Assert.True(TelegramErrorSummary.Sanitize(new string('x', 900)).Length <= 201);
        Assert.DoesNotContain("\n", TelegramErrorSummary.Sanitize("line one\nline two"), StringComparison.Ordinal);
    }

    [Fact]
    public void TheSenderContract_ExposesNoWebAppButtonPath()
    {
        // A t.me link can only reach WebAppInfo through a parameter of this type, so the contract itself is the guard:
        // a genuine Mini App button would need its own API that validates a non-Telegram https domain first.
        Assert.DoesNotContain(
            typeof(ITelegramBotSender).GetMethods(),
            method => method.Name.Contains("WebApp", StringComparison.Ordinal));
        Assert.DoesNotContain(
            typeof(ITelegramBotSender).GetMethods().SelectMany(method => method.GetParameters()),
            parameter => parameter.ParameterType == typeof(WebAppInfo));
    }

    private static TelegramBotSender CreateSender(
        HttpMessageHandler handler,
        ILogger<TelegramBotSender>? logger = null)
    {
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["TELEGRAM_BOT_TOKEN"] = _token })
            .Build();
        return new TelegramBotSender(Options.Create(new TelegramBotOptions()), config, new HttpClient(handler), logger);
    }

    private static string Message(int id) => JsonSerializer.Serialize(new
    {
        ok = true,
        result = new { message_id = id, chat = new { id = 950202, type = "private" } },
    });

    private static HttpResponseMessage Json(HttpStatusCode status, string content) => new(status)
    {
        Content = new StringContent(content, Encoding.UTF8, "application/json"),
    };

    private sealed class RecordingHandler(Func<HttpRequestMessage, int, HttpResponseMessage> responder) : HttpMessageHandler
    {
        public List<(string Method, string Body)> Requests { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var body = request.Content is null
                ? string.Empty
                : await request.Content.ReadAsStringAsync(cancellationToken);
            Requests.Add((request.RequestUri!.AbsolutePath.Split('/').Last(), body));
            return responder(request, Requests.Count - 1);
        }
    }

    private sealed class RecordingLoggerProvider : ILoggerProvider
    {
        public List<string> Messages { get; } = [];

        public ILogger CreateLogger(string categoryName) => new RecordingLogger(this);

        public void Dispose()
        {
        }

        private sealed class RecordingLogger(RecordingLoggerProvider owner) : ILogger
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
                owner.Messages.Add($"{formatter(state, exception)} {exception}");
        }
    }
}
