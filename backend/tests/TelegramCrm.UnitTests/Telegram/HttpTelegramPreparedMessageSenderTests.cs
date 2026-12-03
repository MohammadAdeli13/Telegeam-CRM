using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Telegram;

namespace TelegramCrm.UnitTests.Telegram;

/// <summary>
/// ADR D-W2-3 / R5 — the exact <c>savePreparedInlineMessage</c> wire shape: <c>user_id</c> and
/// <c>result</c> are required, the four <c>allow_*</c> flags are always present, the title is plain text,
/// <c>parse_mode</c> is <c>HTML</c>, the call has no retry, and no failure path can leak the bot token.
/// </summary>
public sealed class HttpTelegramPreparedMessageSenderTests
{
    private const string _token = "123456:AAH-test-bot-token-never-logged";
    private const string _messageText = "<a href=\"https://t.me/Tlgrm_CRM_bot/SHOP?startapp=shop_x\">کیف</a>\n1,000 تومان";
    private const string _articleId = "ps_product_0123456789abcdef0123456789abcdef_20261203";

    private static readonly PreparedInlineMessageCommand _command =
        new(123456789, _articleId, "<b>Raw & plain</b> title", _messageText);

    [Fact]
    public async Task SaveAsync_PostsTheExactFrozenPayload()
    {
        var handler = new RecordingHandler(
            _ => Json(HttpStatusCode.OK, """{"ok":true,"result":{"id":"prepared-1","expiration_date":1796337600}}"""));
        var sender = CreateSender(handler, _token);

        var result = await sender.SaveAsync(_command);

        Assert.Equal("prepared-1", result.PreparedMessageId);
        Assert.Equal(DateTimeOffset.FromUnixTimeSeconds(1796337600), result.ExpiresAt);

        var request = Assert.Single(handler.Requests);
        Assert.Equal($"https://api.telegram.org/bot{_token}/savePreparedInlineMessage", request.Uri);

        using var document = JsonDocument.Parse(request.Body);
        var root = document.RootElement;

        // No extra members, no missing members: the transport serializes only the frozen contract.
        Assert.Equal(
            ["allow_bot_chats", "allow_channel_chats", "allow_group_chats", "allow_user_chats", "result", "user_id"],
            SortedKeys(root));

        Assert.Equal(123456789L, root.GetProperty("user_id").GetInt64());
        Assert.True(root.GetProperty("allow_user_chats").GetBoolean());
        Assert.True(root.GetProperty("allow_bot_chats").GetBoolean());
        Assert.True(root.GetProperty("allow_group_chats").GetBoolean());
        Assert.True(root.GetProperty("allow_channel_chats").GetBoolean());

        var article = root.GetProperty("result");
        Assert.Equal(["id", "input_message_content", "title", "type"], SortedKeys(article));
        Assert.Equal("article", article.GetProperty("type").GetString());
        Assert.Equal(_articleId, article.GetProperty("id").GetString());

        // Title is plain text: it is sent verbatim, never entity-encoded.
        Assert.Equal("<b>Raw & plain</b> title", article.GetProperty("title").GetString());

        var content = article.GetProperty("input_message_content");
        Assert.Equal(["message_text", "parse_mode"], SortedKeys(content));
        Assert.Equal("HTML", content.GetProperty("parse_mode").GetString());
        Assert.Equal(_messageText, content.GetProperty("message_text").GetString());
    }

    [Fact]
    public async Task SaveAsync_WithoutAResultId_IsShareUnavailable_AndDoesNotRetry()
    {
        var handler = new RecordingHandler(_ => Json(HttpStatusCode.OK, """{"ok":true,"result":{}}"""));
        var sender = CreateSender(handler, _token);

        var error = await Assert.ThrowsAsync<DomainException>(() => sender.SaveAsync(_command));

        Assert.Equal("share_unavailable", error.Code);
        Assert.Single(handler.Requests); // no retry
        Assert.DoesNotContain(_token, error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task SaveAsync_WithAnErrorAnswer_IsShareUnavailable_AndDoesNotRetry()
    {
        var handler = new RecordingHandler(_ => Json(
            HttpStatusCode.BadRequest,
            """{"ok":false,"error_code":400,"description":"Bad Request: wrong user_id specified"}"""));
        var sender = CreateSender(handler, _token);

        var error = await Assert.ThrowsAsync<DomainException>(() => sender.SaveAsync(_command));

        Assert.Equal("share_unavailable", error.Code);
        Assert.Single(handler.Requests);
        Assert.DoesNotContain(_token, error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task SaveAsync_WithAServerError_IsShareUnavailable()
    {
        var handler = new RecordingHandler(_ => new HttpResponseMessage(HttpStatusCode.InternalServerError));
        var sender = CreateSender(handler, _token);

        var error = await Assert.ThrowsAsync<DomainException>(() => sender.SaveAsync(_command));

        Assert.Equal("share_unavailable", error.Code);
        Assert.Single(handler.Requests);
    }

    [Fact]
    public async Task SaveAsync_WithATransportFailure_IsShareUnavailable_AndNeverMentionsTheToken()
    {
        var handler = new RecordingHandler(_ => throw new HttpRequestException(
            $"Connection refused while calling https://api.telegram.org/bot{_token}/savePreparedInlineMessage."));
        var sender = CreateSender(handler, _token);

        var error = await Assert.ThrowsAsync<DomainException>(() => sender.SaveAsync(_command));

        Assert.Equal("share_unavailable", error.Code);
        Assert.DoesNotContain(_token, error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task SaveAsync_WithoutAToken_IsShareUnavailable_AndMakesNoRequest()
    {
        var handler = new RecordingHandler(_ => throw new InvalidOperationException("must not be called."));
        var sender = CreateSender(handler, botToken: null);

        var error = await Assert.ThrowsAsync<DomainException>(() => sender.SaveAsync(_command));

        Assert.Equal("share_unavailable", error.Code);
        Assert.Empty(handler.Requests);
    }

    [Fact]
    public void RequestTimeout_IsFiveSeconds()
    {
        Assert.Equal(TimeSpan.FromSeconds(5), HttpTelegramPreparedMessageSender.RequestTimeout);
    }

    private static HttpTelegramPreparedMessageSender CreateSender(HttpMessageHandler handler, string? botToken)
    {
        var settings = new Dictionary<string, string?>(StringComparer.Ordinal);
        if (botToken is not null)
        {
            settings["TELEGRAM_BOT_TOKEN"] = botToken;
        }

        var configuration = new ConfigurationBuilder().AddInMemoryCollection(settings).Build();
        var httpClient = new HttpClient(handler) { Timeout = HttpTelegramPreparedMessageSender.RequestTimeout };

        return new HttpTelegramPreparedMessageSender(
            httpClient,
            configuration,
            Options.Create(new TelegramBotOptions()),
            NullLogger<HttpTelegramPreparedMessageSender>.Instance);
    }

    private static HttpResponseMessage Json(HttpStatusCode statusCode, string body) =>
        new(statusCode)
        {
            Content = new StringContent(body, Encoding.UTF8, "application/json"),
        };

    private static string[] SortedKeys(JsonElement element) =>
        element.EnumerateObject()
            .Select(p => p.Name)
            .OrderBy(n => n, StringComparer.Ordinal)
            .ToArray();

    private sealed class RecordingHandler(Func<HttpRequestMessage, HttpResponseMessage> responder) : HttpMessageHandler
    {
        public List<(string Uri, string Body)> Requests { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            CancellationToken cancellationToken)
        {
            var body = request.Content is null
                ? string.Empty
                : await request.Content.ReadAsStringAsync(cancellationToken);

            Requests.Add((request.RequestUri!.ToString(), body));

            return responder(request);
        }
    }
}
