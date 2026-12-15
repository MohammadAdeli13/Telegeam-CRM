using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Options;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Domain.Exceptions;
using TelegramCrm.Infrastructure.Telegram;

namespace TelegramCrm.UnitTests.Telegram;

public sealed class TelegramBotSenderChannelTests
{
    private const string _token = "123456:transport-test-token";
    private const string _caption = "<b>title &amp; price</b>\n<a href=\"https://example.test/p\">open</a>";
    private const string _overflow = "<blockquote><b>مشخصات</b>\n• <b>جنس:</b> کتان</blockquote>";

    [Fact]
    public async Task Album_UploadsStreamsAndSendsEscapedCaptionThenTheHtmlFollowUp()
    {
        var handler = new RecordingHandler((_, index) => index == 0
            ? Json(HttpStatusCode.OK, """{"ok":true,"result":[{"message_id":11,"chat":{"id":-100123,"type":"channel","title":"shop"}},{"message_id":12,"chat":{"id":-100123,"type":"channel","title":"shop"}}]}""")
            : Json(HttpStatusCode.OK, Message(13)));
        var sender = CreateSender(handler);
        var photos = new[] { Photo("one.png", [1, 2, 3, 4]), Photo("two.png", [5, 6, 7]) };

        var result = await sender.SendChannelPostAsync("@channel", _caption, _overflow, photos);

        Assert.Equal(11, result.MessageId);
        Assert.Equal(2, result.MediaCount);
        Assert.Equal(2, handler.Requests.Count);
        Assert.Equal("sendMediaGroup", handler.Requests[0].Method);
        var media = ReadMedia(handler.Requests[0].Body);
        Assert.Equal(_caption, media[0].GetProperty("caption").GetString());
        Assert.Equal("Html", media[0].GetProperty("parse_mode").GetString(), ignoreCase: true);
        Assert.Contains("one.png", handler.Requests[0].Body);
        Assert.True(handler.Requests[0].Bytes.AsSpan().IndexOf(new byte[] { 1, 2, 3, 4 }) >= 0);
        Assert.True(handler.Requests[0].Bytes.AsSpan().IndexOf(new byte[] { 5, 6, 7 }) >= 0);

        // The follow-up is HTML too (v0.4.1-contract §A.6): one message, the composer's block grammar, not chunked text.
        Assert.Equal("sendMessage", handler.Requests[1].Method);
        using var followUp = JsonDocument.Parse(handler.Requests[1].Body);
        Assert.Equal("Html", followUp.RootElement.GetProperty("parse_mode").GetString(), ignoreCase: true);
        Assert.Equal(_overflow, followUp.RootElement.GetProperty("text").GetString());
    }

    [Fact]
    public async Task SinglePhoto_UploadsBytesAndUsesTheCaptionAsHtml()
    {
        var handler = new RecordingHandler((_, _) => Json(HttpStatusCode.OK, Message(21)));
        var sender = CreateSender(handler);

        var result = await sender.SendChannelPostAsync("@channel", _caption, string.Empty, [Photo("one.png", [9, 8, 7])]);

        Assert.Equal(21, result.MessageId);
        Assert.Equal(1, result.MediaCount);
        Assert.Single(handler.Requests);
        Assert.Equal("sendPhoto", handler.Requests[0].Method);
        Assert.Contains("<b>title &amp; price</b>", handler.Requests[0].Body, StringComparison.Ordinal);
        Assert.Contains("name=parse_mode", handler.Requests[0].Body, StringComparison.Ordinal);
        Assert.Contains("Html", handler.Requests[0].Body, StringComparison.Ordinal);
        Assert.True(handler.Requests[0].Bytes.AsSpan().IndexOf(new byte[] { 9, 8, 7 }) >= 0);
    }

    [Fact]
    public async Task TextOnly_SendsTheComposedBodyWithHtmlParseMode_AndNeverSplitsIt()
    {
        // The composer already measured the body and, when it did not fit, produced a caption plus one follow-up. The
        // transport therefore sends exactly what it is handed — a second, invisible splitter here is how v0.4.0 produced
        // captions whose markup had been cut in half.
        var handler = new RecordingHandler((_, index) => Json(HttpStatusCode.OK, Message(index + 31)));
        var sender = CreateSender(handler);
        var body = $"<b>محصول</b>\n<blockquote><b>قیمت: ۵۰۰٬۰۰۰ تومان</b></blockquote>\n\n{_overflow}";

        var result = await sender.SendChannelPostAsync("@channel", body, _overflow, []);

        Assert.Equal(31, result.MessageId);
        Assert.Equal(0, result.MediaCount);
        Assert.Equal(["sendMessage", "sendMessage"], handler.Requests.Select(request => request.Method));

        using var post = JsonDocument.Parse(handler.Requests[0].Body);
        Assert.Equal("Html", post.RootElement.GetProperty("parse_mode").GetString(), ignoreCase: true);
        Assert.Equal(body, post.RootElement.GetProperty("text").GetString());

        using var overflow = JsonDocument.Parse(handler.Requests[1].Body);
        Assert.Equal("Html", overflow.RootElement.GetProperty("parse_mode").GetString(), ignoreCase: true);
        Assert.Equal(_overflow, overflow.RootElement.GetProperty("text").GetString());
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

        var error = await Assert.ThrowsAsync<DomainException>(() =>
            sender.SendChannelPostAsync("@channel", _caption, string.Empty, []));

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

        var error = await Assert.ThrowsAsync<DomainException>(() =>
            sender.SendChannelPostAsync("@channel", _caption, _overflow, [Photo("one.png", [1])]));

        Assert.Equal("channel_partial_send_failed", error.Code);
        Assert.DoesNotContain(_token, error.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("secret upstream", error.Message, StringComparison.Ordinal);
        Assert.Equal(["sendPhoto", "sendMessage"], handler.Requests.Select(request => request.Method));
    }

    [Fact]
    public async Task FollowUpAndItsEdit_CarryTheRequestedParseMode()
    {
        // §A.6: the overflow and its rewrite are plain text only when the caller says so; the default is HTML, so a
        // composer block can never be delivered as literal markup.
        var handler = new RecordingHandler((_, _) => Json(HttpStatusCode.OK, Message(51)));
        var sender = CreateSender(handler);

        await sender.SendChannelFollowUpAsync(-100123, _overflow);
        await sender.SendChannelFollowUpAsync(-100123, "plain", TelegramParseMode.None);
        await sender.EditChannelFollowUpAsync(-100123, 51, _overflow);

        using var html = JsonDocument.Parse(handler.Requests[0].Body);
        Assert.Equal("Html", html.RootElement.GetProperty("parse_mode").GetString(), ignoreCase: true);

        using var plain = JsonDocument.Parse(handler.Requests[1].Body);
        Assert.False(plain.RootElement.TryGetProperty("parse_mode", out _));

        // EditMessageText is an edit, not a send: the URL segment names the method.
        Assert.Equal("editMessageText", handler.Requests[2].Method);
        using var edit = JsonDocument.Parse(handler.Requests[2].Body);
        Assert.Equal("Html", edit.RootElement.GetProperty("parse_mode").GetString(), ignoreCase: true);
        Assert.Equal(_overflow, edit.RootElement.GetProperty("text").GetString());
    }

    [Fact]
    public async Task ComposedCaption_FitsTheMediaCeiling_SoTheTransportNeverHasToTrimIt()
    {
        var caption = Compose();

        Assert.True(
            caption.VisibleLength <= ChannelPublishCaptionBuilder.MaxMediaCaptionLength,
            $"the composer produced {caption.VisibleLength} visible characters");
        Assert.Equal(ChannelPostCaption.VisibleLength(caption.Html), caption.VisibleLength);
    }

    private static ChannelPublishCaption Compose()
    {
        var specifications = Enumerable.Range(1, 30)
            .Select(i => new TelegramCrm.Application.Common.ProductSpecificationDto(
                $"Spec {i}", "", [$"selected 🧪 <& option {i}"]))
            .ToArray();

        return ChannelPostCaption.Compose(
            new ProductCaptionInput(
                "Complete title",
                "۱۰۰۰ تومان",
                CompareAtLabel: null,
                IsSoldOut: false,
                specifications,
                string.Concat(Enumerable.Repeat("Long description 🛠️ <&. ", 300)),
                "https://example.test/product",
                ChannelCaptionLabels.Persian),
            ChannelPublishCaptionBuilder.MaxMediaCaptionLength);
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
