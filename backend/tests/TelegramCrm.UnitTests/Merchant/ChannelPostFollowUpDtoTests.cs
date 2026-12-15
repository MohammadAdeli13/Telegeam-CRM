using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;

namespace TelegramCrm.UnitTests.Merchant;

/// <summary>
/// The merchant preview must be able to show the second message the worker sends (v0.4.1-contract §A.6): the
/// composer's overflow reaches the API as <c>followUpHtml</c>/<c>followUpText</c>, and as <c>null</c> when the post
/// fitted in one message.
/// </summary>
/// <remarks>
/// These assert through <see cref="ChannelPostMapper"/> — the same call
/// <c>POST /merchant/products/{id}/channel-post</c> makes — so the null-when-empty rule is proven once, in the layer
/// that owns it, rather than restated by the test.
/// </remarks>
public sealed class ChannelPostFollowUpDtoTests
{
    private const string _link = "https://t.me/jarasapp_bot/shop?startapp=shop_demo__p_abc";

    private static readonly IReadOnlyList<ProductSpecificationDto> _sheet = [new("جنس", "کتان", null)];

    /// <summary>~2,000 visible characters — twice the media-caption ceiling, so the description block cannot fit.</summary>
    private static readonly string _longDescription =
        string.Concat(Enumerable.Repeat("این یک توضیح بلند است. ", 85));

    [Fact]
    public void CompactedPost_ExposesTheFollowUpTheWorkerSends_WithAQuotedBodyAndAPlainTwin()
    {
        var caption = Compose(_longDescription);

        // Precondition: this content really does not fit, otherwise the assertions below prove nothing.
        Assert.True(caption.HasFollowUp);

        var dto = ChannelPostMapper.ToDto(PostOf(caption), prepared: true, "cp_1", DateTimeOffset.UnixEpoch);

        Assert.NotNull(dto.FollowUpHtml);
        Assert.NotNull(dto.FollowUpText);

        // Byte-for-byte what the worker hands to SendChannelFollowUpAsync(parse_mode = HTML).
        Assert.Equal(caption.FollowUpHtml, dto.FollowUpHtml);
        Assert.Equal(caption.FollowUpText, dto.FollowUpText);

        Assert.Contains("<blockquote", dto.FollowUpHtml, StringComparison.Ordinal);
        Assert.Contains("</blockquote>", dto.FollowUpHtml, StringComparison.Ordinal);
        Assert.True(ChannelCaptionMarkup.BalancedTags(dto.FollowUpHtml));

        // The twin is plain text: no markup for a client that cannot render it, and no lost content.
        Assert.DoesNotContain("<", dto.FollowUpText, StringComparison.Ordinal);
        Assert.Contains(_longDescription.Trim(), dto.FollowUpText, StringComparison.Ordinal);

        // Unchanged semantics: the caption stays the compact card, not the complete body.
        Assert.Equal(caption.Html, dto.CaptionHtml);
        Assert.Equal(caption.Text, dto.CaptionText);
        Assert.DoesNotContain("توضیحات", dto.CaptionHtml, StringComparison.Ordinal);
    }

    [Fact]
    public void FittingPost_ExposesNulls()
    {
        var caption = Compose("دوخت دستی");

        Assert.False(caption.HasFollowUp);

        var dto = ChannelPostMapper.ToDto(PostOf(caption), prepared: false, null, null);

        Assert.Null(dto.FollowUpHtml);
        Assert.Null(dto.FollowUpText);

        // The single-message artefact is still the whole post.
        Assert.Equal(caption.Html, dto.CaptionHtml);
        Assert.Equal(caption.Text, dto.CaptionText);
        Assert.Contains("توضیحات", dto.CaptionHtml, StringComparison.Ordinal);
    }

    [Fact]
    public void TheTwoOverflowFields_AreNullTogether_SoNoClientSeesHalfAPost()
    {
        // The contract pair is all-or-nothing: an HTML-only or text-only overflow would leave one preview path silent.
        foreach (var description in new[] { _longDescription, "دوخت دستی", (string?)null })
        {
            var dto = ChannelPostMapper.ToDto(PostOf(Compose(description)), prepared: false, null, null);

            Assert.Equal(dto.FollowUpHtml is null, dto.FollowUpText is null);
        }
    }

    private static ChannelPublishCaption Compose(string? description) =>
        ChannelPostCaption.Compose(
            new ProductCaptionInput(
                "کتان سفید",
                "۵۰۰,۰۰۰ تومان",
                CompareAtLabel: null,
                IsSoldOut: false,
                _sheet,
                description,
                _link,
                ChannelCaptionLabels.Persian),
            ChannelPublishCaptionBuilder.MaxMediaCaptionLength);

    /// <summary>The preview payload as the share service builds it, with the caption fields wired to the composer.</summary>
    private static PreparedProductPost PostOf(ChannelPublishCaption caption) =>
        new(
            "کتان سفید",
            "۵۰۰,۰۰۰ تومان",
            ImageUrl: null,
            _link,
            caption.Html,
            caption.Text,
            caption.FollowUpHtml,
            caption.FollowUpText,
            Description: "توضیحات",
            Images: [],
            Specifications: [],
            CompareAtPriceLabel: null,
            DiscountPercent: null,
            MiniAppProductUrl: _link,
            LinkLabel: "مشاهده و خرید محصول");
}
