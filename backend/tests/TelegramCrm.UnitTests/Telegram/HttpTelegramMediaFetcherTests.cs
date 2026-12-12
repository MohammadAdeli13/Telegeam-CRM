using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using TelegramCrm.Infrastructure.Telegram;

namespace TelegramCrm.UnitTests.Telegram;

/// <summary>
/// v0.4.0 lane B4 — the channel media downloader is the only place that touches an attacker-influenced byte stream
/// (a 10 MiB cap) and a secret (the bot token). Every failure must be a <c>null</c> value so ingestion degrades to a
/// caption-only draft, and an oversized file must be refused before it is buffered.
/// </summary>
public sealed class HttpTelegramMediaFetcherTests
{
    private const string _token = "424242:AAF-media-fetcher-token";
    private const string _baseUrl = "https://telegram.test";

    [Fact]
    public async Task MissingToken_ReturnsNull_AndNeverReachesTelegram()
    {
        var handler = RoutingHandler.Serving("photos/file_1.jpg");
        var fetcher = Build(handler, token: null);

        Assert.Null(await fetcher.FetchAsync("photo-1"));

        Assert.Equal(0, handler.RequestCount);
    }

    [Fact]
    public async Task GetFileRejected_ReturnsNull()
    {
        var handler = RoutingHandler.Rejecting(HttpStatusCode.NotFound);
        var fetcher = Build(handler);

        Assert.Null(await fetcher.FetchAsync("photo-1"));
        Assert.Equal(1, handler.RequestCount);
    }

    [Fact]
    public async Task FileRejected_ReturnsNull()
    {
        var handler = RoutingHandler.Serving("photos/file_1.jpg").RejectFileWith(HttpStatusCode.InternalServerError);
        var fetcher = Build(handler);

        Assert.Null(await fetcher.FetchAsync("photo-1"));
    }

    [Fact]
    public async Task DeclaredLengthAboveTheCap_ReturnsNullWithoutBuffering()
    {
        var handler = RoutingHandler.Serving(
            "photos/file_1.jpg",
            () => new ByteArrayContent(new byte[HttpTelegramMediaFetcher.MaxFileBytes + 1]));
        var fetcher = Build(handler);

        Assert.Null(await fetcher.FetchAsync("photo-1"));
    }

    [Fact]
    public async Task CopyOfUnknownLengthAboveTheCap_ReturnsNullMidStream()
    {
        // No Content-Length at all: the only guard left is the running total, which is exactly the case a lying or
        // streaming CDN produces.
        var handler = RoutingHandler.Serving(
            "photos/file_1.jpg",
            () => new StreamContent(new EndlessStream(HttpTelegramMediaFetcher.MaxFileBytes + 65_536)));
        var fetcher = Build(handler);

        Assert.Null(await fetcher.FetchAsync("photo-1"));
    }

    [Fact]
    public async Task SuccessfulDownload_KeepsTheFilePathExtensionAndContentType()
    {
        var handler = RoutingHandler.Serving(
            "photos/file_42.jpg",
            () => Bytes([1, 2, 3], "image/jpeg"));
        var fetcher = Build(handler);

        var file = await fetcher.FetchAsync("photo-42");

        Assert.NotNull(file);
        Assert.Equal(new byte[] { 1, 2, 3 }, file!.Content);
        Assert.Equal("image/jpeg", file.ContentType);
        Assert.Equal("jpg", file.Extension);
    }

    [Fact]
    public async Task FileWithoutAnExtension_FallsBackToTheContentType()
    {
        var handler = RoutingHandler.Serving(
            "documents/file_7",
            () => Bytes([9], "application/pdf"));
        var fetcher = Build(handler);

        var file = await fetcher.FetchAsync("doc-7");

        Assert.NotNull(file);
        Assert.Equal("pdf", file!.Extension);
        Assert.Equal("application/pdf", file.ContentType);
    }

    private static HttpTelegramMediaFetcher Build(RoutingHandler handler, string? token = _token)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>(StringComparer.Ordinal)
            {
                ["TELEGRAM_BOT_TOKEN"] = token,
            })
            .Build();

        var client = new HttpClient(handler) { Timeout = HttpTelegramMediaFetcher.RequestTimeout };

        return new HttpTelegramMediaFetcher(
            client,
            configuration,
            Options.Create(new TelegramBotOptions { ApiBaseUrl = _baseUrl }),
            NullLogger<HttpTelegramMediaFetcher>.Instance);
    }

    private static ByteArrayContent Bytes(byte[] content, string mediaType)
    {
        var body = new ByteArrayContent(content);
        body.Headers.ContentType = new MediaTypeHeaderValue(mediaType);
        return body;
    }

    /// <summary>Sends the metadata answer for <c>getFile</c> and a body for the files endpoint.</summary>
    private sealed class RoutingHandler : HttpMessageHandler
    {
        private readonly string _filePath;
        private readonly Func<HttpContent>? _fileContent;
        private HttpStatusCode _fileStatus = HttpStatusCode.OK;
        private HttpStatusCode _metadataStatus = HttpStatusCode.OK;

        private RoutingHandler(string filePath, Func<HttpContent>? fileContent)
        {
            _filePath = filePath;
            _fileContent = fileContent;
        }

        public int RequestCount { get; private set; }

        public static RoutingHandler Serving(string filePath, Func<HttpContent>? fileContent = null) =>
            new(filePath, fileContent);

        public static RoutingHandler Rejecting(HttpStatusCode status)
        {
            var handler = new RoutingHandler("photos/file_1.jpg", fileContent: null);
            handler._metadataStatus = status;
            return handler;
        }

        public RoutingHandler RejectFileWith(HttpStatusCode status)
        {
            _fileStatus = status;
            return this;
        }

        protected override Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            CancellationToken cancellationToken)
        {
            RequestCount++;

            if (request.RequestUri!.AbsoluteUri.Contains("/getFile", StringComparison.Ordinal))
            {
                var body = _metadataStatus == HttpStatusCode.OK
                    ? JsonSerializer.Serialize(new { ok = true, result = new { file_id = "x", file_path = _filePath } })
                    : """{"ok":false,"error_code":404,"description":"Bad Request: file not found"}""";

                return Task.FromResult(Json(_metadataStatus, body));
            }

            var response = new HttpResponseMessage(_fileStatus);
            if (_fileStatus == HttpStatusCode.OK && _fileContent is not null)
            {
                response.Content = _fileContent();
            }

            return Task.FromResult(response);
        }

        private static HttpResponseMessage Json(HttpStatusCode status, string body) =>
            new(status) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
    }

    /// <summary>A non-seekable stream of zeros, so <see cref="StreamContent"/> reports no Content-Length.</summary>
    private sealed class EndlessStream : Stream
    {
        private long _remaining;

        public EndlessStream(long length) => _remaining = length;

        public override bool CanRead => true;

        public override bool CanSeek => false;

        public override bool CanWrite => false;

        public override long Length => throw new NotSupportedException();

        public override long Position
        {
            get => throw new NotSupportedException();
            set => throw new NotSupportedException();
        }

        public override int Read(byte[] buffer, int offset, int count)
        {
            var chunk = (int)Math.Min(count, _remaining);
            if (chunk <= 0)
            {
                return 0;
            }

            buffer.AsSpan(offset, chunk).Clear();
            _remaining -= chunk;
            return chunk;
        }

        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
        {
            var chunk = (int)Math.Min(buffer.Length, _remaining);
            if (chunk <= 0)
            {
                return ValueTask.FromResult(0);
            }

            buffer.Span[..chunk].Clear();
            _remaining -= chunk;
            return ValueTask.FromResult(chunk);
        }

        public override void Flush()
        {
        }

        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
