using System.Collections.Concurrent;
using TelegramCrm.Application.Abstractions;

namespace TelegramCrm.IntegrationTests.Support;

/// <summary>In-memory outbound Telegram spy used by integration tests.</summary>
public sealed class FakeTelegramBotSender : ITelegramBotSender
{
    private readonly ConcurrentQueue<SentTelegramMessage> _messages = new();
    private readonly ConcurrentQueue<SentChannelPost> _channelPosts = new();
    private readonly ConcurrentQueue<SentChannelPostMedia> _channelPostSends = new();
    private readonly ConcurrentQueue<SentChannelEdit> _channelEdits = new();
    private readonly ConcurrentQueue<SentDocument> _documents = new();
    private readonly ConcurrentQueue<SentCallbackQueryAnswer> _callbackAnswers = new();
    private readonly ConcurrentQueue<SentReplyMarkupEdit> _replyMarkupEdits = new();
    private readonly ConcurrentQueue<SentMarkupMessage> _markupMessages = new();

    public IReadOnlyList<SentChannelPost> ChannelPosts => _channelPosts.ToArray();

    /// <summary>Every <c>sendPhoto</c>/<c>sendMediaGroup</c> the publishing worker issued, oldest first.</summary>
    public IReadOnlyList<SentChannelPostMedia> ChannelPostSends => _channelPostSends.ToArray();

    /// <summary>Every <c>editMessageCaption</c>/<c>editMessageText</c> the caption sync issued, oldest first.</summary>
    public IReadOnlyList<SentChannelEdit> ChannelEdits => _channelEdits.ToArray();

    public Exception? ChannelFailure { get; set; }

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

        _channelPostSends.Enqueue(
            new SentChannelPostMedia(chatId, captionHtml, photos.Select(photo => photo.FileName).ToArray()));

        // Ids are handed out in send order, one per photo (a text post is a single message), so a test can assert
        // that the stored array really is the Bot API order and that the caption rides on the first item.
        var messageIds = Enumerable.Range(1, Math.Max(1, photos.Count)).Select(id => 10_000 + id).ToArray();
        var mediaGroupId = photos.Count > 1 ? "test-media-group" : null;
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

        _channelEdits.Enqueue(new SentChannelEdit(chatId, messageId, captionHtml));
        return Task.CompletedTask;
    }

    public async Task<ChannelSendResult> SendChannelPostAsync(
        string chat, string captionHtml, string fullText, bool includeFullTextFollowUp, IReadOnlyList<ChannelPhoto> photos, CancellationToken cancellationToken = default)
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
        _channelPosts.Enqueue(new SentChannelPost(chat, captionHtml, photos.Select(p => p.FileName).ToArray(), bytes));
        return new ChannelSendResult(12345, "Test channel", photos.Count);
    }

    public IReadOnlyList<SentTelegramMessage> Messages => _messages.ToArray();

    public void Clear()
    {
        while (_messages.TryDequeue(out _))
        {
        }
    }

    public Task SendMessageAsync(long chatId, string text, CancellationToken cancellationToken = default)
    {
        _messages.Enqueue(new SentTelegramMessage(chatId, text, null, null));
        return Task.CompletedTask;
    }

    public Task SendWebAppButtonAsync(
        long chatId,
        string text,
        string buttonText,
        string webAppUrl,
        CancellationToken cancellationToken = default)
    {
        _messages.Enqueue(new SentTelegramMessage(chatId, text, buttonText, webAppUrl));
        return Task.CompletedTask;
    }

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

public sealed record SentChannelPost(string Chat, string CaptionHtml, IReadOnlyList<string> FileNames, IReadOnlyList<byte[]> Photos);

/// <summary>Recorded channel publish (single photo, album or text post).</summary>
public sealed record SentChannelPostMedia(long ChatId, string CaptionHtml, IReadOnlyList<string> FileNames);

/// <summary>Recorded in-place caption edit of a published post.</summary>
public sealed record SentChannelEdit(long ChatId, int MessageId, string CaptionHtml);

/// <summary>Recorded outbound Telegram message.</summary>
public sealed record SentTelegramMessage(
    long ChatId,
    string Text,
    string? ButtonText,
    string? WebAppUrl);
