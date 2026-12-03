using System.Globalization;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Infrastructure.Telegram;

/// <summary>
/// Bot API <c>savePreparedInlineMessage</c> transport (ADR D-W2-3). <c>Telegram.Bot</c> 22.0.0 exposes no
/// binding for that method, so this class owns the JSON wire shape itself.
/// </summary>
/// <remarks>
/// <para>The bot token is only ever used to build the request URL. It is never logged, never included in an
/// exception message, and never echoed into a response.</para>
/// <para>Fail closed, once: a 5 s timeout, no retry, and every failure surfaces as <c>share_unavailable</c>
/// so the client takes its silent legacy fallback (a share button must never show an error toast).</para>
/// </remarks>
public sealed partial class HttpTelegramPreparedMessageSender : ITelegramPreparedMessageSender
{
    /// <summary>Upper bound for one Bot API call; the endpoint is user-facing and must not hang.</summary>
    public static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(5);

    private const string _apiBaseUrl = "https://api.telegram.org";

    private static readonly JsonSerializerOptions _json = new()
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.Never,
    };

    private readonly HttpClient _httpClient;
    private readonly string? _botToken;
    private readonly ILogger<HttpTelegramPreparedMessageSender> _logger;

    public HttpTelegramPreparedMessageSender(
        HttpClient httpClient,
        IConfiguration configuration,
        IOptions<TelegramBotOptions> options,
        ILogger<HttpTelegramPreparedMessageSender> logger)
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

    public async Task<PreparedInlineMessageResult> SaveAsync(
        PreparedInlineMessageCommand command,
        CancellationToken cancellationToken = default)
    {
        if (_botToken is null)
        {
            LogTokenMissing();
            throw Unavailable("The Telegram Bot API token is not configured.");
        }

        var payload = new SavePreparedInlineMessagePayload(
            command.TargetUserId,
            new PreparedInlineResultPayload(
                "article",
                command.ArticleId,
                command.Title,
                new PreparedInlineMessageContentPayload(command.MessageTextHtml, "HTML")),
            AllowUserChats: true,
            AllowBotChats: true,
            AllowGroupChats: true,
            AllowChannelChats: true);

        HttpResponseMessage response;
        try
        {
            response = await _httpClient
                .PostAsJsonAsync(BuildUrl(), payload, _json, cancellationToken)
                .ConfigureAwait(false);
        }
        catch (OperationCanceledException ex) when (!cancellationToken.IsCancellationRequested)
        {
            // The request URL carries the token, so only the exception type is logged.
            LogTransportFailure(ex.GetType().Name);
            throw Unavailable("The Telegram Bot API call timed out.");
        }
        catch (HttpRequestException ex)
        {
            LogTransportFailure(ex.GetType().Name);
            throw Unavailable("The Telegram Bot API is unreachable.");
        }

        using (response)
        {
            if (!response.IsSuccessStatusCode)
            {
                LogApiRejected((int)response.StatusCode, null);
                throw Unavailable("The Telegram Bot API rejected the prepared message.");
            }

            var body = await response.Content
                .ReadFromJsonAsync<SavePreparedInlineMessageResponse>(_json, cancellationToken)
                .ConfigureAwait(false);

            if (body is not { Ok: true } || body.Result?.Id is not { Length: > 0 } preparedMessageId)
            {
                LogApiRejected((int)response.StatusCode, body?.ErrorCode);
                throw Unavailable("The Telegram Bot API returned no prepared message id.");
            }

            DateTimeOffset? expiresAt = body.Result.ExpirationDate is { } unixSeconds
                ? DateTimeOffset.FromUnixTimeSeconds(unixSeconds)
                : null;

            return new PreparedInlineMessageResult(preparedMessageId, expiresAt);
        }
    }

    private string BuildUrl() =>
        string.Create(CultureInfo.InvariantCulture, $"{_apiBaseUrl}/bot{_botToken}/savePreparedInlineMessage");

    private static DomainException Unavailable(string message) =>
        new(_shareUnavailableCode, message);

    /// <summary>Kept identical to the service's code so the middleware maps every cause to 503.</summary>
    private const string _shareUnavailableCode = "share_unavailable";

    [LoggerMessage(
        EventId = 2100,
        Level = LogLevel.Warning,
        Message = "Prepared-share is unavailable: TELEGRAM_BOT_TOKEN is not configured.")]
    private partial void LogTokenMissing();

    [LoggerMessage(
        EventId = 2101,
        Level = LogLevel.Warning,
        Message = "Telegram Bot API prepared-message call failed at the transport layer ({FailureType}).")]
    private partial void LogTransportFailure(string failureType);

    [LoggerMessage(
        EventId = 2102,
        Level = LogLevel.Warning,
        Message = "Telegram Bot API rejected savePreparedInlineMessage (HTTP {StatusCode}, error {ErrorCode}).")]
    private partial void LogApiRejected(int statusCode, int? errorCode);

    internal sealed record SavePreparedInlineMessagePayload(
        [property: JsonPropertyName("user_id")] long UserId,
        [property: JsonPropertyName("result")] PreparedInlineResultPayload Result,
        [property: JsonPropertyName("allow_user_chats")] bool AllowUserChats,
        [property: JsonPropertyName("allow_bot_chats")] bool AllowBotChats,
        [property: JsonPropertyName("allow_group_chats")] bool AllowGroupChats,
        [property: JsonPropertyName("allow_channel_chats")] bool AllowChannelChats);

    internal sealed record PreparedInlineResultPayload(
        [property: JsonPropertyName("type")] string Type,
        [property: JsonPropertyName("id")] string Id,
        [property: JsonPropertyName("title")] string Title,
        [property: JsonPropertyName("input_message_content")] PreparedInlineMessageContentPayload InputMessageContent);

    internal sealed record PreparedInlineMessageContentPayload(
        [property: JsonPropertyName("message_text")] string MessageText,
        [property: JsonPropertyName("parse_mode")] string ParseMode);

    internal sealed record SavePreparedInlineMessageResponse(
        [property: JsonPropertyName("ok")] bool Ok,
        [property: JsonPropertyName("result")] PreparedInlineMessageApiResult? Result,
        [property: JsonPropertyName("error_code")] int? ErrorCode,
        [property: JsonPropertyName("description")] string? Description);

    internal sealed record PreparedInlineMessageApiResult(
        [property: JsonPropertyName("id")] string? Id,
        [property: JsonPropertyName("expiration_date")] long? ExpirationDate);
}
