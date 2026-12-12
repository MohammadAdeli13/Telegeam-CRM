namespace TelegramCrm.Application.Abstractions;

/// <summary>One file downloaded from the Telegram Bot API.</summary>
/// <param name="Content">Raw bytes, capped at 10 MiB by the implementation.</param>
/// <param name="ContentType">Best-effort MIME type for storage.</param>
/// <param name="Extension">Extension without the leading dot, e.g. <c>jpg</c>.</param>
public sealed record TelegramMediaFile(byte[] Content, string ContentType, string Extension);

/// <summary>
/// Fetches a file posted in the linked channel (v0.4.0-contract §4.3).
/// </summary>
/// <remarks>
/// Failures are values, not exceptions: ingestion must degrade to a caption-only draft with a recorded
/// <c>mediaError</c> when Telegram is unavailable, so implementations never throw for 4xx/5xx/timeout.
/// </remarks>
public interface ITelegramMediaFetcher
{
    /// <summary>Returns the file bytes, or <c>null</c> when the file cannot be fetched.</summary>
    Task<TelegramMediaFile?> FetchAsync(string fileId, CancellationToken cancellationToken = default);
}
