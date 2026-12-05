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
/// Bot API <c>getChat</c> transport behind the on-demand Telegram-handle refresh (W6-3).
/// </summary>
/// <remarks>
/// <para>The bot token is only ever used to build the request URL. It is never logged, never included in an
/// exception message, and never echoed into a response.</para>
/// <para>Fail closed and quietly: a 2.5 s budget, no retry, and every failure — <c>chat not found</c>,
/// <c>403</c>, any non-2xx answer, timeout, cancellation and an unconfigured token — becomes <c>null</c>.
/// The endpoint behind this call answers <c>200</c> with <c>synced: false</c>, because the Mini App must be
/// able to fall back to <c>tg://user?id=…</c> without ever showing an error toast.</para>
/// </remarks>
public sealed partial class HttpTelegramChatLookup : ITelegramChatLookup
{
    /// <summary>Upper bound for one Bot API call; the endpoint is user-facing and must not hang.</summary>
    public static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(2.5);

    private const string _apiBaseUrl = "https://api.telegram.org";

    private static readonly JsonSerializerOptions _json = new() { DefaultIgnoreCondition = JsonIgnoreCondition.Never };

    private readonly HttpClient _httpClient;
    private readonly string? _botToken;
    private readonly ILogger<HttpTelegramChatLookup> _logger;

    public HttpTelegramChatLookup(
        HttpClient httpClient,
        IConfiguration configuration,
        IOptions<TelegramBotOptions> options,
        ILogger<HttpTelegramChatLookup> logger)
    {
        _httpClient = httpClient;

        var token = configuration["TELEGRAM_BOT_TOKEN"];
        if (string.IsNullOrWhiteSpace(token))
        {
            token = options.Value.BotToken;
        }

        _botToken = string.IsNullOrWhiteSpace(token) ? null : token;
        _logger = logger;
    }

    public async Task<string?> GetChatUsernameAsync(
        long telegramUserId,
        CancellationToken cancellationToken = default)
    {
        if (_botToken is null)
        {
            LogTokenMissing();
            return null;
        }

        HttpResponseMessage response;
        try
        {
            response = await _httpClient
                .GetAsync(BuildUrl(telegramUserId), cancellationToken)
                .ConfigureAwait(false);
        }
        catch (OperationCanceledException ex)
        {
            // A timeout and an aborted caller arrive as the same exception type. The interface promises
            // `null` for both (never a throw), so a dead connection can never turn into a 5xx — the caller
            // releases the cooldown slot when its own token was the reason.
            // The request URL carries the token, so only the exception type is logged.
            LogTransportFailure(ex.GetType().Name);
            return null;
        }
        catch (HttpRequestException ex)
        {
            LogTransportFailure(ex.GetType().Name);
            return null;
        }

        using (response)
        {
            if (!response.IsSuccessStatusCode)
            {
                // 400 "chat not found" and 403 "bot was blocked" both land here; both are expected answers.
                LogApiRejected((int)response.StatusCode);
                return null;
            }

            GetChatResponse? body;
            try
            {
                body = await response.Content
                    .ReadFromJsonAsync<GetChatResponse>(_json, cancellationToken)
                    .ConfigureAwait(false);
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

            if (body is not { Ok: true } || string.IsNullOrWhiteSpace(body.Result?.Username))
            {
                LogUsernameMissing(body?.ErrorCode);
                return null;
            }

            // The Bot API already returns a bare handle; strip a defensive '@' when a proxy adds one.
            var username = body.Result.Username.Trim();
            return username.StartsWith('@') ? username[1..] : username;
        }
    }

    private string BuildUrl(long telegramUserId) =>
        string.Create(
            CultureInfo.InvariantCulture,
            $"{_apiBaseUrl}/bot{_botToken}/getChat?chat_id={telegramUserId}");

    [LoggerMessage(
        EventId = 2200,
        Level = LogLevel.Warning,
        Message = "Telegram chat lookup is unavailable: TELEGRAM_BOT_TOKEN is not configured.")]
    private partial void LogTokenMissing();

    [LoggerMessage(
        EventId = 2201,
        Level = LogLevel.Warning,
        Message = "Telegram chat lookup failed at the transport layer ({FailureType}).")]
    private partial void LogTransportFailure(string failureType);

    [LoggerMessage(
        EventId = 2202,
        Level = LogLevel.Information,
        Message = "Telegram chat lookup was rejected by the Bot API (HTTP {StatusCode}).")]
    private partial void LogApiRejected(int statusCode);

    [LoggerMessage(
        EventId = 2203,
        Level = LogLevel.Information,
        Message = "Telegram chat lookup returned no username (error {ErrorCode}).")]
    private partial void LogUsernameMissing(int? errorCode);

    internal sealed record GetChatResponse(
        [property: JsonPropertyName("ok")] bool Ok,
        [property: JsonPropertyName("result")] GetChatResult? Result,
        [property: JsonPropertyName("error_code")] int? ErrorCode,
        [property: JsonPropertyName("description")] string? Description);

    internal sealed record GetChatResult(
        [property: JsonPropertyName("id")] long Id,
        [property: JsonPropertyName("type")] string? Type,
        [property: JsonPropertyName("username")] string? Username);
}
