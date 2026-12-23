using System.Text.Json.Serialization;

namespace TelegramCrm.Application.Merchant;

/// <summary>Request body of <c>POST /api/v1/merchant/channel/connect</c>.</summary>
/// <remarks>
/// Exactly one of <see cref="ChatId"/> and <see cref="Handle"/> is required.
/// <para>
/// v0.5.0: <see cref="ChatId"/> also accepts a JSON string (<c>"-1001234567890"</c>), because Mini App clients send
/// numeric ids as strings. The wire type stays an integer in the OpenAPI schema — only reading is relaxed.
/// </para>
/// </remarks>
public sealed record ConnectChannelRequest(
    [property: JsonPropertyName("chatId")]
    [property: JsonNumberHandling(JsonNumberHandling.AllowReadingFromString)]
    long? ChatId,
    [property: JsonPropertyName("handle")] string? Handle);

/// <summary>The merchant's linked channel.</summary>
public sealed record ChannelLinkDto(
    [property: JsonPropertyName("chatId")] long ChatId,
    [property: JsonPropertyName("username")] string? Username,
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("isActive")] bool IsActive);

/// <summary>Open ingestion session summary.</summary>
public sealed record ChannelSessionDto(
    [property: JsonPropertyName("status")] string Status,
    [property: JsonPropertyName("draftCount")] int DraftCount);

/// <summary>Tri-state flag view shown by the channel settings surface.</summary>
public sealed record ChannelFlagsDto(
    [property: JsonPropertyName("ingestion")] bool Ingestion,
    [property: JsonPropertyName("publishing")] bool Publishing,
    [property: JsonPropertyName("captionSync")] bool CaptionSync);

/// <summary>Response of <c>GET /api/v1/merchant/channel</c>.</summary>
public sealed record ChannelStatusDto(
    [property: JsonPropertyName("link")] ChannelLinkDto? Link,
    [property: JsonPropertyName("session")] ChannelSessionDto? Session,
    [property: JsonPropertyName("flags")] ChannelFlagsDto Flags);

/// <summary>One row of the channel draft inbox.</summary>
public sealed record ChannelDraftListItemDto(
    [property: JsonPropertyName("id")] Guid Id,
    [property: JsonPropertyName("status")] string Status,
    [property: JsonPropertyName("title")] string? Title,
    [property: JsonPropertyName("price")] decimal? Price,
    [property: JsonPropertyName("captionPreview")] string CaptionPreview,
    [property: JsonPropertyName("mediaCount")] int MediaCount,
    [property: JsonPropertyName("duplicateOfProductId")] Guid? DuplicateOfProductId,
    [property: JsonPropertyName("firstMessageId")] int FirstMessageId,
    [property: JsonPropertyName("createdAt")] DateTimeOffset CreatedAt,
    [property: JsonPropertyName("expiresAt")] DateTimeOffset ExpiresAt);

/// <summary>Cursor-paged draft list; <see cref="NextCursor"/> is null on the last page.</summary>
public sealed record ChannelDraftListDto(
    [property: JsonPropertyName("items")] IReadOnlyList<ChannelDraftListItemDto> Items,
    [property: JsonPropertyName("nextCursor")] string? NextCursor);

/// <summary>Media descriptor exposed to the review UI (never a bot file path).</summary>
public sealed record ChannelDraftMediaDto(
    [property: JsonPropertyName("kind")] string Kind,
    [property: JsonPropertyName("position")] int Position,
    [property: JsonPropertyName("stored")] bool Stored,
    [property: JsonPropertyName("error")] string? Error);

/// <summary>Full draft returned by <c>GET /api/v1/merchant/channel/drafts/{id}</c>.</summary>
public sealed record ChannelDraftDto(
    [property: JsonPropertyName("id")] Guid Id,
    [property: JsonPropertyName("sessionId")] Guid SessionId,
    [property: JsonPropertyName("status")] string Status,
    [property: JsonPropertyName("mediaGroupId")] string? MediaGroupId,
    [property: JsonPropertyName("sourceChatId")] long SourceChatId,
    [property: JsonPropertyName("sourceMessageIds")] IReadOnlyList<int> SourceMessageIds,
    [property: JsonPropertyName("caption")] string Caption,
    [property: JsonPropertyName("title")] string? Title,
    [property: JsonPropertyName("price")] decimal? Price,
    [property: JsonPropertyName("description")] string? Description,
    [property: JsonPropertyName("categoryId")] Guid? CategoryId,
    [property: JsonPropertyName("globalCategoryId")] Guid? GlobalCategoryId,
    [property: JsonPropertyName("media")] IReadOnlyList<ChannelDraftMediaDto> Media,
    [property: JsonPropertyName("duplicateOfProductId")] Guid? DuplicateOfProductId,
    [property: JsonPropertyName("duplicateOfDraftId")] Guid? DuplicateOfDraftId,
    [property: JsonPropertyName("productId")] Guid? ProductId,
    [property: JsonPropertyName("createdAt")] DateTimeOffset CreatedAt,
    [property: JsonPropertyName("expiresAt")] DateTimeOffset ExpiresAt);

/// <summary>Request body of <c>PATCH /api/v1/merchant/channel/drafts/{id}</c>; omitted fields are unchanged.</summary>
public sealed record PatchChannelDraftRequest(
    [property: JsonPropertyName("title")] string? Title,
    [property: JsonPropertyName("price")] decimal? Price,
    [property: JsonPropertyName("description")] string? Description,
    [property: JsonPropertyName("categoryId")] Guid? CategoryId,
    // Optional on the wire (omitted = unchanged, ADR/§3.6): defaulted so the generated contract keeps
    // additive compatibility with existing clients that already send the other PATCH fields.
    [property: JsonPropertyName("globalCategoryId")] Guid? GlobalCategoryId = null);

/// <summary>Request body of <c>POST /api/v1/merchant/channel/drafts/merge</c>.</summary>
public sealed record MergeDraftsRequest(
    [property: JsonPropertyName("sourceId")] Guid SourceId,
    [property: JsonPropertyName("targetId")] Guid TargetId);

/// <summary>Request body of <c>POST /api/v1/merchant/channel/drafts/complete</c>.</summary>
public sealed record CompleteDraftsRequest(
    [property: JsonPropertyName("ids")] IReadOnlyList<Guid> Ids);

/// <summary>One successful completion.</summary>
public sealed record CompletedDraftDto(
    [property: JsonPropertyName("draftId")] Guid DraftId,
    [property: JsonPropertyName("productId")] Guid ProductId);

/// <summary>One draft that could not become a product.</summary>
public sealed record FailedDraftDto(
    [property: JsonPropertyName("draftId")] Guid DraftId,
    [property: JsonPropertyName("errorCode")] string ErrorCode);

/// <summary>Response of <c>POST /api/v1/merchant/channel/drafts/complete</c> (partial by design).</summary>
public sealed record CompleteDraftsResult(
    [property: JsonPropertyName("completed")] IReadOnlyList<CompletedDraftDto> Completed,
    [property: JsonPropertyName("failed")] IReadOnlyList<FailedDraftDto> Failed);

/// <summary>Response of <c>POST /api/v1/merchant/channel/session/end</c>.</summary>
public sealed record EndSessionResult(
    [property: JsonPropertyName("session")] ChannelSessionDto Session,
    [property: JsonPropertyName("queued")] bool Queued);
