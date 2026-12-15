using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Options;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Telegram;

namespace TelegramCrm.UnitTests.Telegram;

/// <summary>
/// v0.6.1 §3: every direct message (order DMs, receipts, «موجود شد» reminders, stock alerts) leaves through the same
/// sanitized gate as the channel sends — a Bot API refusal becomes a stable <see cref="DomainException"/> code, never
/// the upstream exception, whose request URL contains the bot token and whose body must not reach a log or an outbox
/// row. The requests themselves stay plain text: no <c>parse_mode</c> is ever set on this path.
/// </summary>
public sealed class TelegramBotSenderDirectMessageTests
{
    private const string _token = "123456:transport-test-token";

    [Theory]
    [InlineData(403, "Forbidden: bot was blocked by the user", TelegramDirectMessageErrors.Forbidden)]
    [InlineData(429, "Too Many Requests: retry after 30", TelegramDirectMessageErrors.RateLimited)]
    [InlineData(400, "Bad Request: chat not found", TelegramDirectMessageErrors.BadRequest)]
    [InlineData(502, "Bad Gateway: upstream-secret-body", TelegramDirectMessageErrors.SendFailed)]
    public async Task BotApiErrors_MapToStableCodes_WithoutLeakingTheTokenOrTheUpstreamBody(
        int status,
        string description,
        string expectedCode)
    {
        var handler = new RecordingHandler((_, _) => Json((HttpStatusCode)status,
            JsonSerializer.Serialize(new { ok = false, error_code = status, description })));
        var sender = CreateSender(handler);

        // ThrowsAny: a 429 is a TelegramRateLimitedException, i.e. a DomainException *subclass* — the code is the contract.
        var sendMessageError = await Assert.ThrowsAnyAsync<DomainException>(() =>
            sender.SendMessageAsync(950202, "سلام، «پاوربانک» دوباره موجود شد"));
        Assert.Equal(expectedCode, sendMessageError.Code);
        Assert.DoesNotContain(_token, sendMessageError.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(description, sendMessageError.Message, StringComparison.Ordinal);

        var buttonError = await Assert.ThrowsAnyAsync<DomainException>(() =>
            sender.SendWebAppButtonAsync(950202, "سلام", "مشاهده محصول", "https://t.me/jarasapp_bot/shop?startapp=shop_a__p_1"));
        Assert.Equal(expectedCode, buttonError.Code);
        Assert.DoesNotContain(_token, buttonError.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(description, buttonError.Message, StringComparison.Ordinal);

        Assert.Equal(["sendMessage", "sendMessage"], handler.Requests.Select(request => request.Method));
        foreach (var request in handler.Requests)
        {
            using var body = JsonDocument.Parse(request.Body);
            Assert.False(body.RootElement.TryGetProperty("parse_mode", out _), "DMs are plain text by design");
        }
    }

    [Fact]
    public async Task RateLimited429_CarriesTheWaitTelegramNamed_AndNeverTheToken()
    {
        var handler = new RecordingHandler((_, _) => Json(HttpStatusCode.TooManyRequests,
            JsonSerializer.Serialize(new
            {
                ok = false,
                error_code = 429,
                description = "Too Many Requests: retry after 30",
                parameters = new { retry_after = 30 },
            })));
        var sender = CreateSender(handler);

        var error = await Assert.ThrowsAsync<TelegramRateLimitedException>(() =>
            sender.SendMessageAsync(950202, "سلام"));

        Assert.Equal(TelegramDirectMessageErrors.RateLimited, error.Code);
        Assert.Equal(30, error.RetryAfterSeconds);
        Assert.DoesNotContain(_token, error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Success_PassesTheMessageAndTheButtonThrough_WithNoParseMode()
    {
        var handler = new RecordingHandler((_, _) => Json(HttpStatusCode.OK, Message(71)));
        var sender = CreateSender(handler);

        await sender.SendMessageAsync(950202, "plain text");
        await sender.SendWebAppButtonAsync(950202, "plain text", "مشاهده محصول", "https://t.me/jarasapp_bot/shop?startapp=shop_a__p_1");

        Assert.Equal(["sendMessage", "sendMessage"], handler.Requests.Select(request => request.Method));
        using var button = JsonDocument.Parse(handler.Requests[1].Body);
        Assert.Equal("plain text", button.RootElement.GetProperty("text").GetString());
        Assert.False(button.RootElement.TryGetProperty("parse_mode", out _));
    }

    private static TelegramBotSender CreateSender(RecordingHandler handler)
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["TELEGRAM_BOT_TOKEN"] = _token }).Build();
        return new TelegramBotSender(Options.Create(new TelegramBotOptions()), config, new HttpClient(handler));
    }

    private static string Message(int id) => JsonSerializer.Serialize(new { ok = true, result = new { message_id = id, chat = new { id = 950202, type = "private" } } });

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
}
