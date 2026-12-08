using System.Collections.Concurrent;
using TelegramCrm.Application.Abstractions;

namespace TelegramCrm.IntegrationTests.Support;

/// <summary>In-memory outbound Telegram spy used by integration tests.</summary>
public sealed class FakeTelegramBotSender : ITelegramBotSender
{
    private readonly ConcurrentQueue<SentTelegramMessage> _messages = new();
    private readonly ConcurrentQueue<SentChannelPost> _channelPosts = new();

    public IReadOnlyList<SentChannelPost> ChannelPosts => _channelPosts.ToArray();

    public Exception? ChannelFailure { get; set; }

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
}

public sealed record SentChannelPost(string Chat, string CaptionHtml, IReadOnlyList<string> FileNames, IReadOnlyList<byte[]> Photos);

/// <summary>Recorded outbound Telegram message.</summary>
public sealed record SentTelegramMessage(
    long ChatId,
    string Text,
    string? ButtonText,
    string? WebAppUrl);
