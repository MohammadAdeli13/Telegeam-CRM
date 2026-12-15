using System.Collections.Concurrent;
using System.Globalization;
using TelegramCrm.Application.Abstractions;
using TelegramCrm.Application.Merchant;
using TelegramCrm.Domain.Exceptions;

namespace TelegramCrm.IntegrationTests.Support;

/// <summary>In-memory outbound Telegram spy used by integration tests.</summary>
/// <remarks>
/// The spy is not only a recorder: it enforces the Bot API caption budget on every caption it is handed, exactly as
/// the wire would. A 1654-character photograph caption is not a test detail — on the real Bot API it is
/// <c>400 Bad Request: message caption is too long</c> and the edit silently never lands. Recording it without a
/// complaint is how the single-photo budget divergence (v0.4.0 QA sweep §7.4) stayed invisible, so the check lives
/// here: a caption over the limit fails the test that produced it, naming the message and the measured length.
/// </remarks>
public sealed class FakeTelegramBotSender : ITelegramBotSender
{
    private readonly ConcurrentQueue<SentTelegramMessage> _messages = new();
    private readonly ConcurrentQueue<SentChannelPost> _channelPosts = new();
    private readonly ConcurrentQueue<SentChannelPostMedia> _channelPostSends = new();
    private readonly ConcurrentQueue<SentChannelEdit> _channelEdits = new();
    private readonly ConcurrentQueue<SentChannelFollowUp> _channelFollowUps = new();
    private readonly ConcurrentQueue<SentChannelFollowUpEdit> _channelFollowUpEdits = new();
    private readonly ConcurrentQueue<DeletedChannelMessage> _channelDeletes = new();
    private readonly ConcurrentQueue<string> _callLog = new();
    private long _followUpId;
    private readonly ConcurrentQueue<SentDocument> _documents = new();
    private readonly ConcurrentQueue<SentCallbackQueryAnswer> _callbackAnswers = new();
    private readonly ConcurrentQueue<SentReplyMarkupEdit> _replyMarkupEdits = new();
    private readonly ConcurrentQueue<SentMarkupMessage> _markupMessages = new();
    private readonly ConcurrentDictionary<long, byte> _mediaMessageIds = new();
    private long _captionEditAttempts;

    public IReadOnlyList<SentChannelPost> ChannelPosts => _channelPosts.ToArray();

    /// <summary>Every <c>sendPhoto</c>/<c>sendMediaGroup</c> the publishing worker issued, oldest first.</summary>
    public IReadOnlyList<SentChannelPostMedia> ChannelPostSends => _channelPostSends.ToArray();

    /// <summary>Every <c>editMessageCaption</c>/<c>editMessageText</c> the caption sync issued, oldest first.</summary>
    public IReadOnlyList<SentChannelEdit> ChannelEdits => _channelEdits.ToArray();

    /// <summary>Every overflow follow-up message the worker sent, oldest first (with the id Telegram would assign).</summary>
    public IReadOnlyList<SentChannelFollowUp> ChannelFollowUps => _channelFollowUps.ToArray();

    /// <summary>Every in-place rewrite of a follow-up message, oldest first.</summary>
    public IReadOnlyList<SentChannelFollowUpEdit> ChannelFollowUpEdits => _channelFollowUpEdits.ToArray();

    /// <summary>Every message the worker deleted from a channel, oldest first.</summary>
    public IReadOnlyList<DeletedChannelMessage> ChannelDeletes => _channelDeletes.ToArray();

    /// <summary>
    /// The channel calls in the order the worker issued them (<c>post</c>, <c>caption-edit</c>, <c>follow-up-send</c>,
    /// <c>follow-up-edit</c>, <c>delete</c>). §A.6 requires the caption to be edited <em>before</em> its follow-up, so
    /// the order — not just the set of calls — is part of the contract.
    /// </summary>
    public IReadOnlyList<string> CallLog => _callLog.ToArray();

    /// <summary>
    /// Follow-up messages still live on Telegram: sent and never deleted. Asserting this — rather than counting sends —
    /// is what makes «exactly one follow-up exists» true across a publish/edit/delete sequence.
    /// </summary>
    public IReadOnlyList<SentChannelFollowUp> LiveChannelFollowUps
    {
        get
        {
            var deleted = _channelDeletes.Select(item => item.MessageId).ToHashSet();
            return _channelFollowUps.Where(sent => !deleted.Contains(sent.MessageId)).ToArray();
        }
    }

    public Exception? ChannelFailure { get; set; }

    /// <summary>
    /// Failure the next <c>editMessageCaption</c> raises and then clears — the Bot API rejecting one caption while the
    /// post itself is healthy. Distinct from <see cref="ChannelFailure"/>, which keeps failing.
    /// </summary>
    public Exception? NextCaptionEditFailure { get; set; }

    /// <summary>
    /// Ids this fake handed out for a photo/album post — i.e. the messages whose caption budget is the media limit.
    /// A caption edit aimed at a text post (an id that was never a media send) is measured against 4096 instead.
    /// </summary>
    public IReadOnlySet<long> MediaMessageIds => _mediaMessageIds.Keys.ToHashSet();

    /// <summary>
    /// Number of <c>editMessageCaption</c> calls the worker made, including the ones that were rejected. Counting
    /// attempts (not recorded successes) is what proves a fallback retried once instead of burning the whole budget.
    /// </summary>
    public int CaptionEditAttempts => (int)Interlocked.Read(ref _captionEditAttempts);

    public Task<ChannelPostSendResult> SendChannelPostMediaAsync(
        long chatId,
        string captionHtml,
        IReadOnlyList<ChannelPhoto> photos,
        CancellationToken cancellationToken = default)
    {
        if (ChannelFailure is not null)
        {
            throw ChannelFailure;
        }

        // One photo, an album or a text body: the budget follows the wire shape, which is the whole point.
        var isMedia = photos.Count > 0;
        EnsureCaptionFits(chatId, messageId: null, captionHtml, isMedia);

        _channelPostSends.Enqueue(
            new SentChannelPostMedia(chatId, captionHtml, photos.Select(photo => photo.FileName).ToArray()));
        _callLog.Enqueue("post");

        // Ids are handed out in send order, one per photo (a text post is a single message), so a test can assert
        // that the stored array really is the Bot API order and that the caption rides on the first item.
        var messageIds = Enumerable.Range(1, Math.Max(1, photos.Count)).Select(id => 10_000 + id).ToArray();
        var mediaGroupId = photos.Count > 1 ? "test-media-group" : null;
        if (isMedia)
        {
            foreach (var messageId in messageIds)
            {
                _mediaMessageIds.TryAdd(messageId, 0);
            }
        }

        return Task.FromResult(new ChannelPostSendResult(messageIds, mediaGroupId));
    }

    public Task EditChannelPostAsync(
        long chatId,
        int messageId,
        string captionHtml,
        CancellationToken cancellationToken = default)
    {
        if (ChannelFailure is not null)
        {
            throw ChannelFailure;
        }

        Interlocked.Increment(ref _captionEditAttempts);

        if (NextCaptionEditFailure is { } rejected)
        {
            NextCaptionEditFailure = null;
            throw rejected;
        }

        // The same message the publish path produced: a photo/album message accepts 1024 characters, a text message
        // 4096. `_mediaMessageIds` is the recorded truth about which shape a given id is, so a text-only caption is
        // never judged by the media limit.
        EnsureCaptionFits(chatId, messageId, captionHtml, _mediaMessageIds.ContainsKey(messageId));

        _channelEdits.Enqueue(new SentChannelEdit(chatId, messageId, captionHtml));
        _callLog.Enqueue("caption-edit");
        return Task.CompletedTask;
    }

    /// <summary>
    /// Fails the test when a caption exceeds the Bot API budget of the message it is written to. The length is the
    /// product's own measurement (<see cref="ChannelPostCaption.VisibleLength"/>), so the check and the builder can
    /// never disagree about what counts.
    /// </summary>
    private static void EnsureCaptionFits(long chatId, int? messageId, string captionHtml, bool isMedia)
    {
        var budget = isMedia
            ? ChannelPublishCaptionBuilder.MaxMediaCaptionLength
            : ChannelPublishCaptionBuilder.MaxTextCaptionLength;
        var length = ChannelPostCaption.VisibleLength(captionHtml);
        if (length <= budget)
        {
            return;
        }

        throw new InvalidOperationException(
            string.Create(
                CultureInfo.InvariantCulture,
                $"The Bot API would reject this caption: {length} visible characters for " +
                $"{(isMedia ? "a media" : "a text")} message {messageId?.ToString(CultureInfo.InvariantCulture) ?? "(new)"} " +
                $"in chat {chatId}, budget {budget}. Publish and edit must use the same budget for the same post."));
    }


    /// <summary>Sends an overflow follow-up and hands out a monotonic id, the way the Bot API would.</summary>
    public Task<long> SendChannelFollowUpAsync(
        long chatId,
        string text,
        TelegramParseMode parseMode = TelegramParseMode.Html,
        CancellationToken cancellationToken = default)
    {
        if (ChannelFailure is not null)
        {
            throw ChannelFailure;
        }

        var messageId = Interlocked.Increment(ref _followUpId) + 19_999;
        _channelFollowUps.Enqueue(new SentChannelFollowUp(chatId, messageId, text, parseMode));
        _callLog.Enqueue("follow-up-send");
        return Task.FromResult(messageId);
    }

    public Task EditChannelFollowUpAsync(
        long chatId,
        long messageId,
        string text,
        TelegramParseMode parseMode = TelegramParseMode.Html,
        CancellationToken cancellationToken = default)
    {
        if (ChannelFailure is not null)
        {
            throw ChannelFailure;
        }

        _channelFollowUpEdits.Enqueue(new SentChannelFollowUpEdit(chatId, messageId, text, parseMode));
        _callLog.Enqueue("follow-up-edit");
        return Task.CompletedTask;
    }

    public Task DeleteChannelMessageAsync(long chatId, long messageId, CancellationToken cancellationToken = default)
    {
        if (ChannelFailure is not null)
        {
            throw ChannelFailure;
        }

        _channelDeletes.Enqueue(new DeletedChannelMessage(chatId, messageId));
        _callLog.Enqueue("delete");
        return Task.CompletedTask;
    }

    public async Task<ChannelSendResult> SendChannelPostAsync(
        string chat, string captionHtml, string? followUpHtml, IReadOnlyList<ChannelPhoto> photos, CancellationToken cancellationToken = default)
    {
        if (ChannelFailure is not null)
        {
            throw ChannelFailure;
        }
        var bytes = new List<byte[]>();
        foreach (var photo in photos)
        {
            using var buffer = new MemoryStream();
            await photo.Content.CopyToAsync(buffer, cancellationToken);
            bytes.Add(buffer.ToArray());
        }
        _channelPosts.Enqueue(new SentChannelPost(
            chat, captionHtml, followUpHtml, photos.Select(p => p.FileName).ToArray(), bytes));
        if (!string.IsNullOrEmpty(followUpHtml))
        {
            var messageId = Interlocked.Increment(ref _followUpId) + 19_999;
            _channelFollowUps.Enqueue(new SentChannelFollowUp(ParseChatId(chat), messageId, followUpHtml, TelegramParseMode.Html));
        }
        return new ChannelSendResult(12345, "Test channel", photos.Count);
    }

    /// <summary>Numeric channel id of a recorded chat handle, so the spy can key follow-ups the way the wire does.</summary>
    private static long ParseChatId(string chat) =>
        long.TryParse(chat, NumberStyles.Integer, CultureInfo.InvariantCulture, out var id) ? id : 0;

    public IReadOnlyList<SentTelegramMessage> Messages => _messages.ToArray();

    public void Clear()
    {
        while (_messages.TryDequeue(out _))
        {
        }
    }

    public Task SendMessageAsync(long chatId, string text, CancellationToken cancellationToken = default)
    {
        var failure = DirectMessageFailure?.Invoke(chatId);
        if (failure is not null)
        {
            throw failure;
        }

        _messages.Enqueue(new SentTelegramMessage(chatId, text, null, null));
        return Task.CompletedTask;
    }

    public Task SendUrlButtonAsync(
        long chatId,
        string text,
        string buttonText,
        string url,
        CancellationToken cancellationToken = default)
    {
        // The real Bot API refuses a button whose url is not an absolute https URL (and warns «BUTTON_URL_INVALID»
        // when a Telegram-owned domain reaches web_app.url). Mirroring that here means an integration test fails at the
        // delivery seam instead of weeks later in production, where the outbox had already marked the row as sent.
        if (!Uri.TryCreate(url, UriKind.Absolute, out var parsed) || parsed.Scheme != Uri.UriSchemeHttps)
        {
            throw new DomainException("telegram_bad_request", "The Bot API refused this button URL.");
        }

        var failure = DirectMessageFailure?.Invoke(chatId);
        if (failure is not null)
        {
            throw failure;
        }

        _messages.Enqueue(new SentTelegramMessage(chatId, text, buttonText, url));
        return Task.CompletedTask;
    }

    /// <summary>
    /// Failure the next plain DM (<c>sendMessage</c>, <c>sendUrlButton</c>, <c>sendDocument</c>) should raise, keyed by
    /// chat id; <c>null</c> means «deliver normally». Separate from <see cref="MessageFailure"/> so a campaign test and
    /// a delivery/reminder test cannot mask each other.
    /// </summary>
    public Func<long, Exception?>? DirectMessageFailure { get; set; }

    /// <summary>Failure the next campaign send should raise, keyed by chat id; <c>null</c> means «deliver normally».</summary>
    public Func<long, Exception?>? MessageFailure { get; set; }

    /// <summary>Every <c>sendMessage</c> with an inline keyboard the dispatch worker issued, oldest first.</summary>
    public IReadOnlyList<SentMarkupMessage> MarkupMessages => _markupMessages.ToArray();

    public Task SendMessageWithMarkupAsync(
        long chatId,
        string text,
        string replyMarkupJson,
        CancellationToken cancellationToken = default)
    {
        var failure = MessageFailure?.Invoke(chatId);
        if (failure is not null)
        {
            throw failure;
        }

        _markupMessages.Enqueue(new SentMarkupMessage(chatId, text, replyMarkupJson));
        return Task.CompletedTask;
    }

    public IReadOnlyList<SentDocument> Documents => _documents.ToArray();

    public IReadOnlyList<SentCallbackQueryAnswer> CallbackAnswers => _callbackAnswers.ToArray();

    public IReadOnlyList<SentReplyMarkupEdit> ReplyMarkupEdits => _replyMarkupEdits.ToArray();

    public async Task SendDocumentAsync(
        long chatId,
        string fileName,
        string contentType,
        Stream content,
        string? captionHtml,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(content);

        var failure = DirectMessageFailure?.Invoke(chatId);
        if (failure is not null)
        {
            throw failure;
        }

        using var buffer = new MemoryStream();
        await content.CopyToAsync(buffer, cancellationToken);
        _documents.Enqueue(new SentDocument(chatId, fileName, contentType, buffer.ToArray(), captionHtml));
    }

    public Task AnswerCallbackQueryAsync(
        string callbackQueryId,
        string? text,
        bool showAlert = false,
        CancellationToken cancellationToken = default)
    {
        _callbackAnswers.Enqueue(new SentCallbackQueryAnswer(callbackQueryId, text, showAlert));
        return Task.CompletedTask;
    }

    public Task EditMessageReplyMarkupAsync(
        long chatId,
        long messageId,
        string? replyMarkupJson,
        CancellationToken cancellationToken = default)
    {
        _replyMarkupEdits.Enqueue(new SentReplyMarkupEdit(chatId, messageId, replyMarkupJson));
        return Task.CompletedTask;
    }
}

/// <summary>Recorded <c>sendDocument</c> call: the bytes are kept so a test can assert the stored file was delivered.</summary>
public sealed record SentDocument(
    long ChatId,
    string FileName,
    string ContentType,
    byte[] Content,
    string? CaptionHtml);

/// <summary>Recorded <c>answerCallbackQuery</c> call.</summary>
public sealed record SentCallbackQueryAnswer(string CallbackQueryId, string? Text, bool ShowAlert);

/// <summary>Recorded <c>editMessageReplyMarkup</c> call.</summary>
public sealed record SentReplyMarkupEdit(long ChatId, long MessageId, string? ReplyMarkupJson);

/// <summary>Recorded campaign message: HTML text plus the inline keyboard JSON it was sent with.</summary>
public sealed record SentMarkupMessage(long ChatId, string Text, string ReplyMarkupJson);

public sealed record SentChannelPost(
    string Chat,
    string CaptionHtml,
    string? FollowUpHtml,
    IReadOnlyList<string> FileNames,
    IReadOnlyList<byte[]> Photos);

/// <summary>Recorded channel publish (single photo, album or text post).</summary>
public sealed record SentChannelPostMedia(long ChatId, string CaptionHtml, IReadOnlyList<string> FileNames);

/// <summary>Recorded in-place caption edit of a published post.</summary>
public sealed record SentChannelEdit(long ChatId, int MessageId, string CaptionHtml);

/// <summary>Recorded overflow follow-up message: the HTML the composer produced and the parse mode it went out with.</summary>
public sealed record SentChannelFollowUp(long ChatId, long MessageId, string Text, TelegramParseMode ParseMode);

/// <summary>Recorded in-place rewrite of an overflow follow-up message.</summary>
public sealed record SentChannelFollowUpEdit(long ChatId, long MessageId, string Text, TelegramParseMode ParseMode);

/// <summary>Recorded deletion of a channel message.</summary>
public sealed record DeletedChannelMessage(long ChatId, long MessageId);

/// <summary>Recorded outbound Telegram message.</summary>
/// <remarks>
/// <see cref="ButtonUrl"/> is the target of the single inline <c>url</c> button — never a <c>web_app</c> one: the Bot
/// API refuses Telegram-owned domains inside <c>web_app.url</c>, and every Mini App deep link is a <c>t.me</c> URL
/// (v0.6.2 §1). Integration assertions therefore read the link the buyer's button actually opens.
/// </remarks>
public sealed record SentTelegramMessage(
    long ChatId,
    string Text,
    string? ButtonText,
    string? ButtonUrl);
