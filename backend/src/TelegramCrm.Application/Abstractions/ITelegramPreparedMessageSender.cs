namespace TelegramCrm.Application.Abstractions;

/// <summary>
/// One <c>savePreparedInlineMessage</c> request (ADR D-W2-3): the Bot API turns it into a
/// short-lived, single-use <c>prepared_message_id</c> that the Mini App passes straight to
/// <c>WebApp.shareMessage</c>.
/// </summary>
/// <param name="TargetUserId">Telegram user the prepared message is bound to (from the JWT, never the body).</param>
/// <param name="ArticleId">Deterministic <c>InlineQueryResultArticle.id</c>, at most 64 characters.</param>
/// <param name="Title">Article title. Plain text — the Bot API does not parse it, so it is never HTML-encoded.</param>
/// <param name="MessageTextHtml">Message body, HTML with <c>parse_mode = "HTML"</c>; every value already escaped.</param>
/// <param name="PhotoUrl">
/// Optional absolute HTTPS image. When set the prepared result is an <c>InlineQueryResultPhoto</c> (a card
/// with the image above the caption) instead of an article; the text moves to <c>caption</c>.
/// </param>
/// <param name="ButtonText">Optional inline-keyboard button label; requires <paramref name="ButtonUrl"/>.</param>
/// <param name="ButtonUrl">Optional inline-keyboard URL the button opens.</param>
public sealed record PreparedInlineMessageCommand(
    long TargetUserId,
    string ArticleId,
    string Title,
    string MessageTextHtml,
    string? PhotoUrl = null,
    string? ButtonText = null,
    string? ButtonUrl = null)
{
    /// <summary>True when the card variant should be produced.</summary>
    public bool HasPhoto => !string.IsNullOrWhiteSpace(PhotoUrl) &&
                            !string.IsNullOrWhiteSpace(ButtonText) &&
                            !string.IsNullOrWhiteSpace(ButtonUrl);
}

/// <summary>Successful <c>savePreparedInlineMessage</c> result.</summary>
/// <param name="PreparedMessageId">Telegram's <c>result.id</c>; short-lived and single-use.</param>
/// <param name="ExpiresAt">Telegram's <c>result.expiration_date</c> as an absolute instant, when returned.</param>
public sealed record PreparedInlineMessageResult(string PreparedMessageId, DateTimeOffset? ExpiresAt);

/// <summary>
/// Outbound transport for Bot API <c>savePreparedInlineMessage</c>. A dedicated abstraction next to
/// <see cref="ITelegramBotSender"/> because <c>Telegram.Bot</c> 22.0.0 has no binding for that method,
/// and because the outbox worker must not be coupled to a raw <see cref="System.Net.Http.HttpClient"/> call.
/// Implemented over <see cref="System.Net.Http.HttpClient"/> in production and replaced by a recording
/// spy in integration tests.
/// </summary>
public interface ITelegramPreparedMessageSender
{
    /// <summary>Saves a prepared inline message and returns its single-use id.</summary>
    /// <exception cref="Domain.Exceptions.DomainException">
    /// Code <c>share_unavailable</c>: token missing, upstream unreachable, or a non-ok Bot API answer.
    /// </exception>
    Task<PreparedInlineMessageResult> SaveAsync(
        PreparedInlineMessageCommand command,
        CancellationToken cancellationToken = default);
}
