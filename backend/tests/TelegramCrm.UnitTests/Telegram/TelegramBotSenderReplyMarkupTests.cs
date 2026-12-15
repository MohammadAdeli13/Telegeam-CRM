using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Telegram;

namespace TelegramCrm.UnitTests.Telegram;

/// <summary>
/// v0.4.0 QA sweep §M2 — a keyboard that renders to nothing must not cost the recipient the whole send.
/// </summary>
/// <remarks>
/// An empty <c>inline_keyboard</c> used to throw <c>channel_send_failed</c>, so one cosmetic producer bug failed the
/// message, burned every retry, and — on the campaign path — skipped a customer who had a perfectly good message waiting.
/// Sending without the keyboard is the degraded-but-working behaviour; the warning is what keeps an accidentally empty
/// keyboard visible instead of silent (the missing opt-out button must never disappear quietly). Only markup that is not
/// JSON at all stays a failure: that is a producer bug with no safe degradation.
/// </remarks>
public sealed class TelegramBotSenderReplyMarkupTests
{
    private const string _token = "123456:reply-markup-test-token";

    [Theory]
    [InlineData("""{"inline_keyboard":[]}""")]
    [InlineData("""{"inline_keyboard":[[],[]]}""")]
    public async Task KeyboardThatRendersToNothing_SendsWithoutMarkup_AndWarnsOnce(string replyMarkupJson)
    {
        var handler = new RecordingHandler();
        var logger = new RecordingLoggerProvider();
        var sender = CreateSender(handler, logger);

        await sender.SendMessageWithMarkupAsync(4_242, "<b>به‌روزرسانی سفارش</b>", replyMarkupJson);

        var request = Assert.Single(handler.Requests);
        using var body = JsonDocument.Parse(request.Body);
        Assert.Equal("<b>به‌روزرسانی سفارش</b>", body.RootElement.GetProperty("text").GetString());
        Assert.False(body.RootElement.TryGetProperty("reply_markup", out _));

        var warning = Assert.Single(logger.Entries, entry => entry.Level == LogLevel.Warning);
        Assert.Contains("campaign message", warning.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(replyMarkupJson, warning.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task KeyboardThatRendersToNothing_StillSendsTheReplyMarkupEdit()
    {
        var handler = new RecordingHandler();
        var logger = new RecordingLoggerProvider();
        var sender = CreateSender(handler, logger);

        await sender.EditMessageReplyMarkupAsync(4_242, 77, """{"inline_keyboard":[]}""");

        var request = Assert.Single(handler.Requests);
        Assert.Equal("editMessageReplyMarkup", request.Method);
        Assert.DoesNotContain("reply_markup", request.Body, StringComparison.Ordinal);

        var warning = Assert.Single(logger.Entries, entry => entry.Level == LogLevel.Warning);
        Assert.Contains("reply-markup edit", warning.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task MalformedMarkupJson_IsStillAFailure_AndSendsNothing()
    {
        var handler = new RecordingHandler();
        var sender = CreateSender(handler, new RecordingLoggerProvider());

        var error = await Assert.ThrowsAsync<DomainException>(
            () => sender.SendMessageWithMarkupAsync(4_242, "text", """{"inline_keyboard":"""));

        Assert.Equal("channel_send_failed", error.Code);
        Assert.Empty(handler.Requests);
        Assert.DoesNotContain(_token, error.Message, StringComparison.Ordinal);
    }

    private static TelegramBotSender CreateSender(RecordingHandler handler, RecordingLoggerProvider logger)
    {
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["TELEGRAM_BOT_TOKEN"] = _token })
            .Build();
        var factory = LoggerFactory.Create(builder => builder.AddProvider(logger).SetMinimumLevel(LogLevel.Debug));
        return new TelegramBotSender(
            Options.Create(new TelegramBotOptions()),
            config,
            new HttpClient(handler),
            factory.CreateLogger<TelegramBotSender>());
    }

    private sealed class RecordingHandler : HttpMessageHandler
    {
        public List<(string Method, string Body)> Requests { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            CancellationToken cancellationToken)
        {
            var body = request.Content is null
                ? string.Empty
                : await request.Content.ReadAsStringAsync(cancellationToken);
            Requests.Add((request.RequestUri!.AbsolutePath.Split('/').Last(), body));
            return new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(
                    JsonSerializer.Serialize(new
                    {
                        ok = true,
                        result = new { message_id = 51, chat = new { id = 4_242, type = "private" } },
                    }),
                    Encoding.UTF8,
                    "application/json"),
            };
        }
    }

    private sealed class RecordingLoggerProvider : ILoggerProvider
    {
        public List<(LogLevel Level, string Message)> Entries { get; } = [];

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
                owner.Entries.Add((logLevel, formatter(state, exception)));
        }
    }
}
