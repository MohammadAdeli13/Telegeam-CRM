using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;

namespace TelegramCrm.UnitTests.Merchant;

/// <summary>
/// ADR-0020 decision 1 / triage 1.1, 1.3.b — the single channel-post composer.
/// </summary>
/// <remarks>
/// These tests pin the three properties the rest of the lane depends on: the body carries the specification sheet
/// and the description (not just the title and the price), the hash describes exactly the visible content and never
/// the rotating deep link, and an over-long body degrades to a compact card plus one follow-up message instead of a
/// truncated caption.
/// </remarks>
public sealed class ChannelPublishCaptionTests
{
    private const string _link = "https://t.me/jarasapp_bot/shop?startapp=shop_demo__p_abc";

    private static readonly ProductSpecificationDto[] _sheet =
    [
        new("جنس", "کتان", null),
        new("رنگ", "", ["سفید", "کرم"]),
    ];

    [Fact]
    public void Caption_CarriesTheTitle_EverySpecificationLine_TheDescription_AndTheLabelledLink()
    {
        var caption = Build(description: "دوخت دستی");

        Assert.Contains("<b>کتان سفید</b>", caption.Html, StringComparison.Ordinal);
        Assert.Contains("۵۰۰,۰۰۰ تومان", caption.Html, StringComparison.Ordinal);
        Assert.Contains("جنس: کتان", caption.Html, StringComparison.Ordinal);
        Assert.Contains("رنگ: سفید، کرم", caption.Html, StringComparison.Ordinal);
        Assert.Contains("دوخت دستی", caption.Html, StringComparison.Ordinal);
        Assert.Contains($"<a href=\"{_link}\">{MerchantShareService.DeepLinkLabel}</a>", caption.Html, StringComparison.Ordinal);

        // The sheet renders above the description, one line per row, and the link comes last.
        var lines = caption.Html.Split('\n');
        Assert.Equal("<b>کتان سفید</b>", lines[0]);
        Assert.Equal("جنس: کتان", lines[2]);
        Assert.Equal("رنگ: سفید، کرم", lines[3]);
        Assert.Equal("دوخت دستی", lines[4]);
        Assert.StartsWith("<a href=", lines[^1], StringComparison.Ordinal);

        // The plain-text twin (what the share dialog previews) carries the same content with no markup at all.
        Assert.Contains("جنس: کتان", caption.Text, StringComparison.Ordinal);
        Assert.Contains("دوخت دستی", caption.Text, StringComparison.Ordinal);
        Assert.Contains($"{MerchantShareService.DeepLinkLabel}: {_link}", caption.Text, StringComparison.Ordinal);
        Assert.DoesNotContain("<", caption.Text, StringComparison.Ordinal);

        // It fits the media budget, so there is nothing to follow up with.
        Assert.Null(caption.FollowUpText);
    }

    [Fact]
    public void Caption_EscapesMerchantText_SoItCanNeitherBreakTheMarkup_NorInjectAnAnchor()
    {
        var caption = Build(
            title: "کتان <b>ویژه</b> & کرم",
            sheet: [new("جنس", "</a><a href=\"https://evil.test\">x</a>", null)],
            description: "ضد آب & <ضد چروک>");

        Assert.Contains("&lt;b&gt;ویژه&lt;/b&gt; &amp; کرم", caption.Html, StringComparison.Ordinal);
        Assert.Contains("&lt;/a&gt;&lt;a href=&quot;https://evil.test&quot;&gt;x&lt;/a&gt;", caption.Html, StringComparison.Ordinal);
        Assert.Contains("ضد آب &amp; &lt;ضد چروک&gt;", caption.Html, StringComparison.Ordinal);

        // Exactly one anchor — the deep link. A merchant-entered `<a>` would make it two.
        Assert.Equal(1, CountOccurrences(caption.Html, "<a "));
        Assert.DoesNotContain("https://evil.test\"", caption.Html, StringComparison.Ordinal);

        // The plain-text twin keeps the raw characters: nothing is encoded where nothing is parsed.
        Assert.Contains("کتان <b>ویژه</b> & کرم", caption.Text, StringComparison.Ordinal);
    }

    [Fact]
    public void Hash_FollowsTheContent_AndIgnoresTheRotatingDeepLink()
    {
        var baseline = Build(description: "دوخت دستی");
        var rotatedLink = Build(description: "دوخت دستی", link: _link + "&t=2");
        var newDescription = Build(description: "دوخت ماشینی");
        var reorderedSheet = Build(description: "دوخت دستی", sheet: [.. _sheet.Reverse()]);

        // The link is signed per request; it must never look like new content.
        Assert.Equal(baseline.Hash, rotatedLink.Hash);
        Assert.NotEqual(baseline.Html, rotatedLink.Html);

        // Everything a reader can see is content — including the description, and including the line order.
        Assert.NotEqual(baseline.Hash, newDescription.Hash);
        Assert.NotEqual(baseline.Hash, reorderedSheet.Hash);
    }

    [Fact]
    public void Hash_IsIndependentOfTheBudget_SoAFitAndAnOverflowPostHaveTheSameIdentity()
    {
        var description = new string('ت', 2000);

        var textPost = Build(description: description, maxLength: ChannelPublishCaptionBuilder.MaxTextCaptionLength);
        var mediaPost = Build(description: description, maxLength: ChannelPublishCaptionBuilder.MaxMediaCaptionLength);

        Assert.Null(textPost.FollowUpText);
        Assert.NotNull(mediaPost.FollowUpText);
        Assert.Equal(textPost.Hash, mediaPost.Hash);
    }

    [Fact]
    public void Overflow_SendsACompactCardAndOneFollowUp_AndDropsNothing()
    {
        var description = string.Concat(Enumerable.Repeat("توضیحات کامل محصول. ", 120)).Trim();

        var caption = Build(description: description, maxLength: ChannelPublishCaptionBuilder.MaxMediaCaptionLength);

        // The media caption fits the limit as Telegram counts it (visible text, not markup length) ...
        Assert.True(
            ChannelPostCaption.VisibleLength(caption.Html) <= ChannelPublishCaptionBuilder.MaxMediaCaptionLength,
            $"caption has {ChannelPostCaption.VisibleLength(caption.Html)} visible characters");

        // ... and it is the compact card, not a truncated body: no ellipsis, no half specification line.
        Assert.DoesNotContain("…", caption.Html, StringComparison.Ordinal);
        Assert.DoesNotContain("جنس", caption.Html, StringComparison.Ordinal);
        Assert.Contains($"<a href=\"{_link}\">{MerchantShareService.DeepLinkLabel}</a>", caption.Html, StringComparison.Ordinal);

        // ... while the follow-up carries the sheet in order and the whole description, never a fragment.
        Assert.NotNull(caption.FollowUpText);
        Assert.StartsWith("جنس: کتان\nرنگ: سفید، کرم\n", caption.FollowUpText, StringComparison.Ordinal);
        Assert.EndsWith(description, caption.FollowUpText, StringComparison.Ordinal);
        Assert.DoesNotContain("…", caption.FollowUpText, StringComparison.Ordinal);

        // The plain-text twin is never truncated either — it is the complete post in plain text.
        Assert.Contains(description, caption.Text, StringComparison.Ordinal);
    }

    [Fact]
    public void NoSpecifications_NoDescription_StillRendersTheCard_AndAFittingBodyHasNoFollowUp()
    {
        var caption = Build(sheet: [], description: null);

        Assert.Equal(
            $"<b>کتان سفید</b>\n۵۰۰,۰۰۰ تومان\n<a href=\"{_link}\">{MerchantShareService.DeepLinkLabel}</a>",
            caption.Html);
        Assert.Null(caption.FollowUpText);
    }

    [Fact]
    public void VisibleLength_CountsWhatTheReaderSees_NotTheMarkup()
    {
        // «a», «&», «b», newline, «<x>» → seven characters, even though the markup is much longer.
        Assert.Equal(7, ChannelPostCaption.VisibleLength("<b>a&amp;b</b>\n<s>&lt;x&gt;</s>"));
        Assert.Equal(0, ChannelPostCaption.VisibleLength("<b></b>"));
    }

    private static ChannelPublishCaption Build(
        string title = "کتان سفید",
        string price = "۵۰۰,۰۰۰ تومان",
        string? compareAt = null,
        IReadOnlyList<ProductSpecificationDto>? sheet = null,
        string? description = null,
        string link = _link,
        int maxLength = ChannelPublishCaptionBuilder.MaxMediaCaptionLength) =>
        ChannelPostCaption.BuildBody(
            title,
            price,
            compareAt,
            sheet ?? _sheet,
            description,
            link,
            MerchantShareService.DeepLinkLabel,
            maxLength);

    private static int CountOccurrences(string text, string value)
    {
        var count = 0;
        var index = 0;
        while ((index = text.IndexOf(value, index, StringComparison.Ordinal)) >= 0)
        {
            count++;
            index += value.Length;
        }

        return count;
    }
}
