namespace TelegramCrm.Application.Merchant;

/// <summary>Response body of <c>POST /api/v1/merchant/shop/prepared-share</c> (v0.3.0-b7 §1.3).</summary>
/// <param name="PreparedMessageId">
/// Single-use Telegram id for <c>WebApp.shareMessage</c>, or <c>null</c> when the Bot API is unavailable —
/// the client then shares <paramref name="ShareUrl"/> instead, so the button never dies.
/// </param>
/// <param name="ShareUrl">Absolute public Open Graph page of the shop; always present.</param>
/// <param name="ExpiresAt">Informational expiry of the prepared id, when Telegram returned one.</param>
/// <param name="WebCatalogUrl">
/// Absolute public web-catalog URL of the shop, or <c>null</c> when the shop has not opted into
/// public web mode (ADR-0015 §3.5) — the dialog then renders exactly today's single-link layout.
/// </param>
public sealed record ShopPreparedShareDto(
    string? PreparedMessageId,
    string ShareUrl,
    DateTimeOffset? ExpiresAt = null,
    string? WebCatalogUrl = null);
