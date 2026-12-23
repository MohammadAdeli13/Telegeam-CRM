using System.Text;
using TelegramCrm.Application.Common;
using TelegramCrm.Application.Merchant;

namespace TelegramCrm.UnitTests.Merchant;

/// <summary>
/// Fuzz and property tests for the measurement/escaping primitives and for the composer as a whole
/// (v0.4.1-contract §A.3, §A.4, §A.5.8).
/// </summary>
/// <remarks>
/// The properties under test are the ones that failed in v0.4.0: the Bot API rejected captions whose markup had been
/// cut by a naïve length check, and merchant text containing a bullet or a tag could break the block grammar. A
/// deterministic generator (fixed seed) keeps the run reproducible while covering 500 inputs per property.
/// </remarks>
public sealed class ChannelCaptionMarkupTests
{
    private const int _fuzzCases = 500;

    [Fact]
    public void EveryGeneratedCaption_FitsItsCeiling_WithBalancedTags()
    {
        var random = new Random(20261215);
        for (var index = 0; index < _fuzzCases; index++)
        {
            var labels = random.Next(2) == 0 ? ChannelCaptionLabels.Persian : ChannelCaptionLabels.English;
            var input = RandomInput(random, labels);
            var ceiling = random.Next(2) == 0
                ? ChannelPublishCaptionBuilder.MaxMediaCaptionLength
                : ChannelPublishCaptionBuilder.MaxTextCaptionLength;

            ChannelPublishCaption caption;
            try
            {
                caption = ChannelPostCaption.Compose(input, ceiling);
            }
            catch (ChannelCaptionTooLongException)
            {
                // Legal only when the compact card itself is over the ceiling; the composer must never throw for a
                // title that a real product could have.
                Assert.True(input.Title.Length > ceiling / 2, $"case {index}: unexpected refusal for a short title");
                continue;
            }

            Assert.True(
                caption.VisibleLength <= ceiling,
                $"case {index}: {caption.VisibleLength} visible characters against a {ceiling} ceiling");
            Assert.Equal(ChannelPostCaption.VisibleLength(caption.Html), caption.VisibleLength);
            Assert.True(ChannelCaptionMarkup.BalancedTags(caption.Html), $"case {index}: unbalanced caption markup");
            Assert.Equal(1, Occurrences(caption.Html, "<a "));
            Assert.True(
                ChannelPostCaption.VisibleLength(caption.FollowUpHtml) <= ChannelPublishCaptionBuilder.MaxTextCaptionLength,
                $"case {index}: follow-up over the text ceiling");
            Assert.True(
                ChannelCaptionMarkup.BalancedTags(caption.FollowUpHtml),
                $"case {index}: unbalanced follow-up markup");
        }
    }

    [Fact]
    public void EveryGeneratedCaption_SeparatesBlocksByExactlyOneBlankLine_AndNeverInsideAQuote()
    {
        var random = new Random(424242);
        for (var index = 0; index < _fuzzCases; index++)
        {
            var labels = random.Next(2) == 0 ? ChannelCaptionLabels.Persian : ChannelCaptionLabels.English;
            var input = RandomInput(random, labels);
            var ceiling = random.Next(2) == 0
                ? ChannelPublishCaptionBuilder.MaxMediaCaptionLength
                : ChannelPublishCaptionBuilder.MaxTextCaptionLength;

            ChannelPublishCaption caption;
            try
            {
                caption = ChannelPostCaption.Compose(input, ceiling);
            }
            catch (ChannelCaptionTooLongException)
            {
                continue;
            }

            AssertBlockBoundaries(index, caption.Html);
            AssertBlockBoundaries(index, caption.FollowUpHtml);
        }
    }

    [Fact]
    public void BlockBoundaryInvariant_RejectsThePreCorrectionLayout()
    {
        // Proves the invariant above is not vacuous: the caption this wave shipped before the §A.2 correction — price
        // inside a quote, blocks glued together — must overflow it.
        const string preCorrection =
            "<b>کتان سفید</b>\n<blockquote><b>قیمت: ۵۰۰,۰۰۰ تومان</b></blockquote>\n<blockquote><b>مشخصات</b>\n" +
            "• <b>جنس:</b> کتان</blockquote>";

        Assert.ThrowsAny<Exception>(() => AssertBlockBoundaries(0, preCorrection));
    }

    private static void AssertBlockBoundaries(int index, string rendered)
    {
        if (rendered.Length == 0)
        {
            return;
        }

        // §A.2 G2: exactly ONE blank line between blocks. Two would break the message, three means a stray blank line
        // and, next to a tag, would let Telegram merge two boxes into one.
        Assert.DoesNotContain("\n\n\n", rendered, StringComparison.Ordinal);
        Assert.DoesNotContain("</blockquote><", rendered, StringComparison.Ordinal);
        Assert.DoesNotContain("</b>\n<blockquote", rendered, StringComparison.Ordinal);
        Assert.DoesNotContain("</s>\n<blockquote", rendered, StringComparison.Ordinal);
        Assert.DoesNotContain("</blockquote>\n<blockquote", rendered, StringComparison.Ordinal);
        Assert.DoesNotContain("</blockquote>\n<", rendered, StringComparison.Ordinal);

        // G4: the header never wraps the price in a quote, so the first quote on the wire can only open after the blank
        // line that ends the header — and no quote ever contains a blank line.
        Assert.DoesNotContain("<blockquote><b>قیمت", rendered, StringComparison.Ordinal);
        Assert.DoesNotContain("<blockquote><b>Price", rendered, StringComparison.Ordinal);
        Assert.DoesNotContain("<blockquote><b>ناموجود", rendered, StringComparison.Ordinal);
        Assert.DoesNotContain("<blockquote><b>Sold out", rendered, StringComparison.Ordinal);

        foreach (var quote in ExtractQuotes(rendered))
        {
            Assert.True(
                !quote.Contains("\n\n", StringComparison.Ordinal),
                $"case {index}: a blockquote contains a blank line: «{quote}»");
        }
    }

    private static IEnumerable<string> ExtractQuotes(string rendered)
    {
        var cursor = 0;
        while (true)
        {
            var open = rendered.IndexOf("<blockquote", cursor, StringComparison.Ordinal);
            if (open < 0)
            {
                yield break;
            }

            var start = rendered.IndexOf('>', open) + 1;
            var end = rendered.IndexOf("</blockquote>", start, StringComparison.Ordinal);
            if (end < 0)
            {
                yield break;
            }

            yield return rendered[start..end];
            cursor = end;
        }
    }

    [Fact]
    public void EveryGeneratedBullet_KeepsItsLabelAndIsNeverHalved()
    {
        var random = new Random(77113);
        for (var index = 0; index < _fuzzCases; index++)
        {
            var specifications = RandomSpecifications(random);
            var caption = ChannelPostCaption.Compose(
                new ProductCaptionInput(
                    RandomText(random, maxWords: 6),
                    "۵۰۰,۰۰۰ تومان",
                    CompareAtLabel: null,
                    IsSoldOut: false,
                    CaptionSpecTestRows.From(specifications),
                    RandomText(random, maxWords: 20),
                    "https://t.me/x?startapp=shop_f__p_1",
                    ChannelCaptionLabels.Persian),
                ChannelPublishCaptionBuilder.MaxMediaCaptionLength);

            var rendered = caption.Html + "\n" + caption.FollowUpHtml;
            var bulletLines = rendered
                .Split('\n')
                .Where(line => line.StartsWith("• <b>", StringComparison.Ordinal))
                .ToArray();

            // Every rendered bullet is a whole `• <b>label:</b> value` line: a caption may carry fewer bullets than the
            // sheet (whole bullets move to the follow-up or are dropped), but a bullet is never cut in the middle.
            Assert.All(bulletLines, line =>
            {
                Assert.Equal(1, Occurrences(line, "<b>"));
                Assert.Equal(1, Occurrences(line, "</b>"));
            });
            Assert.True(bulletLines.Length <= specifications.Count, $"case {index}: more bullets than specifications");

            // Nothing was invented: every bullet's label comes from the sheet, escaped.
            var labels = specifications
                .Select(row => ChannelCaptionMarkup.Escape(ChannelCaptionMarkup.CollapseToSingleLine(row.Key)))
                .ToArray();
            Assert.All(bulletLines, line => Assert.Contains(
                labels,
                label => line.Contains($"<b>{label}:</b>", StringComparison.Ordinal)));
        }
    }

    [Fact]
    public void VisibleLength_CountsRenderedTextOnly()
    {
        Assert.Equal(0, ChannelPostCaption.VisibleLength(string.Empty));
        Assert.Equal(0, ChannelPostCaption.VisibleLength("<b></b>"));
        Assert.Equal(7, ChannelPostCaption.VisibleLength("<b>a&amp;b</b>\n<s>&lt;x&gt;</s>"));

        // An entity is one rendered character, exactly like the character it stands for: «a &lt; b» and «a < b» are both
        // five visible characters, which is what the Bot API counts.
        Assert.Equal(5, ChannelPostCaption.VisibleLength("a &lt; b"));
        Assert.Equal(ChannelPostCaption.VisibleLength("a < b"), ChannelPostCaption.VisibleLength("a &lt; b"));
        Assert.Equal("🙂".Length, ChannelPostCaption.VisibleLength("🙂"));

        // A '<' that opens no known tag is text, not markup — otherwise a merchant typing «a < b» would be measured
        // as if they had opened a tag and could never know why their caption was refused.
        Assert.Equal(5, ChannelPostCaption.VisibleLength("a < b"));
    }

    [Fact]
    public void BalancedTags_RejectsEveryWayOfSlicingATag()
    {
        Assert.True(ChannelCaptionMarkup.BalancedTags("<b>x</b>"));
        Assert.True(ChannelCaptionMarkup.BalancedTags("<blockquote><b>a</b>\n• <b>b:</b> c</blockquote>"));
        Assert.True(ChannelCaptionMarkup.BalancedTags("<a href=\"https://x\">y</a>"));

        Assert.False(ChannelCaptionMarkup.BalancedTags("<b>x"));          // opened, never closed
        Assert.False(ChannelCaptionMarkup.BalancedTags("x</b>"));         // closed, never opened
        Assert.False(ChannelCaptionMarkup.BalancedTags("<b><i>x</i></b><b>")); // trailing unclosed tag
        Assert.False(ChannelCaptionMarkup.BalancedTags("<b><s></b></s>"));    // interleaved
        Assert.False(ChannelCaptionMarkup.BalancedTags("• <b>جنس: کت"));        // sliced: the bullet's <b> never closes
        Assert.False(ChannelCaptionMarkup.BalancedTags("• <b>جنس:</b> کت</b>")); // an extra closing tag is not balanced
    }

    [Fact]
    public void Escape_PreservesUtf8EmojiAndEscapesOnlyMarkupCharacters()
    {
        const string value = "🇮🇷🇺🇸🇩🇪 & < > \" '";

        var escaped = ChannelCaptionMarkup.Escape(value);

        Assert.Equal("🇮🇷🇺🇸🇩🇪 &amp; &lt; &gt; &quot; '", escaped);
        Assert.DoesNotContain("&#", escaped, StringComparison.Ordinal);
        Assert.Contains("🇮🇷🇺🇸🇩🇪", escaped, StringComparison.Ordinal);
        Assert.Equal(value.Length, ChannelPostCaption.VisibleLength(escaped));
    }

    [Fact]
    public void VisibleLength_RecognisesDecimalAndHexNumericEntities()
    {
        Assert.Equal(1, ChannelCaptionMarkup.VisibleLength("&#60;"));
        Assert.Equal(1, ChannelCaptionMarkup.VisibleLength("&#x1F1EE;"));
        Assert.Equal(4, ChannelCaptionMarkup.VisibleLength("🇮🇷"));
    }

    [Fact]
    public void Escape_NeutralisesEveryMarkupCharacter()
    {
        var hostile = "<b>x</b></blockquote><a href=\"https://evil\">y</a>&";
        var escaped = ChannelCaptionMarkup.Escape(hostile);

        Assert.DoesNotContain("<", escaped, StringComparison.Ordinal);
        Assert.DoesNotContain(">", escaped, StringComparison.Ordinal);
        Assert.DoesNotContain("\"", escaped, StringComparison.Ordinal);
        Assert.Equal(hostile.Length, ChannelPostCaption.VisibleLength(escaped));
        Assert.Equal(3, ChannelPostCaption.VisibleLength(hostile)); // x, y, & — the tags carry no visible text
        Assert.True(ChannelCaptionMarkup.BalancedTags(escaped));
    }

    [Fact]
    public void CollapseToSingleLine_FlattensEveryKindOfNewline()
    {
        Assert.Equal("a b", ChannelCaptionMarkup.CollapseToSingleLine("a\nb"));
        Assert.Equal("a b", ChannelCaptionMarkup.CollapseToSingleLine("a\r\n\r\n  b"));
        Assert.Equal("a b", ChannelCaptionMarkup.CollapseToSingleLine("\t a \u00A0 b \n"));
        Assert.Equal(string.Empty, ChannelCaptionMarkup.CollapseToSingleLine(null));
        Assert.Equal(string.Empty, ChannelCaptionMarkup.CollapseToSingleLine("   \n\t "));
    }

    [Fact]
    public void Isolation_WrapsOnlyValuesThatCarryLeftToRightRuns()
    {
        Assert.Equal(
            $"{ChannelCaptionMarkup.Lrm}Core i7 1150P{ChannelCaptionMarkup.Lrm}",
            ChannelCaptionMarkup.IsolateLtr("Core i7 1150P"));
        Assert.Equal(
            $"{ChannelCaptionMarkup.Lrm}Bluetooth 5.3، ANC{ChannelCaptionMarkup.Lrm}",
            ChannelCaptionMarkup.IsolateLtr("Bluetooth 5.3، ANC"));

        // Pure Persian, pure digits of a Persian price, and empty values are left alone.
        Assert.Equal("سفید", ChannelCaptionMarkup.IsolateLtr("سفید"));
        Assert.Equal("۵۰۰,۰۰۰", ChannelCaptionMarkup.IsolateLtr("۵۰۰,۰۰۰"));
        Assert.Equal(string.Empty, ChannelCaptionMarkup.IsolateLtr(string.Empty));
    }

    [Fact]
    public void SplitSentences_KeepsEveryCharacter()
    {
        const string text = "اول. دوم؟ سوم! چهارم، پنجم: ششم\nهفتم";
        var parts = ChannelCaptionMarkup.SplitSentences(text);

        Assert.Equal(text, string.Concat(parts));
        Assert.Equal(7, parts.Count);
        Assert.All(ChannelCaptionMarkup.SplitWords(text), part => Assert.False(string.IsNullOrEmpty(part)));
        Assert.Equal(text, string.Concat(ChannelCaptionMarkup.SplitCodePoints(text)));
    }

    [Fact]
    public void SplitCodePoints_NeverSplitsASurrogatePair()
    {
        var parts = ChannelCaptionMarkup.SplitCodePoints("🙂🧪x");

        Assert.Equal(3, parts.Count);
        Assert.All(parts, part => Assert.False(char.IsSurrogate(part[^1]) && part.Length == 1));
    }

    private static ProductCaptionInput RandomInput(Random random, ChannelCaptionLabels labels) =>
        new(
            RandomText(random, maxWords: 5),
            labels.IsRightToLeft ? "۵۰۰,۰۰۰ تومان" : "500,000 IRR",
            random.Next(3) == 0 ? (labels.IsRightToLeft ? "۹۰۰,۰۰۰ تومان" : "900,000 IRR") : null,
            random.Next(5) == 0,
            CaptionSpecTestRows.From(RandomSpecifications(random), labels.IsRightToLeft),
            random.Next(3) == 0 ? null : RandomText(random, maxWords: 900),
            "https://t.me/jarasapp_bot/shop?startapp=shop_demo__p_abc",
            labels);

    private static List<ProductSpecificationDto> RandomSpecifications(Random random)
    {
        var rows = new List<ProductSpecificationDto>(random.Next(0, 12));
        for (var index = 0; index < rows.Capacity; index++)
        {
            var options = random.Next(2) == 0
                ? null
                : Enumerable.Range(0, random.Next(1, 4)).Select(_ => RandomPlainText(random, maxWords: 3)).ToArray();
            rows.Add(new ProductSpecificationDto(
                RandomPlainText(random, maxWords: 2),
                options is null ? RandomPlainText(random, maxWords: 3) : string.Empty,
                options));
        }

        return rows;
    }

    /// <summary>
    /// Generates text out of the characters that actually broke the old composer: markup, entities, quotes,
    /// Persian/Arabic punctuation, emoji and both digit sets.
    /// </summary>
    private static string RandomText(Random random, int maxWords) =>
        RandomWords(random, maxWords, includeStructure: true);

    /// <summary>
    /// A generator for specification keys and values: hostile characters, but no bullet glyph or newline, so a test can
    /// count `• ` occurrences and still know exactly how many bullets the composer emitted.
    /// </summary>
    private static string RandomPlainText(Random random, int maxWords) =>
        RandomWords(random, maxWords, includeStructure: false);

    private static string RandomWords(Random random, int maxWords, bool includeStructure)
    {
        string[] always =
        [
            "کتان", "سفید", "دوخت", "<b>", "</b>", "<a href=\"x\">", "</a>", "&", "&amp;", "&lt;", "\"", "'",
            "«", "»", "،", "؟", ":", "؛", "  ", "🙂", "🧪", "🛠️", "Core", "i7", "1150P",
            "۵۰۰", "500", "Bluetooth 5.3", "ANC", "ضد", "آب", "<", ">", "#", "%", "/", "\\",
        ];
        string[] structure = ["•", "\n", "\r\n"];

        var words = random.Next(1, maxWords + 1);
        var builder = new StringBuilder(words * 4);
        for (var index = 0; index < words; index++)
        {
            if (index > 0)
            {
                builder.Append(' ');
            }

            var pool = includeStructure && random.Next(6) == 0 ? structure : always;
            builder.Append(pool[random.Next(pool.Length)]);
        }

        return builder.ToString();
    }

    private static int Occurrences(string haystack, string needle)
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
