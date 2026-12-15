namespace TelegramCrm.Application.Abstractions;

/// <summary>
/// Outbound Telegram Bot API transport. Backed by <c>Telegram.Bot</c> in production and
/// replaced by an in-memory spy in integration tests.
/// </summary>
public interface ITelegramBotSender
{
    Task SendMessageAsync(long chatId, string text, CancellationToken cancellationToken = default);

    /// <summary>
    /// Sends the single follow-up message that carries the overflow of a channel post (ADR-0020 D1) and returns its
    /// Bot API message id, which the caller stores on <c>ChannelPost.FollowUpMessageId</c> so a later edit can reach it.
    /// </summary>
    /// <remarks>
    /// The overflow is composed by the same block composer as the caption (v0.4.1-contract §A.6), so it is HTML and the
    /// default parse mode is <see cref="TelegramParseMode.Html"/>. A caller that has plain text to send must say
    /// <see cref="TelegramParseMode.None"/> explicitly: the Bot API renders an entity-bearing string literally, which is
    /// ugly, but it never rejects a caption for markup it was told not to parse.
    /// </remarks>
    /// <exception cref="Domain.Exceptions.DomainException">
    /// <c>channel_permission_denied</c>, <c>channel_invalid</c> or <c>channel_send_failed</c>.
    /// </exception>
    Task<long> SendChannelFollowUpAsync(
        long chatId,
        string text,
        TelegramParseMode parseMode = TelegramParseMode.Html,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Rewrites an already sent follow-up message in place. The Bot API's <c>400 message is not modified</c> is a
    /// success: the message already shows the requested text, which is the state the caller wanted.
    /// </summary>
    /// <exception cref="Domain.Exceptions.DomainException">
    /// <c>channel_permission_denied</c>, <c>channel_invalid</c> or <c>channel_send_failed</c>.
    /// </exception>
    Task EditChannelFollowUpAsync(
        long chatId,
        long messageId,
        string text,
        TelegramParseMode parseMode = TelegramParseMode.Html,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Deletes one message from a chat. A follow-up the shop no longer has content for must disappear, otherwise the
    /// channel keeps a stale remainder under a caption that already contains everything. The Bot API's
    /// <c>400 message to delete not found</c> is a success — the wanted state is «gone».
    /// </summary>
    /// <exception cref="Domain.Exceptions.DomainException">
    /// <c>channel_permission_denied</c>, <c>channel_invalid</c> or <c>channel_send_failed</c>.
    /// </exception>
    Task DeleteChannelMessageAsync(long chatId, long messageId, CancellationToken cancellationToken = default);

    /// <summary>
    /// Publishes one product post to a channel: the caption rides on the photo/album, or becomes the message body when
    /// the product has no readable image, and <paramref name="followUpHtml"/> carries whatever the caption could not
    /// (v0.4.1-contract §A.6). Both strings are Bot API HTML and are sent with <c>parse_mode=HTML</c>; both are already
    /// inside their own limit, because the composer measured them.
    /// </summary>
    /// <param name="chat">Channel username (<c>@name</c>) or numeric id.</param>
    /// <param name="captionHtml">The composed caption — the complete body, or the card that fits.</param>
    /// <param name="followUpHtml">The overflow as one message, or <c>null</c> when the caption already says everything.</param>
    /// <param name="photos">Zero or more photos; more than ten are trimmed to the Bot API album limit.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <exception cref="Domain.Exceptions.DomainException">
    /// <c>channel_permission_denied</c>, <c>channel_invalid</c>, <c>channel_send_failed</c>, or
    /// <c>channel_partial_send_failed</c> when the post is live but the overflow could not be delivered — that error is
    /// terminal and must never be retried as a whole post, which would duplicate the media message.
    /// </exception>
    Task<ChannelSendResult> SendChannelPostAsync(
        string chat,
        string captionHtml,
        string? followUpHtml,
        IReadOnlyList<ChannelPhoto> photos,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Sends one plain-text message carrying a single inline <em>URL</em> button (v0.6.2 §1).
    /// </summary>
    /// <remarks>
    /// Every Mini App deep link this product builds is <c>https://t.me/{bot}/{short}?startapp=…</c>, and the Bot API
    /// refuses a Telegram-owned domain (<c>t.me</c>, <c>telegram.me</c>) inside <c>web_app.url</c> with
    /// <c>400 Bad Request: BUTTON_URL_INVALID</c>. That refusal is exactly how the «موجود شد» reminder, every stock
    /// alert and every digital-delivery DM were dropped in production, so a <c>t.me</c> link is <em>always</em> an
    /// <c>url</c> button here.
    /// <para>
    /// There is deliberately no <c>web_app</c> button method on this interface: a real Mini App button would need its
    /// own API that validates a non-Telegram https domain, so no caller can put a <c>t.me</c> link into
    /// <c>WebAppInfo</c> by accident. Adding one is a contract change, not a caller's convenience.
    /// </para>
    /// </remarks>
    /// <param name="chatId">Recipient's Telegram user id.</param>
    /// <param name="text">Plain text; no <c>parse_mode</c> is set on this path.</param>
    /// <param name="buttonText">Button label.</param>
    /// <param name="url">Absolute <c>https</c> link the button opens (a Mini App deep link or a web URL).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <exception cref="Telegram.TelegramRateLimitException">429 — the caller must release its claim and pause.</exception>
    /// <exception cref="Domain.Exceptions.DomainException">
    /// <c>telegram_forbidden</c> (bot blocked), <c>telegram_bad_request</c> (the Bot API refused the message) or
    /// <c>telegram_send_failed</c> (transport/5xx).
    /// </exception>
    Task SendUrlButtonAsync(
        long chatId,
        string text,
        string buttonText,
        string url,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Sends one HTML message with an arbitrary inline keyboard (v0.6.0 §5.5): a campaign needs a link button
    /// <em>and</em> the mandatory opt-out button in the same message, which <see cref="SendUrlButtonAsync"/>
    /// (a single button) cannot express and <see cref="SendMessageAsync"/> (no keyboard at all) cannot either.
    /// </summary>
    /// <param name="chatId">Buyer's Telegram user id.</param>
    /// <param name="text">Bot API HTML; already fully encoded by the caller.</param>
    /// <param name="replyMarkupJson">
    /// Inline keyboard JSON exactly as the Bot API accepts it (<c>{"inline_keyboard":[[…]]}</c>).
    /// </param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <exception cref="Telegram.TelegramRateLimitException">429 — the caller must release its claim and pause.</exception>
    /// <exception cref="Domain.Exceptions.DomainException">
    /// <c>channel_permission_denied</c> (bot blocked), <c>channel_invalid</c> (chat not found) or
    /// <c>channel_send_failed</c> (transport/5xx).
    /// </exception>
    Task SendMessageWithMarkupAsync(
        long chatId,
        string text,
        string replyMarkupJson,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Sends a file to one chat (v0.6.0 §5.7): used for digital-delivery file assets, where the buyer receives the actual
    /// document in the DM. The stream is uploaded as-is — <paramref name="contentType"/> only travels in the filename hint.
    /// </summary>
    /// <exception cref="Domain.Exceptions.DomainException"><c>channel_send_failed</c> on any API failure.</exception>
    Task SendDocumentAsync(
        long chatId,
        string fileName,
        string contentType,
        Stream content,
        string? captionHtml,
        CancellationToken cancellationToken = default);

    /// <summary>Answers a callback query (v0.6.0 §5.7) so the button stops spinning, optionally with an alert.</summary>
    Task AnswerCallbackQueryAsync(
        string callbackQueryId,
        string? text,
        bool showAlert = false,
        CancellationToken cancellationToken = default);

    /// <summary>Replaces the inline keyboard of an already sent message (v0.6.0 §5.7); <c>null</c> clears it.</summary>
    Task EditMessageReplyMarkupAsync(
        long chatId,
        long messageId,
        string? replyMarkupJson,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Publishes one product post to a channel and returns every message id in send order
    /// (v0.4.0-contract §5.2): <c>sendPhoto</c> for one photo, <c>sendMediaGroup</c> in chunks of ten for an
    /// album — caption on the first item of each chunk — and a plain text message when there is no usable media.
    /// </summary>
    /// <exception cref="Domain.Exceptions.DomainException">
    /// <c>channel_permission_denied</c>, <c>channel_invalid</c> or <c>channel_send_failed</c>.
    /// </exception>
    Task<ChannelPostSendResult> SendChannelPostMediaAsync(
        long chatId,
        string captionHtml,
        IReadOnlyList<ChannelPhoto> photos,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Rewrites the caption of an already published post in place: <c>editMessageCaption</c> for a media post,
    /// <c>editMessageText</c> for a text post (the Bot API's own "not a media message" rejection selects the
    /// fallback, so the caller never has to remember which shape the post was published with). Only the first
    /// message of a post carries the caption, so that is the only id this touches.
    /// </summary>
    /// <exception cref="Domain.Exceptions.DomainException">
    /// <c>channel_permission_denied</c>, <c>channel_invalid</c> or <c>channel_send_failed</c>.
    /// </exception>
    Task EditChannelPostAsync(
        long chatId,
        int messageId,
        string captionHtml,
        CancellationToken cancellationToken = default);
}
