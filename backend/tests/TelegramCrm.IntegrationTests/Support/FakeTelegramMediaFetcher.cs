using System.Collections.Concurrent;
using TelegramCrm.Application.Abstractions;

namespace TelegramCrm.IntegrationTests.Support;

/// <summary>
/// Stand-in for <see cref="ITelegramMediaFetcher"/>: returns deterministic bytes per file id so ingestion tests
/// can assert stored media without a live Bot API, and can be told to fail for a specific file.
/// </summary>
public sealed class FakeTelegramMediaFetcher : ITelegramMediaFetcher
{
    private readonly ConcurrentQueue<string> _calls = new();

    /// <summary>File ids that must behave like a 4xx/timeout (download failure).</summary>
    public ConcurrentBag<string> FailingFileIds { get; } = new();

    /// <summary>Content type handed back for every successful download.</summary>
    public string ContentType { get; set; } = "image/jpeg";

    /// <summary>Extension handed back for every successful download.</summary>
    public string Extension { get; set; } = "jpg";

    /// <summary>Every file id requested, oldest first.</summary>
    public IReadOnlyList<string> Calls => _calls.ToArray();

    public int CallCount => _calls.Count;

    public void Reset()
    {
        while (_calls.TryDequeue(out _))
        {
        }

        FailingFileIds.Clear();
        ContentType = "image/jpeg";
        Extension = "jpg";
    }

    public Task<TelegramMediaFile?> FetchAsync(string fileId, CancellationToken cancellationToken = default)
    {
        _calls.Enqueue(fileId);

        if (FailingFileIds.Contains(fileId))
        {
            return Task.FromResult<TelegramMediaFile?>(null);
        }

        var content = System.Text.Encoding.UTF8.GetBytes("fake-media:" + fileId);
        return Task.FromResult<TelegramMediaFile?>(new TelegramMediaFile(content, ContentType, Extension));
    }
}
