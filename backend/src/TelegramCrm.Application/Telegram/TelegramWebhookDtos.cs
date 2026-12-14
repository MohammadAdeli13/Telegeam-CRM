using System.Text.Json.Serialization;

namespace TelegramCrm.Application.Telegram;

/// <summary>Minimal Telegram Bot API update payload for <c>POST /api/v1/telegram/webhook</c>.</summary>
public sealed record TelegramWebhookUpdate(
    [property: JsonPropertyName("update_id")] long UpdateId,
    [property: JsonPropertyName("message")] TelegramWebhookMessage? Message,
    [property: JsonPropertyName("channel_post")] TelegramWebhookMessage? ChannelPost = null,
    [property: JsonPropertyName("callback_query")] TelegramWebhookCallbackQuery? CallbackQuery = null);

/// <summary>
/// An inline-button press (v0.6.0-contract §5.5): the buyer tapped «stop sending me ads» under a campaign message.
/// </summary>
/// <remarks>
/// <c>data</c> is the opaque payload we embedded ourselves (<c>co:{tenantId:N}</c> / <c>co1:{tenantId:N}</c>). The
/// <c>message</c> half is required to remove the keyboard afterwards, so it is captured even though only its
/// <c>chat.id</c> and <c>message_id</c> are used.
/// </remarks>
public sealed record TelegramWebhookCallbackQuery(
    [property: JsonPropertyName("id")] string Id,
    [property: JsonPropertyName("from")] TelegramWebhookUser? From,
    [property: JsonPropertyName("message")] TelegramWebhookMessage? Message,
    [property: JsonPropertyName("data")] string? Data);

/// <summary>Incoming Telegram message subset needed for <c>/start</c> deep links and channel ingestion.</summary>
public sealed record TelegramWebhookMessage(
    [property: JsonPropertyName("message_id")] long MessageId,
    [property: JsonPropertyName("chat")] TelegramWebhookChat? Chat,
    [property: JsonPropertyName("from")] TelegramWebhookUser? From,
    [property: JsonPropertyName("text")] string? Text,
    [property: JsonPropertyName("caption")] string? Caption = null,
    [property: JsonPropertyName("media_group_id")] string? MediaGroupId = null,
    [property: JsonPropertyName("photo")] IReadOnlyList<TelegramWebhookPhoto>? Photo = null,
    [property: JsonPropertyName("video")] TelegramWebhookVideo? Video = null,
    [property: JsonPropertyName("document")] TelegramWebhookDocument? Document = null,
    [property: JsonPropertyName("forward_origin")] TelegramWebhookForwardOrigin? ForwardOrigin = null,
    [property: JsonPropertyName("forward_from_chat")] TelegramWebhookChat? ForwardFromChat = null);

/// <summary>Telegram chat descriptor.</summary>
public sealed record TelegramWebhookChat(
    [property: JsonPropertyName("id")] long Id,
    [property: JsonPropertyName("type")] string? Type,
    [property: JsonPropertyName("username")] string? Username = null,
    [property: JsonPropertyName("title")] string? Title = null);

/// <summary>Telegram sender descriptor.</summary>
public sealed record TelegramWebhookUser(
    [property: JsonPropertyName("id")] long Id,
    [property: JsonPropertyName("first_name")] string? FirstName,
    [property: JsonPropertyName("language_code")] string? LanguageCode);

/// <summary>One size of a Telegram photo (the largest entry is used).</summary>
public sealed record TelegramWebhookPhoto(
    [property: JsonPropertyName("file_id")] string FileId,
    [property: JsonPropertyName("file_unique_id")] string? FileUniqueId,
    [property: JsonPropertyName("width")] int? Width,
    [property: JsonPropertyName("height")] int? Height);

/// <summary>Telegram video attachment.</summary>
public sealed record TelegramWebhookVideo(
    [property: JsonPropertyName("file_id")] string FileId,
    [property: JsonPropertyName("file_unique_id")] string? FileUniqueId,
    [property: JsonPropertyName("file_name")] string? FileName,
    [property: JsonPropertyName("mime_type")] string? MimeType);

/// <summary>Telegram document attachment.</summary>
public sealed record TelegramWebhookDocument(
    [property: JsonPropertyName("file_id")] string FileId,
    [property: JsonPropertyName("file_unique_id")] string? FileUniqueId,
    [property: JsonPropertyName("file_name")] string? FileName,
    [property: JsonPropertyName("mime_type")] string? MimeType);

/// <summary>
/// Bot API v2 forward origin. Only <see cref="Chat"/> is used — and only to look up an active
/// <c>ChannelLink</c>; it is never trusted as proof of anything else.
/// </summary>
public sealed record TelegramWebhookForwardOrigin(
    [property: JsonPropertyName("type")] string? Type,
    [property: JsonPropertyName("chat")] TelegramWebhookChat? Chat,
    [property: JsonPropertyName("message_id")] long? MessageId,
    [property: JsonPropertyName("date")] long? Date);
