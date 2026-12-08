namespace TelegramCrm.Application.Abstractions;

/// <summary>An uploaded channel photo. The caller retains ownership of Content.</summary>
public sealed record ChannelPhoto(string FileName, Stream Content);

/// <summary>The first message of the published post and the number of uploaded photos.</summary>
public sealed record ChannelSendResult(long MessageId, string? ChatTitle, int MediaCount);
