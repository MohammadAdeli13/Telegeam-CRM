using TelegramCrm.Application.Merchant;
using TelegramCrm.Domain.Entities;

namespace TelegramCrm.UnitTests.Merchant;

/// <summary>
/// Golden fixtures and contract assertions for the one channel-post composer (v0.4.1-contract §A.2, §A.5, §A.7).
/// </summary>
/// <remarks>
/// The byte-for-byte fixtures below are the wave's real acceptance gate: publish, caption-sync and the manual
/// «پست آماده برای کانال» path all call <see cref="ChannelPostCaption.Compose"/>, so if one of these strings changes,
/// every live channel post is about to be edited — which is exactly the kind of change that needs a deliberate diff.
/// </remarks>
public sealed class ChannelPublishCaptionTests
{
    private const string _link = "https://t.me/jarasapp_bot/shop?startapp=shop_demo__p_abc";
    private const string _bullet = "•";

    private static readonly IReadOnlyList<CaptionSpecificationRow> _sheet =
    [
        new(string.Empty, "جنس", "کتان"),
        new(string.Empty, "رنگ", "سفید، کرم"),
    ];

    // ---------------------------------------------------------------------------------------------------------
    // Golden fixtures: the exact wire strings, Persian and English.
    // ---------------------------------------------------------------------------------------------------------

    [Fact]
    public void Persian_Golden_Caption_IsTheContractLayout()
    {
        var caption = Compose(
            ChannelCaptionLabels.Persian,
            title: "کتان سفید",
            price: "۵۰۰,۰۰۰ تومان",
            specifications: _sheet,
            description: "دوخت دستی");

        // §A.2 G4: the title, the price and the compare-at price are three adjacent lines of the HEADER — no quote, no
        // blank line between them — and the header is separated from the next block by exactly one blank line (G2).
        const string expected =
            "<b>کتان سفید</b>\n" +
            "<b>قیمت: ۵۰۰,۰۰۰ تومان</b>\n" +
            "<b>✅ موجود</b>\n" +
            "\n" +
            "<blockquote><b>مشخصات</b>\n" +
            "• <b>جنس:</b> کتان\n" +
            "• <b>رنگ:</b> سفید، کرم</blockquote>\n" +
            "\n" +
            "<blockquote><b>توضیحات</b>\n" +
            "دوخت دستی</blockquote>\n" +
            "\n" +
            "<a href=\"" + _link + "\"><b>مشاهده و خرید محصول</b></a>";

        Assert.Equal(expected, caption.Html);
        Assert.False(caption.HasFollowUp);
        Assert.Equal(string.Empty, caption.FollowUpHtml);
        Assert.Equal(ChannelPostCaption.VisibleLength(expected), caption.VisibleLength);
        Assert.Equal(ChannelPostCaption.FormatVersion, caption.FormatVersion);
    }

    [Fact]
    public void English_Golden_Caption_IsTheSameLayoutInEnglish()
    {
        var caption = Compose(
            ChannelCaptionLabels.English,
            title: "Cotton shirt",
            price: "500,000 IRR",
            specifications:
            [
                new CaptionSpecificationRow(string.Empty, "Material", "cotton"),
                new CaptionSpecificationRow(string.Empty, "Color", "white, cream"),
            ],
            description: "Hand stitched");

        const string expected =
            "<b>Cotton shirt</b>\n" +
            "<b>Price: 500,000 IRR</b>\n" +
            "<b>✅ In stock</b>\n" +
            "\n" +
            "<blockquote><b>Specifications</b>\n" +
            "• <b>Material:</b> cotton\n" +
            "• <b>Color:</b> white, cream</blockquote>\n" +
            "\n" +
            "<blockquote><b>Description</b>\n" +
            "Hand stitched</blockquote>\n" +
            "\n" +
            "<a href=\"" + _link + "\"><b>View and buy product</b></a>";

        Assert.Equal(expected, caption.Html);
        Assert.False(caption.HasFollowUp);
        Assert.Equal(ChannelPostCaption.VisibleLength(expected), caption.VisibleLength);
    }

    [Fact]
    public void SoldOut_ReplacesThePriceLine_AndKeepsTheCompareAtLineStruckThrough()
    {
        var caption = Compose(
            ChannelCaptionLabels.Persian,
            title: "کتان سفید",
            price: "۵۰۰,۰۰۰ تومان",
            compareAt: "۹۰۰,۰۰۰ تومان",
            soldOut: true,
            specifications: _sheet,
            description: null);

        Assert.StartsWith(
            "<b>کتان سفید</b>\n<b>ناموجود</b>\n<b>❌ ناموجود</b>\n<s>قیمت پیشین: ۹۰۰,۰۰۰ تومان</s>\n\n",
            caption.Html,
            StringComparison.Ordinal);
        Assert.DoesNotContain("قیمت: ", caption.Html, StringComparison.Ordinal);
        Assert.Contains("<b>مشخصات</b>", caption.Html, StringComparison.Ordinal);
    }

    [Fact]
    public void CompareAt_WithoutSoldOut_RendersBothPriceLinesInTheHeader()
    {
        var caption = Compose(
            ChannelCaptionLabels.Persian,
            title: "کتان سفید",
            price: "۵۰۰,۰۰۰ تومان",
            compareAt: "۹۰۰,۰۰۰ تومان",
            specifications: [],
            description: null);

        const string expected =
            "<b>کتان سفید</b>\n" +
            "<b>قیمت: ۵۰۰,۰۰۰ تومان</b>\n" +
            "<b>✅ موجود</b>\n" +
            "<s>قیمت پیشین: ۹۰۰,۰۰۰ تومان</s>\n" +
            "\n" +
            "<a href=\"" + _link + "\"><b>مشاهده و خرید محصول</b></a>";

        Assert.Equal(expected, caption.Html);
        Assert.Equal(1, Count(caption.Html, "\n\n"));
    }

    [Fact]
    public void NoSpecifications_AndNoDescription_LeavesNoEmptyBlocks()
    {
        var caption = Compose(
            ChannelCaptionLabels.Persian,
            title: "کتان سفید",
            price: "۵۰۰,۰۰۰ تومان",
            specifications: [],
            description: "   ");

        Assert.DoesNotContain("مشخصات", caption.Html, StringComparison.Ordinal);
        Assert.DoesNotContain("توضیحات", caption.Html, StringComparison.Ordinal);

        // With no sheet and no description there is nothing to quote: the price is a header line, so the only block
        // left beside the header is the CTA — and the single blank line sits between them (§A.2 G2).
        Assert.DoesNotContain("<blockquote", caption.Html, StringComparison.Ordinal);
        Assert.Equal(1, Count(caption.Html, "<a "));
        Assert.Equal(1, Count(caption.Html, "\n\n"));
        Assert.Equal(
            $"<b>کتان سفید</b>\n<b>قیمت: ۵۰۰,۰۰۰ تومان</b>\n<b>✅ موجود</b>",
            caption.Html.Split("\n\n")[0]);
    }

    [Fact]
    public void MultiSpecs_WithLtrValues_AreIsolated_AndPersianValuesAreNot()
    {
        var caption = Compose(
            ChannelCaptionLabels.Persian,
            title: "هدفون",
            price: "۱۲,۵۰۰,۰۰۰ تومان",
            specifications:
            [
                new CaptionSpecificationRow(string.Empty, "مدل", "Core i7 1150P"),
                new CaptionSpecificationRow(string.Empty, "رنگ", "سفید"),
                new CaptionSpecificationRow(string.Empty, "قابلیت", "Bluetooth 5.3، ANC"),
            ],
            description: null);

        // §A.3: an LTR token inside an RTL line is wrapped in LRM marks on both sides, so the bullet still reads
        // label-first in a right-to-left channel. A Persian value must not be wrapped.
        Assert.Contains($"• <b>مدل:</b> {ChannelCaptionMarkup.Lrm}Core i7 1150P{ChannelCaptionMarkup.Lrm}", caption.Html, StringComparison.Ordinal);
        Assert.Contains("• <b>رنگ:</b> سفید", caption.Html, StringComparison.Ordinal);
        Assert.DoesNotContain($"{ChannelCaptionMarkup.Lrm}سفید", caption.Html, StringComparison.Ordinal);
        Assert.Contains(
            $"• <b>قابلیت:</b> {ChannelCaptionMarkup.Lrm}Bluetooth 5.3، ANC{ChannelCaptionMarkup.Lrm}",
            caption.Html,
            StringComparison.Ordinal);
    }

    [Fact]
    public void LongDescription_IsQuotedExpandable()
    {
        var caption = Compose(
            ChannelCaptionLabels.Persian,
            title: "کتان سفید",
            price: "۵۰۰,۰۰۰ تومان",
            specifications: _sheet,
            description: new string('ت', ChannelPostCaption.ExpandableDescriptionThreshold + 1));

        Assert.Contains("<blockquote expandable><b>توضیحات</b>", caption.Html, StringComparison.Ordinal);
        Assert.True(caption.VisibleLength <= ChannelPublishCaptionBuilder.MaxMediaCaptionLength);
    }

    [Fact]
    public void ShortDescription_IsNotExpandable()
    {
        var caption = Compose(
            ChannelCaptionLabels.Persian,
            title: "کتان سفید",
            price: "۵۰۰,۰۰۰ تومان",
            specifications: _sheet,
            description: new string('ت', ChannelPostCaption.ExpandableDescriptionThreshold));

        // §A.2 G6: `expandable` is a promise that there is more to read — a short description must not claim it.
        Assert.DoesNotContain("expandable", caption.Html, StringComparison.Ordinal);
        Assert.Contains("<blockquote><b>توضیحات</b>", caption.Html, StringComparison.Ordinal);
    }

    // ---------------------------------------------------------------------------------------------------------
    // Escaping: no merchant string can become markup, and the CTA stays the only link.
    // ---------------------------------------------------------------------------------------------------------

    [Fact]
    public void MerchantText_IsEscaped_AndTheOnlyAnchorIsTheCallToAction()
    {
        var caption = Compose(
            ChannelCaptionLabels.Persian,
            title: "کتان <b>ویژه</b> & کرم",
            price: "۵۰۰,۰۰۰ تومان",
            specifications:
            [
                new CaptionSpecificationRow(string.Empty, "جنس", "</a><a href=\"https://evil.test\">x</a>"),
                new CaptionSpecificationRow(string.Empty, "توضیح", "ضد آب & <ضد چروک>"),
            ],
            description: "ضد آب & <ضد چروک>");

        Assert.Contains("&lt;b&gt;ویژه&lt;/b&gt; &amp; کرم", caption.Html, StringComparison.Ordinal);
        Assert.DoesNotContain("<b>ویژه</b>", caption.Html, StringComparison.Ordinal);
        Assert.DoesNotContain("https://evil.test\"", caption.Html, StringComparison.Ordinal);
        Assert.Equal(1, Count(caption.Html, "<a "));
        Assert.Equal(1, Count(caption.Html, "href=\"")); // the escaped payload's «href=&quot;» is text, not an attribute
        Assert.Contains($"<a href=\"{_link}\">", caption.Html, StringComparison.Ordinal);
        Assert.True(ChannelCaptionMarkup.BalancedTags(caption.Html));
    }

    [Fact]
    public void PlainTextTwin_HoldsEveryLine_AndNoMarkup()
    {
        var caption = Compose(
            ChannelCaptionLabels.Persian,
            title: "کتان سفید",
            price: "۵۰۰,۰۰۰ تومان",
            specifications: _sheet,
            description: "دوخت دستی");

        Assert.DoesNotContain("<", caption.Text, StringComparison.Ordinal);
        Assert.Contains("کتان سفید", caption.Text, StringComparison.Ordinal);
        Assert.Contains("قیمت: ۵۰۰,۰۰۰ تومان", caption.Text, StringComparison.Ordinal);
        Assert.Contains("جنس: کتان", caption.Text, StringComparison.Ordinal);
        Assert.Contains("رنگ: سفید، کرم", caption.Text, StringComparison.Ordinal);
        Assert.Contains("دوخت دستی", caption.Text, StringComparison.Ordinal);
        Assert.Contains($"مشاهده و خرید محصول: {_link}", caption.Text, StringComparison.Ordinal);
    }

    // ---------------------------------------------------------------------------------------------------------
    // Overflow: a complete card when it fits, otherwise compact caption + exactly one follow-up. Never an ellipsis.
    // ---------------------------------------------------------------------------------------------------------

    [Fact]
    public void Description_ThatOverflows_MovesWhole_IntoExactlyOneFollowUp()
    {
        var description = string.Concat(Enumerable.Repeat("این یک توضیح بلند است. ", 160)); // ~3,680 visible chars

        var caption = Compose(
            ChannelCaptionLabels.Persian,
            title: "کتان سفید",
            price: "۵۰۰,۰۰۰ تومان",
            specifications: _sheet,
            description: description);

        Assert.True(caption.HasFollowUp);
        Assert.True(caption.VisibleLength <= ChannelPublishCaptionBuilder.MaxMediaCaptionLength);
        Assert.True(
            ChannelPostCaption.VisibleLength(caption.FollowUpHtml) <= ChannelPublishCaptionBuilder.MaxTextCaptionLength);

        // The caption is the compact card: header, specifications, CTA. The description moved whole to the follow-up.
        Assert.Contains("<b>مشخصات</b>", caption.Html, StringComparison.Ordinal);
        Assert.DoesNotContain("توضیحات", caption.Html, StringComparison.Ordinal);
        Assert.EndsWith("</a>", caption.Html, StringComparison.Ordinal);
        Assert.Contains("توضیحات", caption.FollowUpHtml, StringComparison.Ordinal);

        // No content loss and no truncation marker: the description is delivered, just in the next message.
        Assert.Contains(description.Trim(), caption.FollowUpText, StringComparison.Ordinal);
        Assert.DoesNotContain("…", caption.Html, StringComparison.Ordinal);
        Assert.DoesNotContain("...", caption.Html, StringComparison.Ordinal);
        Assert.True(ChannelCaptionMarkup.BalancedTags(caption.FollowUpHtml));
    }

    [Fact]
    public void PlainTextTwin_KeepsTheReadingOrder_WithTheCallToActionLast_EvenWhenTheDescriptionOverflows()
    {
        var description = string.Concat(Enumerable.Repeat("این یک توضیح بلند است. ", 160));

        var caption = Compose(
            ChannelCaptionLabels.Persian,
            title: "کتان سفید",
            price: "۵۰۰,۰۰۰ تومان",
            specifications: _sheet,
            description: description);

        Assert.True(caption.HasFollowUp);

        // The twin is what a consumer that cannot render HTML reads: header, specifications, description, and the CTA
        // label line LAST — the same order as the caption, whether or not a block moved to the follow-up message.
        var blocks = caption.Text.Split("\n\n");
        Assert.Equal(4, blocks.Length);
        Assert.StartsWith("کتان سفید\nقیمت: ۵۰۰,۰۰۰ تومان", blocks[0], StringComparison.Ordinal);
        Assert.Contains("• جنس: کتان", blocks[1], StringComparison.Ordinal);
        Assert.Contains("توضیحات", blocks[2], StringComparison.Ordinal);
        Assert.StartsWith($"مشاهده و خرید محصول: {_link}", blocks[3], StringComparison.Ordinal);
        Assert.EndsWith(_link, caption.Text, StringComparison.Ordinal);
        Assert.DoesNotContain("<", caption.Text, StringComparison.Ordinal);

        // No content loss: the whole description is in the twin, and the follow-up text is its quoted twin.
        Assert.Contains(description.Trim(), caption.Text, StringComparison.Ordinal);
    }

    [Fact]
    public void ManySpecifications_SplitBetweenWholeBullets_AndTheRestFollows()
    {
        var specifications = Enumerable.Range(1, 60)
            .Select(index => new CaptionSpecificationRow(string.Empty, $"ویژگی {index}", $"مقدار {index}"))
            .ToArray();

        var caption = Compose(
            ChannelCaptionLabels.Persian,
            title: "کتان سفید",
            price: "۵۰۰,۰۰۰ تومان",
            specifications: specifications,
            description: null);

        Assert.True(caption.HasFollowUp);
        Assert.True(caption.VisibleLength <= ChannelPublishCaptionBuilder.MaxMediaCaptionLength);
        Assert.Contains("</blockquote>", caption.Html, StringComparison.Ordinal);

        // Every bullet appears exactly once across the two messages, in order, and none is halved.
        var all = caption.Html + "\n" + caption.FollowUpHtml;
        Assert.Equal(60, Count(all, $"{_bullet} <b>ویژگی"));
        Assert.Equal(60, all.Split("مقدار ", StringSplitOptions.None).Length - 1);
        Assert.Contains("• <b>ویژگی 1:</b> مقدار 1", caption.Html, StringComparison.Ordinal);
        Assert.Contains("• <b>ویژگی 60:</b> مقدار 60", all, StringComparison.Ordinal);
        Assert.Equal(1, Count(caption.Html, "<a "));
        Assert.Equal(0, Count(caption.FollowUpHtml, "<a "));
    }

    [Fact]
    public void TextLimit_LetsTheWholePostThrough_WithNoFollowUp()
    {
        var caption = ChannelPostCaption.Compose(
            new ProductCaptionInput(
                "کتان سفید",
                "۵۰۰,۰۰۰ تومان",
                CompareAtLabel: null,
                IsSoldOut: false,
                _sheet,
                "این یک توضیح بلند است. " + new string('ت', 1200),
                _link,
                ChannelCaptionLabels.Persian),
            ChannelPublishCaptionBuilder.MaxTextCaptionLength);

        Assert.False(caption.HasFollowUp);
        Assert.Contains("توضیحات", caption.Html, StringComparison.Ordinal);
        Assert.True(ChannelPublishCaptionBuilder.MaxMediaCaptionLength < caption.VisibleLength);
        Assert.True(caption.VisibleLength <= ChannelPublishCaptionBuilder.MaxTextCaptionLength);
    }

    [Fact]
    public void TitleTooLongForEvenTheCompactCard_IsRefusedDeterministically()
    {
        var tooLong = new string('ت', ChannelPublishCaptionBuilder.MaxMediaCaptionLength);

        var error = Assert.Throws<ChannelCaptionTooLongException>(() => Compose(
            ChannelCaptionLabels.Persian,
            title: tooLong,
            price: "۵۰۰,۰۰۰ تومان",
            specifications: [],
            description: null));

        Assert.Equal("channel_caption_too_long", error.Code);
        Assert.Equal(ChannelPublishCaptionBuilder.MaxMediaCaptionLength, error.Ceiling);
        Assert.True(error.RequiredLength > error.Ceiling);
    }

    // ---------------------------------------------------------------------------------------------------------
    // Hash (§A.7): content only — never the rendered markup.
    // ---------------------------------------------------------------------------------------------------------

    [Fact]
    public void Hash_IsStableLowercaseSha256Hex()
    {
        var first = Compose(ChannelCaptionLabels.Persian, "کتان سفید", "۵۰۰,۰۰۰ تومان", _sheet, "دوخت دستی");
        var second = Compose(ChannelCaptionLabels.Persian, "کتان سفید", "۵۰۰,۰۰۰ تومان", _sheet, "دوخت دستی");

        Assert.Equal(first.Hash, second.Hash);
        Assert.Matches("^[0-9a-f]{64}$", first.Hash);
    }

    [Fact]
    public void Hash_ChangesWhenASpecificationValueChanges()
    {
        var original = Compose(ChannelCaptionLabels.Persian, "کتان سفید", "۵۰۰,۰۰۰ تومان", _sheet, "دوخت دستی");
        var changed = Compose(
            ChannelCaptionLabels.Persian,
            "کتان سفید",
            "۵۰۰,۰۰۰ تومان",
            [
                new CaptionSpecificationRow(string.Empty, "جنس", "پنبه"),
                new CaptionSpecificationRow(string.Empty, "رنگ", "سفید، کرم"),
            ],
            "دوخت دستی");

        Assert.NotEqual(original.Hash, changed.Hash);
    }

    [Fact]
    public void Hash_ChangesWhenSpecificationsAreReordered()
    {
        var original = Compose(ChannelCaptionLabels.Persian, "کتان سفید", "۵۰۰,۰۰۰ تومان", _sheet, "دوخت دستی");
        var reordered = Compose(
            ChannelCaptionLabels.Persian,
            "کتان سفید",
            "۵۰۰,۰۰۰ تومان",
            [
                new CaptionSpecificationRow(string.Empty, "رنگ", "سفید، کرم"),
                new CaptionSpecificationRow(string.Empty, "جنس", "کتان"),
            ],
            "دوخت دستی");

        Assert.NotEqual(original.Hash, reordered.Hash);
    }

    [Fact]
    public void Hash_IgnoresTheRotatingDeepLink_ButTheCaptionStillCarriesIt()
    {
        var original = Compose(ChannelCaptionLabels.Persian, "کتان سفید", "۵۰۰,۰۰۰ تومان", _sheet, "دوخت دستی", _link);
        var rotated = Compose(
            ChannelCaptionLabels.Persian,
            "کتان سفید",
            "۵۰۰,۰۰۰ تومان",
            _sheet,
            "دوخت دستی",
            "https://t.me/jarasapp_bot/shop?startapp=shop_other__p_abc");

        // ADR-0020 D1: the link is signed per publish, so it is excluded from the hash — otherwise every publish would
        // look like a content change and re-edit the live post. It is still rendered: that is the CTA target.
        Assert.Equal(original.Hash, rotated.Hash);
        Assert.NotEqual(original.Html, rotated.Html);
        Assert.Contains("shop_other__p_abc", rotated.Html, StringComparison.Ordinal);
    }

    [Fact]
    public void Hash_ChangesWhenThePriceOrDescriptionChanges()
    {
        var baseline = Compose(ChannelCaptionLabels.Persian, "کتان سفید", "۵۰۰,۰۰۰ تومان", _sheet, "دوخت دستی");

        Assert.NotEqual(
            baseline.Hash,
            Compose(ChannelCaptionLabels.Persian, "کتان سفید", "۶۰۰,۰۰۰ تومان", _sheet, "دوخت دستی").Hash);
        Assert.NotEqual(
            baseline.Hash,
            Compose(ChannelCaptionLabels.Persian, "کتان سفید", "۵۰۰,۰۰۰ تومان", _sheet, "دوخت ماشینی").Hash);
        Assert.NotEqual(
            baseline.Hash,
            Compose(ChannelCaptionLabels.Persian, "کتان کرم", "۵۰۰,۰۰۰ تومان", _sheet, "دوخت دستی").Hash);
        Assert.NotEqual(
            baseline.Hash,
            Compose(
                ChannelCaptionLabels.Persian,
                "کتان سفید",
                "۵۰۰,۰۰۰ تومان",
                _sheet,
                "دوخت دستی",
                compareAt: "۹۰۰,۰۰۰ تومان").Hash);
    }

    [Fact]
    public void Hash_IgnoresMarkupOnlyChanges_SoARenderingTweakDoesNotEditEveryPost()
    {
        // Two identical content models rendered with different labels produce different hashes only because the label
        // is content; the hash is taken over fields, never over the HTML (which contains the tags).
        var persian = Compose(ChannelCaptionLabels.Persian, "کتان سفید", "۵۰۰,۰۰۰ تومان", _sheet, "دوخت دستی");
        var english = Compose(ChannelCaptionLabels.English, "کتان سفید", "۵۰۰,۰۰۰ تومان", _sheet, "دوخت دستی");

        Assert.NotEqual(persian.Hash, english.Hash); // the CTA label is part of the model
        Assert.NotEqual(persian.Hash, ChannelPublishCaptionBuilder.Hash(persian.Html)); // the HTML is not
    }

    // ---------------------------------------------------------------------------------------------------------
    // v0.8.1: bold stock-status line in the header, renamed variant heading, active-variant sold-out rule.
    // ---------------------------------------------------------------------------------------------------------

    [Fact]
    public void Persian_StockLine_ShowsAvailable_AndSoldOutShowsOutOfStock()
    {
        var inStock = Compose(ChannelCaptionLabels.Persian, "کتان سفید", "۵۰۰,۰۰۰ تومان", [], null);
        Assert.Contains("<b>✅ موجود</b>", inStock.Html, StringComparison.Ordinal);
        Assert.DoesNotContain("❌ ناموجود", inStock.Html, StringComparison.Ordinal);
        Assert.Contains("✅ موجود", inStock.Text, StringComparison.Ordinal);

        var soldOut = Compose(
            ChannelCaptionLabels.Persian,
            "کتان سفید",
            "۵۰۰,۰۰۰ تومان",
            [],
            null,
            soldOut: true);
        Assert.Contains("<b>❌ ناموجود</b>", soldOut.Html, StringComparison.Ordinal);
        Assert.DoesNotContain("✅ موجود", soldOut.Html, StringComparison.Ordinal);
        Assert.Contains("❌ ناموجود", soldOut.Text, StringComparison.Ordinal);
    }

    [Fact]
    public void English_StockLine_ShowsInStock_AndSoldOutShowsOutOfStock()
    {
        var inStock = Compose(ChannelCaptionLabels.English, "Cotton shirt", "500,000 IRR", [], null);
        Assert.Contains("<b>✅ In stock</b>", inStock.Html, StringComparison.Ordinal);
        Assert.DoesNotContain("❌ Out of stock", inStock.Html, StringComparison.Ordinal);

        var soldOut = Compose(
            ChannelCaptionLabels.English,
            "Cotton shirt",
            "500,000 IRR",
            [],
            null,
            soldOut: true);
        Assert.Contains("<b>❌ Out of stock</b>", soldOut.Html, StringComparison.Ordinal);
        Assert.DoesNotContain("✅ In stock", soldOut.Html, StringComparison.Ordinal);
    }

    [Fact]
    public void Persian_VariantCaption_UsesTheOptionHeading_AndNeverTheRetiredHeading()
    {
        var product = VariantProduct(("سفید", 500_000m, 3), ("کرم", 550_000m, 2));
        var shop = new Tenant { DefaultLanguage = "fa", Currency = "IRT" };

        var caption = ChannelPublishCaptionBuilder.Build(product, shop, _link, hasMedia: true);

        Assert.Contains("گزینه‌ها", caption.Html, StringComparison.Ordinal);
        Assert.Equal("گزینه‌ها", ChannelCaptionLabels.Persian.VariantsHeading);
        Assert.DoesNotContain("گونه‌ها", caption.Html, StringComparison.Ordinal);
        Assert.DoesNotContain("گونه‌ها", caption.Text, StringComparison.Ordinal);
        Assert.Contains("<b>✅ موجود</b>", caption.Html, StringComparison.Ordinal);
    }

    [Fact]
    public void IsSoldOut_ForVariantProduct_UsesTheActiveVariantStockSum()
    {
        Assert.False(ChannelPublishCaptionBuilder.IsSoldOut(VariantProduct(("سفید", 500_000m, 5))));

        var exhausted = VariantProduct(("سفید", 500_000m, 0), ("کرم", 550_000m, 0));
        exhausted.Variants.Add(new ProductVariant
        {
            ProductId = exhausted.Id,
            Label = "غیرفعال",
            Price = 400_000m,
            Stock = 9,
            IsActive = false,
        });
        Assert.True(ChannelPublishCaptionBuilder.IsSoldOut(exhausted));

        var shop = new Tenant { DefaultLanguage = "fa", Currency = "IRT" };
        var caption = ChannelPublishCaptionBuilder.Build(exhausted, shop, _link, hasMedia: true);
        Assert.Contains("<b>❌ ناموجود</b>", caption.Html, StringComparison.Ordinal);
        Assert.DoesNotContain("✅ موجود", caption.Html, StringComparison.Ordinal);
    }

    // ---------------------------------------------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------------------------------------------

    private static Product VariantProduct(params (string Label, decimal Price, int Stock)[] rows)
    {
        var product = new Product { Name = "کتان سفید", Price = 500_000m, Stock = 0 };
        for (var index = 0; index < rows.Length; index++)
        {
            product.Variants.Add(new ProductVariant
            {
                ProductId = product.Id,
                Label = rows[index].Label,
                Price = rows[index].Price,
                Stock = rows[index].Stock,
                IsActive = true,
                SortOrder = index,
            });
        }

        return product;
    }

    private static ChannelPublishCaption Compose(
        ChannelCaptionLabels labels,
        string title,
        string price,
        IReadOnlyList<CaptionSpecificationRow> specifications,
        string? description,
        string link = _link,
        string? compareAt = null,
        bool soldOut = false) =>
        ChannelPostCaption.Compose(
            new ProductCaptionInput(title, price, compareAt, soldOut, specifications, description, link, labels),
            ChannelPublishCaptionBuilder.MaxMediaCaptionLength);

    private static int Count(string haystack, string needle)
    {
        var count = 0;
        var index = 0;
        while ((index = haystack.IndexOf(needle, index, StringComparison.Ordinal)) >= 0)
        {
            count++;
            index += needle.Length;
        }

        return count;
    }
}
