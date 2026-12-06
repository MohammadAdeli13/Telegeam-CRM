using Microsoft.Net.Http.Headers;
using TelegramCrm.Infrastructure.Storage;

namespace TelegramCrm.Api.Infrastructure;

/// <summary>
/// Adds an attachment variant to the public media route: <c>GET /files/&lt;path&gt;?download=1</c>
/// streams the same image as a download instead of opening it inline.
/// </summary>
/// <remarks>
/// <para>
/// Static files cannot emit <c>Content-Disposition</c>, which is why this shell runs immediately in
/// front of <c>UseStaticFiles</c> with the same storage root and public request path. Every request
/// without <c>download=1</c> (and every non-GET/HEAD request) falls straight through to
/// <see cref="RequestDelegate"/>, so inline headers, ETag/Last-Modified and byte ranges are exactly
/// what they were before.
/// </para>
/// <para>
/// The shell is deliberately thin: all path/type/name decisions live in
/// <see cref="MediaDownload"/> so they can be unit tested without a host. Anything the helper refuses
/// is a bare 404 — never a 500, never a directory listing.
/// </para>
/// </remarks>
public sealed partial class MediaDownloadMiddleware
{
    private const string _downloadQueryKey = "download";
    private const string _downloadQueryValue = "1";
    private const int _bufferSize = 64 * 1024;

    private readonly RequestDelegate _next;
    private readonly string _storageRoot;
    private readonly string _requestPath;
    private readonly ILogger<MediaDownloadMiddleware> _logger;

    public MediaDownloadMiddleware(
        RequestDelegate next,
        string storageRoot,
        string requestPath,
        ILogger<MediaDownloadMiddleware> logger)
    {
        _next = next;
        _storageRoot = storageRoot;
        _requestPath = requestPath;
        _logger = logger;
    }

    public Task InvokeAsync(HttpContext context)
    {
        if (!IsDownloadRequest(context.Request))
        {
            return _next(context);
        }

        var target = MediaDownload.TryResolve(_storageRoot, GetRelativePath(context.Request.Path));
        if (target is null)
        {
            LogRefused(context.Request.Path.Value);
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            return Task.CompletedTask;
        }

        return WriteDownloadAsync(context, target);
    }

    private bool IsDownloadRequest(HttpRequest request)
    {
        // An empty public base ("/") must never turn the whole site into a download route.
        if (_requestPath.Length == 0)
        {
            return false;
        }

        if (!HttpMethods.IsGet(request.Method) && !HttpMethods.IsHead(request.Method))
        {
            return false;
        }

        if (!request.Path.StartsWithSegments(_requestPath, StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        return request.Query.TryGetValue(_downloadQueryKey, out var values) &&
            values.Count == 1 &&
            string.Equals(values[0], _downloadQueryValue, StringComparison.Ordinal);
    }

    private string? GetRelativePath(PathString path)
    {
        var value = path.Value;
        if (value is null || value.Length <= _requestPath.Length)
        {
            return null;
        }

        return value[_requestPath.Length..];
    }

    private async Task WriteDownloadAsync(HttpContext context, MediaDownloadTarget target)
    {
        var response = context.Response;

        FileStream stream;
        try
        {
            stream = new FileStream(
                target.FullPath,
                FileMode.Open,
                FileAccess.Read,
                FileShare.Read,
                _bufferSize,
                FileOptions.Asynchronous | FileOptions.SequentialScan);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // The file vanished or is unreadable between the guard and the open: 404, not 500.
            LogOpenFailed(ex, target.FullPath);
            response.StatusCode = StatusCodes.Status404NotFound;
            return;
        }

        await using (stream)
        {
            response.StatusCode = StatusCodes.Status200OK;
            response.ContentType = target.ContentType;
            response.ContentLength = stream.Length;
            response.Headers[HeaderNames.XContentTypeOptions] = "nosniff";
            response.Headers[HeaderNames.ContentDisposition] =
                $"attachment; filename=\"{target.DownloadFileName}\"";

            // HEAD carries the same headers with no body; range processing stays off, so the whole
            // file is always sent with a 200.
            if (HttpMethods.IsHead(context.Request.Method))
            {
                return;
            }

            try
            {
                await stream.CopyToAsync(response.Body, context.RequestAborted).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is IOException or OperationCanceledException)
            {
                // The response has already started, so the connection is simply closed.
                LogCopyFailed(ex, target.FullPath);
            }
        }
    }

    [LoggerMessage(EventId = 1010, Level = LogLevel.Debug, Message = "Refused media download for {Path}.")]
    private partial void LogRefused(string? path);

    [LoggerMessage(EventId = 1011, Level = LogLevel.Warning, Message = "Media download could not open {Path}.")]
    private partial void LogOpenFailed(Exception exception, string path);

    [LoggerMessage(EventId = 1012, Level = LogLevel.Warning, Message = "Media download was interrupted for {Path}.")]
    private partial void LogCopyFailed(Exception exception, string path);
}
