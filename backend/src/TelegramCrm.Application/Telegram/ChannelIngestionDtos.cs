using System.Text.Json;
using System.Text.Json.Serialization;

namespace TelegramCrm.Application.Telegram;

/// <summary>One media attachment of a draft, stored as an element of <c>ProductDrafts.MediaJson</c>.</summary>
public sealed record ChannelMediaEntry(
    [property: JsonPropertyName("fileId")] string FileId,
    [property: JsonPropertyName("kind")] string Kind,
    [property: JsonPropertyName("position")] int Position,
    [property: JsonPropertyName("storagePath")] string? StoragePath = null,
    [property: JsonPropertyName("error")] string? Error = null);

/// <summary>Outbox payload for asynchronous draft finalisation.</summary>
public sealed record ChannelIngestOutboxPayload([property: JsonPropertyName("draftId")] Guid DraftId);

/// <summary>Media kinds accepted from a channel post.</summary>
public static class ChannelMediaKinds
{
    public const string Photo = "photo";
    public const string Video = "video";
    public const string Document = "document";
}

/// <summary>Content extracted from one accepted update, independent of message vs channel post.</summary>
public sealed record ChannelIngestContent(
    long MessageId,
    long ChatId,
    string? MediaGroupId,
    string? Caption,
    IReadOnlyList<ChannelMediaCandidate> Media);

/// <summary>One attachment referenced by a post before it is downloaded.</summary>
public sealed record ChannelMediaCandidate(string FileId, string Kind);

/// <summary>Lenient <c>jsonb</c> codec for <see cref="ChannelMediaEntry"/> lists.</summary>
public static class ChannelMediaJson
{
    private static readonly JsonSerializerOptions _json = new(JsonSerializerDefaults.Web);

    public const string Empty = "[]";

    public static IReadOnlyList<ChannelMediaEntry> Deserialize(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return [];
        }

        try
        {
            return JsonSerializer.Deserialize<List<ChannelMediaEntry>>(json, _json) ?? [];
        }
        catch (JsonException)
        {
            return [];
        }
    }

    public static string Serialize(IReadOnlyList<ChannelMediaEntry> entries) =>
        JsonSerializer.Serialize(entries, _json);
}
