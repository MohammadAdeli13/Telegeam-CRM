using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Options;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Telegram;

namespace TelegramCrm.UnitTests.Telegram;

public sealed class TelegramBotSenderChannelTests
{
    private const string _token = "123456:transport-test-token";
    private const string _caption = "<b>title &amp; price</b>\n<a href=\"https://example.test/p\">open</a>";

    [Fact]
    public async Task Album_UploadsStreamsAndSendsEscapedCaptionThenCompleteFollowupText()
    {
        var handler = new RecordingHandler((request, index) => index == 0
            ? Json(HttpStatusCode.OK, """{"ok":true,"result":[{"message_id":11,"chat":{"id":-100123,"type":"channel","title":"shop"}},{"message_id":12,"chat":{"id":-100123,"type":"channel","title":"shop"}}]}""")
            : Json(HttpStatusCode.OK, Message(13)));
        var sender = CreateSender(handler);
        var specifications = Enumerable.Range(1, 30)
            .Select(i => new TelegramCrm.Application.Common.ProductSpecificationDto(
                $"Spec {i}", "", [$"selected 🧪 <& option {i}"]))
            .ToArray();
        var longDescription = string.Concat(Enumerable.Repeat("Long description 🛠️ <&. ", 300));
        var expected = TelegramCrm.Application.Merchant.ChannelPostCaption.BuildBody(
            "Complete title",
            "1000",
            compareAtLabel: null,
            specifications,
            longDescription,
            "https://example.test/product",
            "open",
            TelegramCrm.Application.Merchant.ChannelPublishCaptionBuilder.MaxTextCaptionLength).Text;
        var photos = new[] { Photo("one.png", [1, 2, 3, 4]), Photo("two.png", [5, 6, 7]) };

        var result = await sender.SendChannelPostAsync("@channel", _caption, expected, true, photos);

        Assert.Equal(11, result.MessageId);
        Assert.Equal(2, result.MediaCount);
        Assert.True(handler.Requests.Count > 2);
        Assert.Equal("sendMediaGroup", handler.Requests[0].Method);
        var media = ReadMedia(handler.Requests[0].Body);
        Assert.Equal(_caption, media[0].GetProperty("caption").GetString());
        Assert.Equal("Html", media[0].GetProperty("parse_mode").GetString(), ignoreCase: true);
        Assert.Contains("one.png", handler.Requests[0].Body);
        Assert.True(handler.Requests[0].Bytes.AsSpan().IndexOf(new byte[] { 1, 2, 3, 4 }) >= 0);
        Assert.True(handler.Requests[0].Bytes.AsSpan().IndexOf(new byte[] { 5, 6, 7 }) >= 0);
        Assert.True(_caption.Length <= 1024);
        var followups = handler.Requests.Skip(1).Select(request =>
        {
            Assert.Equal("sendMessage", request.Method);
            using var document = JsonDocument.Parse(request.Body);
            Assert.False(document.RootElement.TryGetProperty("parse_mode", out _));
            var text = document.RootElement.GetProperty("text").GetString()!;
            Assert.True(text.EnumerateRunes().Count() <= 4096);
            return text;
        });
        Assert.Equal(expected, string.Concat(followups));
        Assert.Contains("Spec 11: selected 🧪 <& option 11", expected, StringComparison.Ordinal);
        Assert.Contains("Spec 30: selected 🧪 <& option 30", expected, StringComparison.Ordinal);
        Assert.Contains("Long description 🛠️ <&.", expected, StringComparison.Ordinal);
        Assert.Contains("parse_mode", handler.Requests[0].Body);
        Assert.Contains("html", handler.Requests[0].Body.ToLowerInvariant());
    }

    [Fact]
    public async Task SinglePhoto_UploadsBytesAndUsesCaption()
    {
        var handler = new RecordingHandler((_, _) => Json(HttpStatusCode.OK, Message(21)));
        var sender = CreateSender(handler);

        var result = await sender.SendChannelPostAsync("@channel", _caption, "complete text", true, [Photo("one.png", [9, 8, 7])]);

        Assert.Equal(21, result.MessageId);
        Assert.Equal(1, result.MediaCount);
        Assert.Equal("sendPhoto", handler.Requests[0].Method);
        Assert.Contains("<b>title &amp; price</b>", handler.Requests[0].Body);
        Assert.True(handler.Requests[0].Bytes.AsSpan().IndexOf(new byte[] { 9, 8, 7 }) >= 0);
    }

    [Fact]
    public async Task TextOnly_SendsAllScalarsInBoundedPlainTextChunks()
    {
        var handler = new RecordingHandler((_, index) => Json(HttpStatusCode.OK, Message(index + 31)));
        var sender = CreateSender(handler);
        var text = string.Concat(Enumerable.Repeat("🙂<tag>&", 700));

        var result = await sender.SendChannelPostAsync("@channel", _caption, text, false, []);

        Assert.Equal(31, result.MessageId);
        Assert.True(handler.Requests.Count > 1);
        var chunks = handler.Requests.Select(request =>
        {
            Assert.Equal("sendMessage", request.Method);
            using var document = JsonDocument.Parse(request.Body);
            Assert.False(document.RootElement.TryGetProperty("parse_mode", out _));
            var chunk = document.RootElement.GetProperty("text").GetString()!;
            Assert.True(chunk.EnumerateRunes().Count() <= 4096);
            return chunk;
        });
        Assert.Equal(text, string.Concat(chunks));
    }

    [Theory]
    [InlineData(400, "Bad Request: chat not found", "channel_permission_denied")]
    [InlineData(403, "Forbidden", "channel_permission_denied")]
    [InlineData(429, "Too Many Requests: upstream-secret-body", "channel_send_failed")]
    public async Task BotApiErrors_MapWithoutLeaking_tokenOrRawBody(int status, string description, string code)
    {
        var handler = new RecordingHandler((_, _) => Json((HttpStatusCode)status,
            JsonSerializer.Serialize(new { ok = false, error_code = status, description })));
        var sender = CreateSender(handler);

        var error = await Assert.ThrowsAsync<DomainException>(() => sender.SendChannelPostAsync("@channel", _caption, "text", false, []));

        Assert.Equal(code, error.Code);
        Assert.DoesNotContain(_token, error.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(description, error.Message, StringComparison.Ordinal);
        Assert.Single(handler.Requests);
    }

    [Fact]
    public async Task FollowupFailure_IsReportedAsPartialWithoutRetryingTheMediaPost()
    {
        var handler = new RecordingHandler((_, index) => index == 0
            ? Json(HttpStatusCode.OK, Message(41))
            : Json(HttpStatusCode.TooManyRequests, """{"ok":false,"error_code":429,"description":"secret upstream body"}"""));
        var sender = CreateSender(handler);

        var error = await Assert.ThrowsAsync<DomainException>(() => sender.SendChannelPostAsync("@channel", _caption, "full", true, [Photo("one.png", [1])]));

        Assert.Equal("channel_partial_send_failed", error.Code);
        Assert.DoesNotContain(_token, error.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("secret upstream", error.Message, StringComparison.Ordinal);
        Assert.Equal(["sendPhoto", "sendMessage"], handler.Requests.Select(request => request.Method));
    }

    private static TelegramBotSender CreateSender(RecordingHandler handler)
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["TELEGRAM_BOT_TOKEN"] = _token }).Build();
        return new TelegramBotSender(Options.Create(new TelegramBotOptions()), config, new HttpClient(handler));
    }

    private static ChannelPhoto Photo(string name, byte[] bytes) => new(name, new MemoryStream(bytes));

    private static JsonElement[] ReadMedia(string multipartBody)
    {
        var boundary = multipartBody[..multipartBody.IndexOf("\r\n", StringComparison.Ordinal)];
        foreach (var part in multipartBody.Split(boundary, StringSplitOptions.RemoveEmptyEntries))
        {
            var contentStart = part.IndexOf("\r\n\r\n", StringComparison.Ordinal);
            if (contentStart < 0)
            {
                continue;
            }
            var content = part[(contentStart + 4)..].TrimEnd('\r', '\n', '-');
            try
            {
                using var document = JsonDocument.Parse(content);
                if (document.RootElement.ValueKind == JsonValueKind.Array)
                {
                    return document.RootElement.EnumerateArray().Select(element => element.Clone()).ToArray();
                }
            }
            catch (JsonException)
            {
                // Other multipart sections contain photo bytes or regular scalar form fields.
            }
        }
        throw new Xunit.Sdk.XunitException("The sendMediaGroup multipart request did not contain a media array.");
    }

    private static string Message(int id) => JsonSerializer.Serialize(new { ok = true, result = new { message_id = id, chat = new { id = -100123, type = "channel", title = "shop" } } });

    private static HttpResponseMessage Json(HttpStatusCode status, string content) => new(status)
    {
        Content = new StringContent(content, Encoding.UTF8, "application/json"),
    };

    private sealed class RecordingHandler(Func<HttpRequestMessage, int, HttpResponseMessage> responder) : HttpMessageHandler
    {
        public List<(string Method, string Body, byte[] Bytes)> Requests { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var bytes = request.Content is null ? [] : await request.Content.ReadAsByteArrayAsync(cancellationToken);
            var body = Encoding.UTF8.GetString(bytes);
            var index = Requests.Count;
            Requests.Add((request.RequestUri!.AbsolutePath.Split('/').Last(), body, bytes));
            return responder(request, index);
        }
    }
}
