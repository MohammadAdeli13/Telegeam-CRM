using System.Globalization;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Telegram.Bot;
using Telegram.Bot.Exceptions;
using Telegram.Bot.Types;
using Telegram.Bot.Types.Enums;
using Telegram.Bot.Types.ReplyMarkups;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Application.Telegram;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.Infrastructure.Telegram;

/// <summary>
/// Sends outbound Telegram notifications through the official <c>Telegram.Bot</c> client
/// using the single platform <c>TELEGRAM_BOT_TOKEN</c>.
/// </summary>
public sealed partial class TelegramBotSender : ITelegramBotSender
{
    private readonly Lazy<TelegramBotClient> _client;
    private readonly ILogger<TelegramBotSender> _logger;

    /// <summary>
    /// Bot API JSON is snake_case (<c>inline_keyboard</c>, <c>callback_data</c>), while Telegram.Bot's types are
    /// PascalCase and carry no naming attributes. Deserialising with the default options therefore binds <em>nothing</em>
    /// and yields an empty keyboard — the v0.4.0 §1.3.1 defect, where the buttons were built and queued but never shown.
    /// </summary>
    private static readonly JsonSerializerOptions _markupJson = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        PropertyNameCaseInsensitive = true,
    };

    public TelegramBotSender(
        IOptions<TelegramBotOptions> options,
        IConfiguration configuration,
        HttpClient? httpClient = null,
        ILogger<TelegramBotSender>? logger = null)
    {
        _logger = logger ?? NullLogger<TelegramBotSender>.Instance;
        var token = configuration["TELEGRAM_BOT_TOKEN"];
        if (string.IsNullOrWhiteSpace(token))
        {
            token = options.Value.BotToken;
        }

        _client = new Lazy<TelegramBotClient>(() =>
        {
            if (string.IsNullOrWhiteSpace(token))
            {
                throw new InvalidOperationException("TELEGRAM_BOT_TOKEN is not configured.");
            }

            // The Bot API host is configurable so the isolated E2E stack can point every call at its mock
            // (Telegram__ApiBaseUrl). Ignoring it here sent every send to api.telegram.org even when the
            // deployment explicitly configured a gateway, which the other Bot API callers already honour.
            var baseUrl = configuration["Telegram:ApiBaseUrl"];
            if (string.IsNullOrWhiteSpace(baseUrl))
            {
                baseUrl = options.Value.ApiBaseUrl;
            }

            var clientOptions = new TelegramBotClientOptions(token, baseUrl?.TrimEnd('/'));
            return new TelegramBotClient(clientOptions, httpClient);
        });
    }

    public async Task SendMessageAsync(long chatId, string text, CancellationToken cancellationToken = default)
    {
        // Every direct message leaves through the same sanitized gate as the channel sends: the Bot API exception
        // carries the request URL (which contains the bot token) and an upstream body that must never reach a log or
        // an outbox row. Callers get a stable code instead (v0.6.1 §3: structured 403/429/400 handling).
        try
        {
            await _client.Value
                .SendMessage(chatId: chatId, text: text, cancellationToken: cancellationToken)
                .ConfigureAwait(false);
        }
        catch (ApiRequestException exception)
        {
            LogApiRequestRejected(chatId, exception.ErrorCode, TelegramErrorSummary.Sanitize(exception.Message));
            throw TelegramDirectMessageErrors.MapApiFailure(exception);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw TelegramDirectMessageErrors.Transient();
        }
        catch (RequestException)
        {
            throw TelegramDirectMessageErrors.Transient();
        }
        catch (HttpRequestException)
        {
            throw TelegramDirectMessageErrors.Transient();
        }
        catch (InvalidOperationException)
        {
            throw TelegramDirectMessageErrors.Transient();
        }
    }

    /// <inheritdoc />
    public async Task<long> SendChannelFollowUpAsync(
        long chatId,
        string text,
        TelegramParseMode parseMode = TelegramParseMode.Html,
        CancellationToken cancellationToken = default)
    {
        try
        {
            var sent = await _client.Value
                .SendMessage(
                    chatId: chatId,
                    text: text,
                    parseMode: ToApiParseMode(parseMode),
                    cancellationToken: cancellationToken)
                .ConfigureAwait(false);
            return sent.Id;
        }
        catch (ApiRequestException exception)
        {
            throw MapApiFailure(exception);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw SendFailed();
        }
        catch (RequestException)
        {
            throw SendFailed();
        }
        catch (HttpRequestException)
        {
            throw SendFailed();
        }
        catch (InvalidOperationException)
        {
            throw SendFailed();
        }
    }

    /// <inheritdoc />
    public async Task EditChannelFollowUpAsync(
        long chatId,
        long messageId,
        string text,
        TelegramParseMode parseMode = TelegramParseMode.Html,
        CancellationToken cancellationToken = default)
    {
        try
        {
            await _client.Value
                .EditMessageText(
                    chatId: chatId,
                    messageId: (int)messageId,
                    text: text,
                    parseMode: ToApiParseMode(parseMode),
                    cancellationToken: cancellationToken)
                .ConfigureAwait(false);
        }
        catch (ApiRequestException exception) when (IsNotModified(exception))
        {
            // The message already reads exactly like the new body: the wanted state, reported as an error by the
            // Bot API only because there was nothing to rewrite. Never a retry, never a second message.
            LogFollowUpAlreadyCurrent(chatId, messageId);
        }
        catch (ApiRequestException exception)
        {
            throw MapApiFailure(exception);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw SendFailed();
        }
        catch (RequestException)
        {
            throw SendFailed();
        }
        catch (HttpRequestException)
        {
            throw SendFailed();
        }
        catch (InvalidOperationException)
        {
            throw SendFailed();
        }
    }

    /// <inheritdoc />
    public async Task DeleteChannelMessageAsync(
        long chatId,
        long messageId,
        CancellationToken cancellationToken = default)
    {
        try
        {
            await _client.Value
                .DeleteMessage(chatId: chatId, messageId: (int)messageId, cancellationToken: cancellationToken)
                .ConfigureAwait(false);
        }
        catch (ApiRequestException exception) when (IsAlreadyGone(exception))
        {
            // Somebody removed it in the channel already; deleting is idempotent by intent.
            LogMessageAlreadyGone(chatId, messageId);
        }
        catch (ApiRequestException exception)
        {
            throw MapApiFailure(exception);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw SendFailed();
        }
        catch (RequestException)
        {
            throw SendFailed();
        }
        catch (HttpRequestException)
        {
            throw SendFailed();
        }
        catch (InvalidOperationException)
        {
            throw SendFailed();
        }
    }

    /// <inheritdoc />
    public async Task SendMessageWithMarkupAsync(
        long chatId,
        string text,
        string replyMarkupJson,
        CancellationToken cancellationToken = default)
    {
        var markup = DeserializeReplyMarkup(replyMarkupJson, messageKind: "campaign message", chatId);

        try
        {
            await _client.Value
                .SendMessage(
                    chatId: chatId,
                    text: text,
                    parseMode: ParseMode.Html,
                    replyMarkup: markup,
                    cancellationToken: cancellationToken)
                .ConfigureAwait(false);
        }
        catch (ApiRequestException exception)
        {
            // A campaign send must surface 429 as a pause signal, not as a plain failure: the worker's whole reason for
            // existing is to stop on Telegram's advice instead of losing recipients.
            throw MapDigitalApiFailure(exception, chatId);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw SendFailed();
        }
        catch (Exception exception) when (exception is RequestException or HttpRequestException or InvalidOperationException)
        {
            throw SendFailed();
        }
    }

    public async Task<ChannelSendResult> SendChannelPostAsync(
        string chat, string captionHtml, string? followUpHtml, IReadOnlyList<ChannelPhoto> photos, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(captionHtml);
        var canonicalChat = TelegramCrm.Application.Merchant.TelegramChannelSetting.Normalize(chat)
            ?? throw new DomainException("channel_invalid", "The Telegram channel identifier is invalid.");
        ChatId chatId = canonicalChat[0] == '@' ? new ChatId(canonicalChat)
            : new ChatId(long.Parse(canonicalChat, CultureInfo.InvariantCulture));
        var selected = photos.Take(10).ToArray();
        Message first;
        try
        {
            if (selected.Length >= 2)
            {
                var media = selected.Select((photo, index) => new InputMediaPhoto(new InputFileStream(photo.Content, photo.FileName))
                {
                    Caption = index == 0 ? captionHtml : null,
                    ParseMode = ParseMode.Html,
                }).ToArray();
                var messages = await _client.Value.SendMediaGroup(chatId, media, cancellationToken: cancellationToken)
                    .ConfigureAwait(false);
                first = messages[0];
            }
            else if (selected.Length == 1)
            {
                first = await _client.Value.SendPhoto(chatId, new InputFileStream(selected[0].Content, selected[0].FileName),
                    caption: captionHtml, parseMode: ParseMode.Html, cancellationToken: cancellationToken).ConfigureAwait(false);
            }
            else
            {
                // No readable image: the caption becomes the message body and keeps the same HTML parse mode, so one
                // hash describes the live content in both shapes (v0.4.1-contract §A.6). No chunking happens here any
                // more — the composer measured the body, and a body that needed splitting is a compact card plus a
                // follow-up, which is what the follow-up branch below sends.
                first = await _client.Value
                    .SendMessage(chatId, captionHtml, parseMode: ParseMode.Html, cancellationToken: cancellationToken)
                    .ConfigureAwait(false);
            }
        }
        catch (ApiRequestException exception)
        {
            throw MapApiFailure(exception);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw SendFailed();
        }
        catch (RequestException)
        {
            throw SendFailed();
        }
        catch (HttpRequestException)
        {
            throw SendFailed();
        }
        catch (InvalidOperationException)
        {
            throw SendFailed();
        }

        if (!string.IsNullOrEmpty(followUpHtml))
        {
            // The post is committed. Follow-up failures are explicitly partial and must not be retried as a whole post,
            // which would duplicate the media message.
            await SendChannelOverflowAsync(chatId, followUpHtml, cancellationToken).ConfigureAwait(false);
        }

        return new ChannelSendResult(first.Id, first.Chat.Title, selected.Length);
    }

    private async Task SendChannelOverflowAsync(ChatId chatId, string html, CancellationToken cancellationToken)
    {
        try
        {
            await _client.Value
                .SendMessage(chatId, html, parseMode: ParseMode.Html, cancellationToken: cancellationToken)
                .ConfigureAwait(false);
        }
        catch (Exception exception) when (exception is RequestException or HttpRequestException or InvalidOperationException ||
                                           exception is OperationCanceledException && !cancellationToken.IsCancellationRequested)
        {
            throw new DomainException("channel_partial_send_failed",
                "The channel post was published, but some full-content messages could not be sent. Do not retry the post.");
        }
    }

    /// <summary>
    /// Maps the application's parse-mode contract onto the Bot API. <see cref="TelegramParseMode.None"/> becomes
    /// <see cref="ParseMode.None"/>, which the client omits from the request entirely.
    /// </summary>
    private static ParseMode ToApiParseMode(TelegramParseMode parseMode) => parseMode switch
    {
        TelegramParseMode.Html => ParseMode.Html,
        _ => ParseMode.None,
    };

    private static DomainException MapApiFailure(ApiRequestException exception)
    {
        // Never propagate or log the upstream exception: its request URL contains the bot token.
        if (exception.ErrorCode == 403 || exception.Message.Contains("not enough rights", StringComparison.OrdinalIgnoreCase) ||
            exception.Message.Contains("chat not found", StringComparison.OrdinalIgnoreCase))
        {
            return new DomainException("channel_permission_denied", "The bot cannot publish to this channel. Check its administrator permissions.");
        }
        if (exception.ErrorCode == 400 && (exception.Message.Contains("chat", StringComparison.OrdinalIgnoreCase) ||
            exception.Message.Contains("username", StringComparison.OrdinalIgnoreCase)))
        {
            return new DomainException("channel_invalid", "The Telegram channel identifier is invalid.");
        }
        return SendFailed();
    }

    private static DomainException SendFailed() => new("channel_send_failed", "Telegram could not publish the post. Try again later.");

    /// <inheritdoc />
    public async Task<ChannelPostSendResult> SendChannelPostMediaAsync(
        long chatId,
        string captionHtml,
        IReadOnlyList<ChannelPhoto> photos,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(photos);
        ChatId id = chatId;

        try
        {
            if (photos.Count == 0)
            {
                // A product with no readable image still has to reach the channel; the caption becomes the body and
                // keeps the same HTML parse mode, so one hash describes the live content in both shapes.
                var text = await _client.Value
                    .SendMessage(id, captionHtml, parseMode: ParseMode.Html, cancellationToken: cancellationToken)
                    .ConfigureAwait(false);
                return new ChannelPostSendResult([text.Id], null);
            }

            if (photos.Count == 1)
            {
                var photo = await _client.Value
                    .SendPhoto(
                        id,
                        new InputFileStream(photos[0].Content, photos[0].FileName),
                        caption: captionHtml,
                        parseMode: ParseMode.Html,
                        cancellationToken: cancellationToken)
                    .ConfigureAwait(false);
                return new ChannelPostSendResult([photo.Id], null);
            }

            // Albums are capped at ten items per Bot API call; the caption rides on the first item of each chunk.
            var messageIds = new List<int>(photos.Count);
            string? mediaGroupId = null;

            foreach (var chunk in ChannelPublishRules.Chunk(photos, ChannelPublishRules.MaxMediaPerGroup))
            {
                var media = new InputMediaPhoto[chunk.Count];
                for (var index = 0; index < chunk.Count; index++)
                {
                    var item = new InputMediaPhoto(new InputFileStream(chunk[index].Content, chunk[index].FileName));
                    if (index == 0)
                    {
                        item.Caption = captionHtml;
                        item.ParseMode = ParseMode.Html;
                    }

                    media[index] = item;
                }

                var messages = await _client.Value
                    .SendMediaGroup(id, media, cancellationToken: cancellationToken)
                    .ConfigureAwait(false);

                messageIds.AddRange(messages.Select(message => message.Id));
                mediaGroupId ??= messages.Select(message => message.MediaGroupId).FirstOrDefault();
            }

            return new ChannelPostSendResult(messageIds, mediaGroupId);
        }
        catch (ApiRequestException exception)
        {
            throw MapApiFailure(exception);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw SendFailed();
        }
        catch (RequestException)
        {
            throw SendFailed();
        }
        catch (HttpRequestException)
        {
            throw SendFailed();
        }
        catch (InvalidOperationException)
        {
            throw SendFailed();
        }
    }

    /// <inheritdoc />
    public async Task EditChannelPostAsync(
        long chatId,
        int messageId,
        string captionHtml,
        CancellationToken cancellationToken = default)
    {
        ChatId id = chatId;

        try
        {
            try
            {
                await _client.Value
                    .EditMessageCaption(
                        id,
                        messageId,
                        caption: captionHtml,
                        parseMode: ParseMode.Html,
                        cancellationToken: cancellationToken)
                    .ConfigureAwait(false);
            }
            catch (ApiRequestException exception) when (IsNotAMediaMessage(exception))
            {
                // The post was published as plain text (the product had no usable image at the time), so the body
                // lives in the message text rather than in a caption. Telegram tells us exactly this and nothing
                // else, and the retry is free — no state has been written yet.
                await _client.Value
                    .EditMessageText(
                        id,
                        messageId,
                        captionHtml,
                        parseMode: ParseMode.Html,
                        cancellationToken: cancellationToken)
                    .ConfigureAwait(false);
            }
        }
        catch (ApiRequestException exception) when (IsNotModified(exception))
        {
            // A description-only edit on an oversize post leaves the compact card byte-identical, so Telegram reports
            // «400 message is not modified». That is the wanted state, not a failure: retrying it six times would
            // burn the post's whole attempt budget and mark a healthy post failed. The follow-up message carries the
            // change instead (ChannelPostWorker.EditAsync).
            LogCaptionAlreadyCurrent(messageId, chatId);
        }
        catch (ApiRequestException exception) when (IsCaptionTooLong(exception))
        {
            // The live message is a media message and this body is longer than the 1024-character caption limit. That
            // is a shape mismatch, not a delivery failure: the worker rebuilds the body as the compact card plus the
            // follow-up message, which is exactly how a post of this length is published in the first place. Retrying
            // the same caption would burn the whole attempt budget and leave the post stale.
            throw new DomainException(
                ChannelPublishRules.CaptionTooLongErrorCode,
                "The caption is longer than the media message limit.");
        }
        catch (ApiRequestException exception)
        {
            throw MapApiFailure(exception);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw SendFailed();
        }
        catch (RequestException)
        {
            throw SendFailed();
        }
        catch (HttpRequestException)
        {
            throw SendFailed();
        }
        catch (InvalidOperationException)
        {
            throw SendFailed();
        }
    }

    /// <summary>
    /// The Bot API's only signal that the target message carries no caption: <c>400 Bad Request: message is not a
    /// media message</c> (or, on older deployments, "there is no caption in the message for editing").
    /// </summary>
    private static bool IsNotAMediaMessage(ApiRequestException exception) =>
        exception.Message.Contains("not a media message", StringComparison.OrdinalIgnoreCase) ||
        exception.Message.Contains("no caption", StringComparison.OrdinalIgnoreCase);

    /// <inheritdoc />
    public async Task SendUrlButtonAsync(
        long chatId,
        string text,
        string buttonText,
        string url,
        CancellationToken cancellationToken = default)
    {
        // A defensive gate, not a feature: the Bot API answers 400 to a button whose url is not an absolute https URL,
        // and 400 is terminal here (telegram_bad_request), so the row would never be retried even though the text is
        // perfectly deliverable. The message still reaches the customer, without a dead button.
        if (!IsAbsoluteHttpsUrl(url))
        {
            LogUnusableButtonUrl(chatId);
            await SendMessageAsync(chatId, text, cancellationToken).ConfigureAwait(false);
            return;
        }

        // `url` — never `web_app`. Telegram refuses its own domains (t.me, telegram.me) inside `web_app.url` with
        // «400 Bad Request: BUTTON_URL_INVALID», which is what silently dropped every reminder, stock alert and
        // digital-delivery DM in production, while the very same link is a valid `url` button.
        var button = InlineKeyboardButton.WithUrl(buttonText, url);
        var markup = new InlineKeyboardMarkup(button);

        // Same sanitized gate as SendMessageAsync — this is the path every «موجود شد» reminder rides on.
        try
        {
            await _client.Value
                .SendMessage(
                    chatId: chatId,
                    text: text,
                    replyMarkup: markup,
                    cancellationToken: cancellationToken)
                .ConfigureAwait(false);
        }
        catch (ApiRequestException exception)
        {
            // The reason a 400 carried was invisible in production — the outbox only ever recorded the stable code.
            // The summary is token-free by construction: the Bot API description names the cause (BUTTON_URL_INVALID,
            // chat not found, …), and TelegramErrorSummary strips anything URL- or token-shaped before it is logged.
            LogApiRequestRejected(chatId, exception.ErrorCode, TelegramErrorSummary.Sanitize(exception.Message));
            throw TelegramDirectMessageErrors.MapApiFailure(exception);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            throw TelegramDirectMessageErrors.Transient();
        }
        catch (RequestException)
        {
            throw TelegramDirectMessageErrors.Transient();
        }
        catch (HttpRequestException)
        {
            throw TelegramDirectMessageErrors.Transient();
        }
        catch (InvalidOperationException)
        {
            throw TelegramDirectMessageErrors.Transient();
        }
    }

    /// <summary>True when the value is an absolute <c>https</c> URL the Bot API will accept as a button target.</summary>
    internal static bool IsAbsoluteHttpsUrl(string? value) =>
        Uri.TryCreate(value, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps;

    /// <inheritdoc />
    public async Task SendDocumentAsync(
        long chatId,
        string fileName,
        string contentType,
        Stream content,
        string? captionHtml,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(content);

        try
        {
            // The client streams the payload straight from the source; nothing is buffered a second time.
            await _client.Value
                .SendDocument(
                    chatId: chatId,
                    document: InputFile.FromStream(content, fileName),
                    caption: string.IsNullOrWhiteSpace(captionHtml) ? null : captionHtml,
                    parseMode: ParseMode.Html,
                    cancellationToken: cancellationToken)
                .ConfigureAwait(false);
        }
        catch (ApiRequestException exception)
        {
            throw MapDigitalApiFailure(exception, chatId);
        }
        catch (HttpRequestException)
        {
            throw SendFailed();
        }
    }

    /// <inheritdoc />
    public async Task AnswerCallbackQueryAsync(
        string callbackQueryId,
        string? text,
        bool showAlert = false,
        CancellationToken cancellationToken = default)
    {
        try
        {
            await _client.Value
                .AnswerCallbackQuery(
                    callbackQueryId: callbackQueryId,
                    text: text,
                    showAlert: showAlert,
                    cancellationToken: cancellationToken)
                .ConfigureAwait(false);
        }
        catch (ApiRequestException exception)
        {
            throw MapDigitalApiFailure(exception);
        }
    }

    /// <inheritdoc />
    public async Task EditMessageReplyMarkupAsync(
        long chatId,
        long messageId,
        string? replyMarkupJson,
        CancellationToken cancellationToken = default)
    {
        var markup = DeserializeReplyMarkup(replyMarkupJson, messageKind: "reply-markup edit", chatId);

        try
        {
            await _client.Value
                .EditMessageReplyMarkup(
                    chatId: chatId,
                    messageId: (int)messageId,
                    replyMarkup: markup,
                    cancellationToken: cancellationToken)
                .ConfigureAwait(false);
        }
        catch (ApiRequestException exception)
        {
            throw MapDigitalApiFailure(exception, chatId);
        }
    }

    /// <summary>
    /// Failure translation for the digital-delivery calls: a 429 becomes <see cref="TelegramRateLimitException"/> with the
    /// Bot API's <c>retry_after</c>, everything else keeps the pre-existing channel mapping.
    /// </summary>
    /// <remarks>
    /// Every refusal is logged here, once, with a sanitized reason: this helper is the single funnel for the document,
    /// keyboard and callback paths, so logging at the call sites would either miss one or repeat the reasoning. Without
    /// it a production 400 showed up only as <c>telegram_bad_request</c> — the cause (e.g. <c>BUTTON_URL_INVALID</c>)
    /// was never recorded anywhere.
    /// </remarks>
    private DomainException MapDigitalApiFailure(ApiRequestException exception, long chatId = 0)
    {
        LogApiRequestRejected(chatId, exception.ErrorCode, TelegramErrorSummary.Sanitize(exception.Message));

        if (exception.ErrorCode == 429)
        {
            return new TelegramRateLimitException(
                exception.Parameters?.RetryAfter ?? 5,
                "Telegram is rate limiting this chat. The delivery will be retried.");
        }

        return MapApiFailure(exception);
    }

    /// <summary>
    /// Turns the stored markup JSON into the Bot API object, or <c>null</c> when there is nothing to send.
    /// </summary>
    /// <remarks>
    /// A payload that parses but carries no button degrades to «send without markup» plus one warning naming the
    /// message kind. Failing the send instead would burn the recipient's whole retry budget over a cosmetic keyboard,
    /// and the warning is what keeps an accidentally empty keyboard visible — the missing opt-out button must never be
    /// silent. Only unparseable JSON is still an error: that is a producer bug, not an empty button set.
    /// </remarks>
    private InlineKeyboardMarkup? DeserializeReplyMarkup(string? replyMarkupJson, string messageKind, long chatId)
    {
        if (string.IsNullOrWhiteSpace(replyMarkupJson))
        {
            return null;
        }

        InlineKeyboardMarkup? markup;
        try
        {
            markup = JsonSerializer.Deserialize<InlineKeyboardMarkup>(replyMarkupJson, _markupJson);
        }
        catch (JsonException)
        {
            throw new DomainException("channel_send_failed", "The inline keyboard payload is not valid Telegram markup.");
        }

        if (markup?.InlineKeyboard is null || !markup.InlineKeyboard.Any(row => row.Any()))
        {
            LogEmptyReplyMarkup(messageKind, chatId);
            return null;
        }

        return markup;
    }

    /// <summary>The Bot API's only signal that <c>editMessageText</c> had nothing to rewrite.</summary>
    private static bool IsNotModified(ApiRequestException exception) =>
        exception.Message.Contains("message is not modified", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// The Bot API refusing a body that is longer than the 1024-character caption limit of the message it targets
    /// (<c>400 Bad Request: message caption is too long</c>).
    /// </summary>
    private static bool IsCaptionTooLong(ApiRequestException exception) =>
        exception.Message.Contains("caption is too long", StringComparison.OrdinalIgnoreCase);

    /// <summary>The Bot API's only signal that <c>deleteMessage</c> had nothing to delete.</summary>
    private static bool IsAlreadyGone(ApiRequestException exception) =>
        exception.Message.Contains("message to delete not found", StringComparison.OrdinalIgnoreCase);

    [LoggerMessage(
        EventId = 2108,
        Level = LogLevel.Warning,
        Message = "The inline keyboard for a {MessageKind} sent to chat {ChatId} produced no buttons; the message was sent without markup.")]
    private partial void LogEmptyReplyMarkup(string messageKind, long chatId);

    [LoggerMessage(
        EventId = 2109,
        Level = LogLevel.Debug,
        Message = "Follow-up message {MessageId} in chat {ChatId} already showed the requested text; nothing to edit.")]
    private partial void LogFollowUpAlreadyCurrent(long chatId, long messageId);

    [LoggerMessage(
        EventId = 2110,
        Level = LogLevel.Debug,
        Message = "Message {MessageId} in chat {ChatId} was already gone; nothing to delete.")]
    private partial void LogMessageAlreadyGone(long chatId, long messageId);

    [LoggerMessage(
        EventId = 2111,
        Level = LogLevel.Debug,
        Message = "Caption of message {MessageId} in chat {ChatId} already showed the requested body; nothing to edit.")]
    private partial void LogCaptionAlreadyCurrent(int messageId, long chatId);

    [LoggerMessage(
        EventId = 2112,
        Level = LogLevel.Warning,
        Message = "The Bot API refused a direct message to chat {ChatId} (error {ErrorCode}): {Reason}")]
    private partial void LogApiRequestRejected(long chatId, int errorCode, string reason);

    [LoggerMessage(
        EventId = 2113,
        Level = LogLevel.Warning,
        Message = "A button message to chat {ChatId} carried no absolute https URL; it was sent as plain text instead.")]
    private partial void LogUnusableButtonUrl(long chatId);
}

/// <summary>
/// Stable failure codes for direct-message sends (orders, receipts, «موجود شد» reminders, stock alerts, bot replies).
/// The outbox records the code — never a raw Bot API message, whose request URL contains the bot token — and treats
/// the permanent ones as terminal instead of burning the retry budget on a chat that cannot receive anything.
/// </summary>
internal static class TelegramDirectMessageErrors
{
    /// <summary>403: the user blocked the bot or never started it — no retry can succeed.</summary>
    public const string Forbidden = "telegram_forbidden";

    /// <summary>429: Telegram asked the bot to slow down — transient, retried with backoff.</summary>
    public const string RateLimited = "telegram_rate_limited";

    /// <summary>400: the Bot API refused the message itself (bad chat reference, bad button URL, empty text).</summary>
    public const string BadRequest = "telegram_bad_request";

    /// <summary>Network failure or Bot API 5xx — transient, retried with backoff.</summary>
    public const string SendFailed = "telegram_send_failed";

    /// <summary>True when a message carrying this code can never be delivered, however often it is retried.</summary>
    public static bool IsPermanent(string code) => code is Forbidden or BadRequest;

    public static DomainException MapApiFailure(ApiRequestException exception)
    {
        // Never propagate or log the upstream exception: its request URL contains the bot token.
        if (exception.ErrorCode == 403)
        {
            return new DomainException(Forbidden, "The bot cannot message this chat: the user blocked the bot or has not started it.");
        }

        if (exception.ErrorCode == 429)
        {
            // The wait Telegram named travels with the exception: the outbox obeys it rather than retrying on its own
            // (shorter) exponential step and burning the retry budget while the chat is still rate limited.
            return new TelegramRateLimitedException(exception.Parameters?.RetryAfter ?? 0);
        }

        if (exception.ErrorCode == 400)
        {
            return new DomainException(BadRequest, "The Bot API refused this message.");
        }

        return Transient();
    }

    public static DomainException Transient() =>
        new(SendFailed, "The message could not be delivered to Telegram.");
}

/// <summary>
/// A 429 from the Bot API. The wait Telegram named is carried on the exception so the outbox can sleep exactly that
/// long — retrying earlier just earns another 429 and spends one of the five attempts for nothing.
/// </summary>
internal sealed class TelegramRateLimitedException : DomainException
{
    public TelegramRateLimitedException(int retryAfterSeconds)
        : base(TelegramDirectMessageErrors.RateLimited, "Telegram is rate limiting the bot; the message will be retried.")
        => RetryAfterSeconds = retryAfterSeconds;

    /// <summary>Seconds Telegram asked the bot to wait; 0 when the response carried no <c>retry_after</c>.</summary>
    public int RetryAfterSeconds { get; }
}
