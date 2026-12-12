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

    // The Bot API answers these three codes for the outcomes we distinguish; spelled out here so the transport
    // stays free of an ASP.NET dependency.
    private const int _httpStatusBadRequest = 400;
    private const int _httpStatusForbidden = 403;
    private const int _httpStatusNotFound = 404;

    private static readonly JsonSerializerOptions _json = new() { DefaultIgnoreCondition = JsonIgnoreCondition.Never };

    private readonly HttpClient _httpClient;
    private readonly string _apiBaseUrl;
    private readonly string? _botToken;
    private readonly ILogger<HttpTelegramChatLookup> _logger;

    public HttpTelegramChatLookup(
        HttpClient httpClient,
        IConfiguration configuration,
        IOptions<TelegramBotOptions> options,
        ILogger<HttpTelegramChatLookup> logger)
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

    /// <summary>
    /// Resolves a channel reference (<c>@handle</c> or numeric id) through <c>getChat</c>, then verifies with
    /// <c>getChatMember</c> that the bot is a creator/administrator allowed to post (v0.4.0-contract §4.4).
    /// </summary>
    /// <remarks>
    /// v0.5.0: the outcome is a value that says <em>which</em> of four things happened — found, not found, not
    /// allowed to post, or «Telegram did not answer» — so the connect endpoint can return
    /// <c>channel_not_found</c> vs <c>channel_permission_denied</c> instead of guessing. Never throws; the
    /// <see cref="TelegramChannelLookupResult.Detail"/> is a non-secret diagnostic code for logs.
    /// </remarks>
    public async Task<TelegramChannelLookupResult> GetChannelInfoAsync(
        string chatReference,
        CancellationToken cancellationToken = default)
    {
        if (_botToken is null)
        {
            LogTokenMissing();
            return TelegramChannelLookupResult.Unavailable("token_missing");
        }

        if (string.IsNullOrWhiteSpace(chatReference))
        {
            return TelegramChannelLookupResult.NotFound("empty_reference");
        }

        // The Bot API identifies the bot by the numeric prefix of its token.
        var botIdPart = _botToken.Split(':', 2)[0];
        if (!long.TryParse(botIdPart, NumberStyles.None, CultureInfo.InvariantCulture, out var botUserId))
        {
            LogTransportFailure("InvalidTokenShape");
            return TelegramChannelLookupResult.Unavailable("InvalidTokenShape");
        }

        var (chat, chatStatus, chatFailure) = await CallAsync<GetChatResponse>(
            string.Create(CultureInfo.InvariantCulture, $"{_apiBaseUrl}/bot{_botToken}/getChat?chat_id={Uri.EscapeDataString(chatReference)}"),
            cancellationToken).ConfigureAwait(false);

        if (chatFailure is not null)
        {
            return TelegramChannelLookupResult.Unavailable(chatFailure);
        }

        if (chat is not { Ok: true, Result: { } channel })
        {
            // 400 "chat not found" is Telegram's answer for a bad handle *and* for a private channel this bot
            // cannot see; both are "there is no such channel for you", which is what the merchant has to fix.
            if (chatStatus is _httpStatusBadRequest or _httpStatusNotFound ||
                chat?.ErrorCode is _httpStatusBadRequest or _httpStatusNotFound)
            {
                LogChannelNotFound(chatReference, chat?.ErrorCode ?? chatStatus);
                return TelegramChannelLookupResult.NotFound($"getChat:{chat?.ErrorCode ?? chatStatus}");
            }

            LogUsernameMissing(chat?.ErrorCode);
            return TelegramChannelLookupResult.Unavailable(chat is null
                ? $"getChat:http_{chatStatus}"
                : $"getChat:error_{chat.ErrorCode}");
        }

        // A group/supergroup is not a channel: posting order/product cards there would be a different product.
        if (channel.Type is { Length: > 0 } chatType &&
            !string.Equals(chatType, "channel", StringComparison.OrdinalIgnoreCase))
        {
            LogChannelNotFound(chatReference, null);
            return TelegramChannelLookupResult.NotFound($"getChat:type_{chatType}");
        }

        var (member, memberStatus, memberFailure) = await CallAsync<GetChatMemberResponse>(
            string.Create(CultureInfo.InvariantCulture, $"{_apiBaseUrl}/bot{_botToken}/getChatMember?chat_id={channel.Id}&user_id={botUserId}"),
            cancellationToken).ConfigureAwait(false);

        if (memberFailure is not null)
        {
            return TelegramChannelLookupResult.Unavailable(memberFailure);
        }

        if (member is not { Ok: true, Result: { } membership })
        {
            // 400/403 here means the bot is not in the channel or is banned from it: a permission problem the
            // merchant can fix, not a "channel does not exist" one.
            if (memberStatus is _httpStatusBadRequest or _httpStatusForbidden ||
                member?.ErrorCode is _httpStatusBadRequest or _httpStatusForbidden)
            {
                var detail = $"getChatMember:{member?.ErrorCode ?? memberStatus}";
                LogNotAdmin(detail);
                return TelegramChannelLookupResult.NotAdmin(detail);
            }

            LogUsernameMissing(member?.ErrorCode);
            return TelegramChannelLookupResult.Unavailable(member is null
                ? $"getChatMember:http_{memberStatus}"
                : $"getChatMember:error_{member.ErrorCode}");
        }

        var status = membership.Status?.Trim().ToLowerInvariant();
        var canPost = status == "creator" ||
            (status == "administrator" && membership.CanPostMessages == true);
        if (!canPost)
        {
            LogNotAdmin(status ?? "unknown");
            return TelegramChannelLookupResult.NotAdmin(status ?? "unknown");
        }

        var username = channel.Username?.Trim();
        if (!string.IsNullOrEmpty(username) && username.StartsWith('@'))
        {
            username = username[1..];
        }

        var title = string.IsNullOrWhiteSpace(channel.Title)
            ? string.IsNullOrWhiteSpace(username) ? chatReference : username!
            : channel.Title!;

        return TelegramChannelLookupResult.Found(
            new TelegramChannelInfo(channel.Id, string.IsNullOrEmpty(username) ? null : username, title, CanPostMessages: true));
    }

    /// <summary>
    /// Re-verifies at publish time that the bot may still post in the channel (v0.4.0-contract §5.2). Rights can be
    /// revoked after linking, so the answer is read fresh on every publish; any failure is <c>false</c>.
    /// </summary>
    public async Task<bool> GetChatMemberAsync(long chatId, CancellationToken cancellationToken = default)
    {
        if (_botToken is null)
        {
            LogTokenMissing();
            return false;
        }

        var botIdPart = _botToken.Split(':', 2)[0];
        if (!long.TryParse(botIdPart, NumberStyles.None, CultureInfo.InvariantCulture, out var botUserId))
        {
            LogTransportFailure("InvalidTokenShape");
            return false;
        }

        var member = await GetJsonAsync<GetChatMemberResponse>(
            string.Create(CultureInfo.InvariantCulture, $"{_apiBaseUrl}/bot{_botToken}/getChatMember?chat_id={chatId}&user_id={botUserId}"),
            cancellationToken).ConfigureAwait(false);

        if (member is not { Ok: true, Result: { } membership })
        {
            LogUsernameMissing(member?.ErrorCode);
            return false;
        }

        var status = membership.Status?.Trim().ToLowerInvariant();
        var canPost = status == "creator" ||
            (status == "administrator" && membership.CanPostMessages == true);
        if (!canPost)
        {
            LogNotAdmin(status ?? "unknown");
        }

        return canPost;
    }

    /// <summary>
    /// One Bot API GET. Every failure is a value — the status code when the API answered, the exception type when
    /// it did not — so a caller can tell "there is no such chat" from "Telegram never replied".
    /// </summary>
    private async Task<(T? Body, int? StatusCode, string? FailureType)> CallAsync<T>(
        string url,
        CancellationToken cancellationToken)
        where T : class
    {
        try
        {
            using var response = await _httpClient.GetAsync(url, cancellationToken).ConfigureAwait(false);
            if (!response.IsSuccessStatusCode)
            {
                LogApiRejected((int)response.StatusCode);
                return (null, (int)response.StatusCode, null);
            }

            var body = await response.Content
                .ReadFromJsonAsync<T>(_json, cancellationToken)
                .ConfigureAwait(false);
            return (body, (int)response.StatusCode, null);
        }
        catch (OperationCanceledException ex)
        {
            LogTransportFailure(ex.GetType().Name);
            return (null, null, ex.GetType().Name);
        }
        catch (HttpRequestException ex)
        {
            LogTransportFailure(ex.GetType().Name);
            return (null, null, ex.GetType().Name);
        }
        catch (JsonException ex)
        {
            LogTransportFailure(ex.GetType().Name);
            return (null, null, ex.GetType().Name);
        }
        catch (NotSupportedException ex)
        {
            LogTransportFailure(ex.GetType().Name);
            return (null, null, ex.GetType().Name);
        }
    }

    private async Task<T?> GetJsonAsync<T>(string url, CancellationToken cancellationToken)
        where T : class =>
        (await CallAsync<T>(url, cancellationToken).ConfigureAwait(false)).Body;

    [LoggerMessage(
        EventId = 2205,
        Level = LogLevel.Information,
        Message = "Telegram channel lookup found no such channel for reference '{ChatReference}' (code {StatusCode}).")]
    private partial void LogChannelNotFound(string chatReference, int? statusCode);

    [LoggerMessage(
        EventId = 2204,
        Level = LogLevel.Information,
        Message = "Bot is not a channel administrator with posting rights (status '{Status}').")]
    private partial void LogNotAdmin(string status);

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
        [property: JsonPropertyName("username")] string? Username,
        [property: JsonPropertyName("title")] string? Title);

    internal sealed record GetChatMemberResponse(
        [property: JsonPropertyName("ok")] bool Ok,
        [property: JsonPropertyName("result")] GetChatMemberResult? Result,
        [property: JsonPropertyName("error_code")] int? ErrorCode,
        [property: JsonPropertyName("description")] string? Description);

    internal sealed record GetChatMemberResult(
        [property: JsonPropertyName("status")] string? Status,
        [property: JsonPropertyName("can_post_messages")] bool? CanPostMessages);
}
