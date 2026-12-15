namespace TelegramCrm.Application.Merchant;

/// <summary>
/// Maps the rendered channel post onto the share/preview DTO, so the preview the merchant sees and the messages the
/// worker sends are the same three strings (v0.4.1-contract §A.6).
/// </summary>
/// <remarks>
/// The composer emits <see cref="string.Empty"/> when the post fitted in one message; the API contract exposes
/// <c>null</c> for "there is no second message", which is what a client can branch on without comparing to "".
/// Nothing else is transformed here — <c>CaptionHtml</c> and <c>CaptionText</c> are passed through untouched.
/// </remarks>
internal static class ChannelPostMapper
{
    internal static ChannelPostDto ToDto(
        PreparedProductPost post,
        bool prepared,
        string? preparedMessageId,
        DateTimeOffset? expiresAt) =>
        new(
            post.Title,
            post.PriceLabel,
            post.ImageUrl,
            post.DeepLink,
            post.CaptionHtml,
            post.CaptionText,
            Overflow(post.FollowUpHtml),
            Overflow(post.FollowUpText),
            prepared,
            preparedMessageId,
            expiresAt,
            post.Description,
            post.Images.Select(image => image.Url).ToArray(),
            post.Specifications,
            post.CompareAtPriceLabel,
            post.DiscountPercent,
            post.MiniAppProductUrl);

    private static string? Overflow(string? value) => string.IsNullOrEmpty(value) ? null : value;
}
