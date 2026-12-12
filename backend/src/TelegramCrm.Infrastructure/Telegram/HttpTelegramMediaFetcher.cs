using System.Buffers;
using System.Globalization;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using TelegramCrm.Application.Abstractions;

namespace TelegramCrm.Infrastructure.Telegram;

/// <summary>
/// Bot API <c>getFile</c> + <c>/file/</c> transport for channel-ingestion media (v0.4.0-contract §4.3).
/// </summary>
/// <remarks>
/// The host is fixed (<c>api.telegram.org</c>) unless <c>Telegram:ApiBaseUrl</c> overrides it — the override
/// exists so the isolated E2E stack can point every Bot API call at its mock. The token only ever appears in
/// the request URL; it is never logged and never included in an exception message. A 20 s budget and a 10 MiB
/// cap bound the work, and every failure (non-2xx, timeout, malformed JSON, oversized file, missing token)
/// becomes <c>null</c> so the outbox consumer keeps the draft caption-only.
/// </remarks>
public sealed partial class HttpTelegramMediaFetcher : ITelegramMediaFetcher
{
    /// <summary>Hard upper bound for one download; a slow CDN must not hold the outbox batch.</summary>
    public static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(20);

    /// <summary>Largest file the fetcher will buffer.</summary>
    public const long MaxFileBytes = 10L * 1024 * 1024;

    private const string _defaultContentType = "application/octet-stream";

    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    private readonly HttpClient _httpClient;
    private readonly string _apiBaseUrl;
    private readonly string? _botToken;
    private readonly ILogger<HttpTelegramMediaFetcher> _logger;

    public HttpTelegramMediaFetcher(
        HttpClient httpClient,
        IConfiguration configuration,
        IOptions<TelegramBotOptions> options,
        ILogger<HttpTelegramMediaFetcher> logger)
    {
        _httpClient = httpClient;
        _apiBaseUrl = (options.Value.ApiBaseUrl ?? string.Empty).TrimEnd('/');
        if (_apiBaseUrl.Length == 0)
        {
            _apiBaseUrl = "https://api.telegram.org";
        }

        var token = configuration["TELEGRAM_BOT_TOKEN"];
        if (string.IsNullOrWhiteSpace(token))
        {
            token = options.Value.BotToken;
        }

        _botToken = string.IsNullOrWhiteSpace(token) ? null : token;
        _logger = logger;
    }

    public async Task<TelegramMediaFile?> FetchAsync(
        string fileId,
        CancellationToken cancellationToken = default)
    {
        if (_botToken is null)
        {
            LogTokenMissing();
            return null;
        }

        if (string.IsNullOrWhiteSpace(fileId))
        {
            return null;
        }

        string? filePath;
        try
        {
            using var metadata = await _httpClient
                .GetAsync(
                    string.Create(
                        CultureInfo.InvariantCulture,
                        $"{_apiBaseUrl}/bot{_botToken}/getFile?file_id={Uri.EscapeDataString(fileId)}"),
                    cancellationToken)
                .ConfigureAwait(false);

            if (!metadata.IsSuccessStatusCode)
            {
                LogApiRejected((int)metadata.StatusCode, "getFile");
                return null;
            }

            var body = await metadata.Content
                .ReadFromJsonAsync<GetFileResponse>(_json, cancellationToken)
                .ConfigureAwait(false);

            filePath = body is { Ok: true } ? body.Result?.FilePath : null;
            if (string.IsNullOrWhiteSpace(filePath))
            {
                LogApiRejected((int)metadata.StatusCode, "getFile");
                return null;
            }
        }
        catch (OperationCanceledException ex) when (!cancellationToken.IsCancellationRequested)
        {
            LogTransportFailure(ex.GetType().Name);
            return null;
        }
        catch (HttpRequestException ex)
        {
            LogTransportFailure(ex.GetType().Name);
            return null;
        }
        catch (JsonException ex)
        {
            LogTransportFailure(ex.GetType().Name);
            return null;
        }
        catch (NotSupportedException ex)
        {
            LogTransportFailure(ex.GetType().Name);
            return null;
        }

        try
        {
            using var response = await _httpClient
                .GetAsync(
                    string.Create(
                        CultureInfo.InvariantCulture,
                        $"{_apiBaseUrl}/file/bot{_botToken}/{filePath}"),
                    HttpCompletionOption.ResponseHeadersRead,
                    cancellationToken)
                .ConfigureAwait(false);

            if (!response.IsSuccessStatusCode)
            {
                LogApiRejected((int)response.StatusCode, "file");
                return null;
            }

            if (response.Content.Headers.ContentLength is { } length && length > MaxFileBytes)
            {
                LogFileTooLarge(length);
                return null;
            }

            var content = await ReadCappedAsync(response, cancellationToken).ConfigureAwait(false);
            if (content is null)
            {
                return null;
            }

            var contentType = response.Content.Headers.ContentType?.MediaType ?? _defaultContentType;
            return new TelegramMediaFile(content, contentType, ExtensionFor(filePath, contentType));
        }
        catch (OperationCanceledException ex) when (!cancellationToken.IsCancellationRequested)
        {
            LogTransportFailure(ex.GetType().Name);
            return null;
        }
        catch (HttpRequestException ex)
        {
            LogTransportFailure(ex.GetType().Name);
            return null;
        }
    }

    private async Task<byte[]?> ReadCappedAsync(HttpResponseMessage response, CancellationToken cancellationToken)
    {
        await using var stream = await response.Content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
        using var buffer = new MemoryStream();
        var rented = ArrayPool<byte>.Shared.Rent(81920);

        try
        {
            long total = 0;
            int read;
            while ((read = await stream.ReadAsync(rented, cancellationToken).ConfigureAwait(false)) > 0)
            {
                total += read;
                if (total > MaxFileBytes)
                {
                    LogFileTooLarge(total);
                    return null;
                }

                buffer.Write(rented, 0, read);
            }
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(rented);
        }

        return buffer.ToArray();
    }

    private static string ExtensionFor(string filePath, string contentType)
    {
        var extension = Path.GetExtension(filePath);
        if (!string.IsNullOrEmpty(extension) && extension.Length <= 10)
        {
            return extension.TrimStart('.').ToLowerInvariant();
        }

        return contentType switch
        {
            "image/jpeg" => "jpg",
            "image/png" => "png",
            "image/webp" => "webp",
            "video/mp4" => "mp4",
            "application/pdf" => "pdf",
            _ => "bin",
        };
    }

    [LoggerMessage(
        EventId = 2300,
        Level = LogLevel.Warning,
        Message = "Channel media fetch is unavailable: TELEGRAM_BOT_TOKEN is not configured.")]
    private partial void LogTokenMissing();

    [LoggerMessage(
        EventId = 2301,
        Level = LogLevel.Warning,
        Message = "Channel media fetch failed at the transport layer ({FailureType}).")]
    private partial void LogTransportFailure(string failureType);

    [LoggerMessage(
        EventId = 2302,
        Level = LogLevel.Information,
        Message = "Telegram rejected the channel media {Step} call (HTTP {StatusCode}).")]
    private partial void LogApiRejected(int statusCode, string step);

    [LoggerMessage(
        EventId = 2303,
        Level = LogLevel.Warning,
        Message = "Channel media file exceeded the 10 MiB cap (at least {ObservedBytes} bytes).")]
    private partial void LogFileTooLarge(long observedBytes);

    internal sealed record GetFileResponse(
        [property: JsonPropertyName("ok")] bool Ok,
        [property: JsonPropertyName("result")] GetFileResult? Result);

    internal sealed record GetFileResult(
        [property: JsonPropertyName("file_id")] string? FileId,
        [property: JsonPropertyName("file_path")] string? FilePath,
        [property: JsonPropertyName("file_size")] long? FileSize);
}
